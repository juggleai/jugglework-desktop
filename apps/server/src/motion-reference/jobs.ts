import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { MotionReferenceJob as ReferenceJob } from "@jugglework/types/motion-reference";
import { ApiError } from "../errors.js";
import type { Actor, ServerConfig } from "../types.js";
import { analyzeReference } from "./analyze.js";

export type { MotionReferenceJob as ReferenceJob } from "@jugglework/types/motion-reference";

type Analysis = Required<Pick<ReferenceJob, "totalFrames" | "aspectRatio" | "cuts" | "thumbnails">>;
type OpenSource = (signal: AbortSignal) => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>;
type Dependencies = { analyze: (file: string, dir: string, signal: AbortSignal) => Promise<Analysis> };
type Creation = { revision: number; path: string; projectId?: string; pending?: Promise<unknown> };
type Entry = {
  owner: string;
  transient: boolean;
  job: ReferenceJob;
  dir: string | null;
  controller: AbortController;
  readers: Map<AbortController, Promise<void>>;
  running?: Promise<void>;
  cleanup?: Promise<void>;
  expires?: ReturnType<typeof setTimeout>;
  creation?: Creation;
  failure?: ApiError;
};

export const MAX_REFERENCE_BYTES = 64 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 512 * 1024;
const MAX_THUMBNAIL_TOTAL = 16 * 1024 * 1024;
const MAX_CUTS = 99;
const MAX_THUMBNAILS = 100;
const MAX_CACHED_JOBS = 4; // Reserve up to 80 MiB each, including in-flight files.
const MAX_ACTIVE = 2;
const MAX_RECORDS = 24;
const MAX_OWNER_RECORDS = 8;
const THUMBNAIL = /^[a-z0-9][a-z0-9_-]{0,79}\.(?:jpe?g|png|webp)$/i;
const MP4_BRAND = /^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV)$/;
const SOURCE = "source.mp4";
const drafts = new Map<string, Entry>();
const namespaces = new WeakMap<ServerConfig, string>();

export function isLocalReferenceServer(config: Pick<ServerConfig, "host">): boolean {
  return ["127.0.0.1", "::1", "localhost"].includes(config.host);
}

/** Use referenceOwner(ctx) in a host-authenticated route, never an owner from its payload. */
export function referenceOwner({ config, actor }: { config: ServerConfig; actor?: Actor }): string {
  if (!isLocalReferenceServer(config)) throw notFound();
  if (actor?.scope !== "owner" || !actor.tokenHash) {
    throw new ApiError(403, "motion_reference_forbidden", "Owner authorization required");
  }
  let namespace = namespaces.get(config);
  if (!namespace) namespaces.set(config, namespace = randomUUID());
  // clientId is an unverified header; the credential hash is the authenticated principal.
  return `${namespace}:${actor.tokenHash}`;
}

function notFound() {
  return new ApiError(404, "motion_reference_not_found", "找不到参考视频任务");
}

function copy(job: ReferenceJob): ReferenceJob {
  return { ...job, ...(job.cuts && { cuts: [...job.cuts] }), ...(job.thumbnails && { thumbnails: [...job.thumbnails] }) };
}

function requireDraft(entry: Entry, revision: number): ReferenceJob {
  if (entry.job.state !== "review" || entry.job.revision !== revision) {
    throw new ApiError(409, "motion_reference_conflict", "参考视频草稿已变更或尚未就绪，请重新读取任务");
  }
  return entry.job;
}

export function getReferenceDraft(owner: string, id: string, revision: number): ReferenceJob {
  const entry = drafts.get(id);
  if (!entry || entry.owner !== owner) throw notFound();
  return copy(requireDraft(entry, revision));
}

/** Serialize confirmation for one job, remembering the manifest if registration needs retrying. */
export async function createFromReference<T>(owner: string, id: string, revision: number, path: string,
  create: (job: ReferenceJob, creation: Creation) => Promise<T>): Promise<T> {
  const entry = drafts.get(id);
  if (!entry || entry.owner !== owner) throw notFound();
  const job = requireDraft(entry, revision);
  const creation = entry.creation ??= { revision, path };
  if (creation.revision !== revision || creation.path !== path) {
    throw new ApiError(409, "motion_reference_conflict", "此参考草稿已关联其他创建请求");
  }
  const pending = Promise.resolve(creation.pending).catch(() => undefined).then(() => {
    if (drafts.get(id) !== entry) throw notFound();
    requireDraft(entry, revision);
    return create(copy(job), creation);
  });
  creation.pending = pending;
  try { return await pending; }
  finally {
    if (creation.pending === pending) {
      creation.pending = undefined;
      if (!creation.projectId) entry.creation = undefined;
    }
  }
}

function validCuts(cuts: unknown, frames: number): cuts is number[] {
  return Array.isArray(cuts) && cuts.length <= MAX_CUTS && cuts.every((cut, i) =>
    Number.isSafeInteger(cut) && cut > (i ? cuts[i - 1] : 0) && cut < frames);
}

export function referenceTooLarge() {
  return new ApiError(413, "motion_reference_too_large", "参考视频最大为 64 MiB");
}

function invalidMp4() {
  return new ApiError(400, "motion_reference_invalid_mp4", "请选择有效的 MP4 视频文件");
}

function watchAbort(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal): () => void {
  const cancel = () => { void reader.cancel(signal.reason).catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  return () => signal.removeEventListener("abort", cancel);
}

export async function readReferenceJson(request: Request, limit = 8 * 1024): Promise<Record<string, unknown>> {
  if (!request.body || Number(request.headers.get("content-length")) > limit) {
    throw new ApiError(400, "invalid_payload", "Invalid reference JSON payload");
  }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
  const reader = request.body.getReader();
  const unwatch = watchAbort(reader, signal);
  try {
    const data = Buffer.alloc(limit);
    let offset = 0;
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (offset + value.byteLength > limit) throw new Error("Reference JSON is too large");
      data.set(value, offset);
      offset += value.byteLength;
    }
    const result = JSON.parse(data.toString("utf8", 0, offset));
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Expected a JSON object");
    return result;
  } catch {
    throw new ApiError(400, "invalid_payload", "Invalid reference JSON payload");
  } finally {
    unwatch();
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function writeSource(file: string, stream: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = stream.getReader();
  const unwatch = watchAbort(reader, signal);
  let output: FileHandle | undefined;
  try {
    output = await open(file, "wx", 0o600);
    const header = Buffer.alloc(4096);
    let bytes = 0;
    let boxBytes = 0, brandOffset = 0, verified = false;
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (bytes + value.byteLength > MAX_REFERENCE_BYTES) throw referenceTooLarge();
      if (!verified) {
        if (bytes < header.length) header.set(value.subarray(0, header.length - bytes), bytes);
        const seen = bytes + value.byteLength;
        if (!boxBytes && seen >= 8) {
          if (header.toString("latin1", 4, 8) !== "ftyp") throw invalidMp4();
          const size = header.readUInt32BE(0);
          if (size !== 1 || seen >= 16) {
            brandOffset = size === 1 ? 16 : 8;
            boxBytes = size === 1 ? Number(header.readBigUInt64BE(8)) : size;
            if (boxBytes < brandOffset + 8 || boxBytes > header.length || boxBytes % 4 !== 0) throw invalidMp4();
          }
        }
        if (boxBytes && seen >= boxBytes) {
          verified = MP4_BRAND.test(header.toString("latin1", brandOffset, brandOffset + 4));
          for (let at = brandOffset + 8; !verified && at < boxBytes; at += 4) {
            verified = MP4_BRAND.test(header.toString("latin1", at, at + 4));
          }
          if (!verified) throw invalidMp4();
        }
      }
      for (let at = 0; at < value.byteLength;) {
        signal.throwIfAborted();
        const { bytesWritten } = await output.write(value, at, value.byteLength - at);
        if (!bytesWritten) throw new Error("Incomplete reference write");
        at += bytesWritten;
      }
      bytes += value.byteLength;
    }
    // The analyzer must additionally confirm a real decodable video track.
    if (!verified || bytes <= boxBytes) throw invalidMp4();
  } finally {
    unwatch();
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
    await output?.close();
  }
}

async function verifyAnalysis(dir: string, result: Analysis) {
  if (!Number.isSafeInteger(result.totalFrames) || result.totalFrames < 1 ||
      !["16:9", "9:16", "1:1"].includes(result.aspectRatio) || !validCuts(result.cuts, result.totalFrames) ||
      !Array.isArray(result.thumbnails) || result.thumbnails.length > MAX_THUMBNAILS ||
      result.thumbnails.some(name => typeof name !== "string" || !THUMBNAIL.test(name)) ||
      new Set(result.thumbnails).size !== result.thumbnails.length) throw new Error("Invalid reference analysis");
  const expected = new Set([SOURCE, ...result.thumbnails]);
  let thumbnailBytes = 0;
  for (const name of await readdir(dir)) {
    if (!expected.delete(name)) {
      await rm(join(dir, name), { recursive: true, force: true });
      continue;
    }
    const info = await lstat(join(dir, name));
    if (!info.isFile() || info.nlink !== 1 || info.size < 1 ||
        info.size > (name === SOURCE ? MAX_REFERENCE_BYTES : MAX_THUMBNAIL_BYTES)) throw new Error("Invalid reference media");
    if (name !== SOURCE) thumbnailBytes += info.size;
  }
  if (expected.size || thumbnailBytes > MAX_THUMBNAIL_TOTAL) throw new Error("Incomplete or oversized reference media");
}

function processAlive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

export class ReferenceJobs {
  private readonly entries = new Map<string, Entry>();
  private readonly root: Promise<string>;
  private stopped = false;
  private previews = 0;

  constructor(cache: string, private readonly dependencies: Dependencies = { analyze: analyzeReference }, private readonly timeouts = {
    ingest: 90_000, analyze: 120_000, ttl: 60 * 60_000, preview: 120_000,
  }) {
    this.root = this.prepare(cache);
    // Initialization runs at server startup, but a cache failure only disables this feature.
    void this.root.catch(() => undefined);
  }

  private async prepare(cache: string) {
    await mkdir(cache, { recursive: true, mode: 0o700 });
    if (!(await lstat(cache)).isDirectory()) throw new Error("Invalid reference cache");
    for (const name of await readdir(cache)) {
      const match = /^run-([1-9]\d{0,9})-[a-z0-9]{6}$/i.exec(name);
      if (match && !processAlive(Number(match[1]))) await rm(join(cache, name), { recursive: true, force: true });
    }
    return mkdtemp(join(cache, `run-${process.pid}-`));
  }

  start(owner: string, openSource: OpenSource, uploadSignal?: AbortSignal): { id: string; ingested: Promise<void> } {
    const { entry, ingested } = this.startEntry(owner, openSource, uploadSignal, false);
    return { id: entry.job.id, ingested };
  }

  /** Host-only one-shot analysis; never publish a draft or keep a preview. */
  async analyzeOnce(owner: string, openSource: OpenSource, signal: AbortSignal): Promise<ReferenceJob> {
    signal.throwIfAborted();
    const { entry } = this.startEntry(owner, openSource, signal, true);
    const abort = () => this.markCancelled(entry);
    signal.addEventListener("abort", abort, { once: true });
    try {
      await entry.running;
      if (entry.job.state !== "review") {
        throw entry.failure ?? new ApiError(422, "motion_chat_reference_failed", entry.job.error ?? "参考视频处理已取消或超时");
      }
      return copy(entry.job);
    } finally {
      signal.removeEventListener("abort", abort);
      clearTimeout(entry.expires);
      this.markCancelled(entry);
      try {
        await this.clean(entry);
        this.entries.delete(entry.job.id);
      } catch {
        this.expire(entry);
      }
    }
  }

  private startEntry(owner: string, openSource: OpenSource, uploadSignal: AbortSignal | undefined, transient: boolean) {
    if (this.stopped) throw new ApiError(503, "motion_reference_unavailable", "参考视频服务已停止");
    const entries = [...this.entries.values()];
    const active = entries.filter(entry => entry.running);
    if (active.length >= MAX_ACTIVE || active.some(entry => entry.owner === owner) ||
        entries.filter(entry => entry.dir || entry.running).length >= MAX_CACHED_JOBS ||
        entries.filter(entry => entry.owner === owner).length >= MAX_OWNER_RECORDS || entries.length >= MAX_RECORDS) {
      throw new ApiError(429, "motion_reference_capacity", "参考视频任务已达上限，请稍后重试或删除旧任务");
    }
    const id = randomUUID();
    const entry: Entry = { owner, transient, job: { id, state: "ingesting", revision: 1 }, dir: null,
      controller: new AbortController(), readers: new Map() };
    this.entries.set(id, entry);
    let finishIngest!: () => void;
    const ingested = new Promise<void>(resolve => { finishIngest = resolve; });
    entry.running = this.run(entry, openSource, uploadSignal, finishIngest).finally(async () => {
      if (entry.job.state === "cancelled") await this.clean(entry).catch(() => undefined);
      entry.running = undefined;
      finishIngest();
      this.expire(entry);
    });
    return { entry, ingested };
  }

  private async run(entry: Entry, openSource: OpenSource, uploadSignal: AbortSignal | undefined, finishIngest: () => void) {
    let phase: "ingesting" | "analyzing" = "ingesting";
    let timedOut = false;
    const controller = entry.controller;
    const timeout = (ms: number) => setTimeout(() => { timedOut = true; controller.abort(); }, ms);
    let timer = timeout(this.timeouts.ingest);
    const abortUpload = () => controller.abort();
    uploadSignal?.addEventListener("abort", abortUpload, { once: true });
    if (uploadSignal?.aborted) abortUpload();
    try {
      const root = await this.root;
      controller.signal.throwIfAborted();
      const dir = join(root, entry.job.id);
      await mkdir(dir, { mode: 0o700 });
      entry.dir = dir;
      controller.signal.throwIfAborted();
      const file = join(dir, SOURCE);
      await writeSource(file, await openSource(controller.signal), controller.signal);
      uploadSignal?.removeEventListener("abort", abortUpload);
      controller.signal.throwIfAborted();
      clearTimeout(timer);
      phase = "analyzing";
      this.transition(entry, phase);
      timer = timeout(this.timeouts.analyze);
      finishIngest();
      const result = await this.dependencies.analyze(file, dir, controller.signal);
      controller.signal.throwIfAborted();
      await verifyAnalysis(dir, result);
      controller.signal.throwIfAborted();
      this.transition(entry, "review", { totalFrames: result.totalFrames, aspectRatio: result.aspectRatio,
        cuts: [...result.cuts], thumbnails: [...result.thumbnails] });
      if (!entry.transient) drafts.set(entry.job.id, entry);
    } catch (error) {
      if (entry.job.state !== "cancelled") {
        if (entry.transient && !timedOut && error instanceof ApiError) entry.failure = error;
        if (uploadSignal?.aborted && !timedOut) this.transition(entry, "cancelled");
        else this.transition(entry, "failed", { error: timedOut ? "参考视频处理超时" :
          error instanceof ApiError && ["motion_reference_too_large", "motion_reference_invalid_mp4"].includes(error.code) ? error.message :
          phase === "ingesting" ? "无法导入参考视频；请检查文件或改用本地 MP4" : "无法分析参考视频；请确认 MP4 可解码" });
      }
      await this.clean(entry).catch(() => undefined); // Failed removals keep their cache reservation until retried.
    } finally {
      clearTimeout(timer);
      uploadSignal?.removeEventListener("abort", abortUpload);
      if (phase === "ingesting" && !controller.signal.aborted) controller.abort();
    }
  }

  private transition(entry: Entry, state: ReferenceJob["state"], details: Partial<ReferenceJob> = {}) {
    entry.job = { id: entry.job.id, revision: entry.job.revision + 1, state, ...details };
  }

  private owned(owner: string, id: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.transient || entry.owner !== owner) throw notFound();
    return entry;
  }

  list(owner: string): ReferenceJob[] {
    return [...this.entries.values()].filter(entry => !entry.transient && entry.owner === owner).reverse().map(entry => copy(entry.job));
  }

  get(owner: string, id: string): ReferenceJob { return copy(this.owned(owner, id).job); }

  updateCuts(owner: string, id: string, revision: number, cuts: unknown): ReferenceJob {
    const entry = this.owned(owner, id);
    const job = requireDraft(entry, revision);
    if (!validCuts(cuts, job.totalFrames!)) {
      throw new ApiError(400, "invalid_payload", "切点必须为严格递增且位于视频起止帧之间的整数");
    }
    if (entry.creation && cuts.length === job.cuts!.length && cuts.every((cut, i) => cut === job.cuts![i])) {
      this.expire(entry);
      return copy(job);
    }
    if (entry.creation) throw new ApiError(409, "motion_reference_conflict", "此参考草稿已开始创建工程");
    entry.job = { ...job, revision: job.revision + 1, cuts: [...cuts] };
    this.expire(entry);
    return copy(entry.job);
  }

  async cancel(owner: string, id: string): Promise<void> {
    const entry = this.owned(owner, id);
    this.markCancelled(entry);
    // An analyzer/fetcher owns its files until it settles. Do not release the
    // slot or race recursive deletion against an in-flight writer.
    if (!entry.running) {
      await this.clean(entry);
      this.expire(entry);
    }
  }

  private markCancelled(entry: Entry) {
    if (entry.job.state !== "cancelled") this.transition(entry, "cancelled");
    drafts.delete(entry.job.id);
    entry.controller.abort();
    for (const reader of entry.readers.keys()) reader.abort();
  }

  private async clean(entry: Entry) {
    if (!entry.cleanup) {
      entry.cleanup = (async () => {
        await Promise.all([...entry.readers.values()]);
        if (entry.dir) {
          await rm(entry.dir, { recursive: true, force: true, maxRetries: 3 });
          entry.dir = null;
        }
      })().finally(() => { entry.cleanup = undefined; });
    }
    await entry.cleanup;
  }

  private expire(entry: Entry) {
    clearTimeout(entry.expires);
    if (this.stopped) return;
    entry.expires = setTimeout(() => {
      this.markCancelled(entry);
      void this.clean(entry).then(() => this.entries.delete(entry.job.id), () => this.expire(entry));
    }, this.timeouts.ttl);
    entry.expires.unref?.();
  }

  async media(owner: string, id: string, name: string | null, requestSignal: AbortSignal): Promise<Response> {
    const entry = this.owned(owner, id);
    if (entry.job.state !== "review" || !entry.dir ||
        (name !== "source" && (!name || !THUMBNAIL.test(name) || !entry.job.thumbnails?.includes(name)))) throw notFound();
    if (this.previews >= 4) throw new ApiError(429, "motion_reference_capacity", "参考视频预览数已达上限");
    this.previews++;
    const path = join(entry.dir, name === "source" ? SOURCE : name);
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, requestSignal, AbortSignal.timeout(this.timeouts.preview)]);
    let file: FileHandle | undefined;
    let release!: () => void;
    entry.readers.set(abort, new Promise<void>(resolve => { release = resolve; }));
    let closing: Promise<void> | undefined;
    let abortStream: (() => void) | undefined;
    const close = () => closing ??= Promise.resolve().then(async () => {
      if (abortStream) signal.removeEventListener("abort", abortStream);
      await file?.close().catch(() => undefined);
      this.previews--;
      entry.readers.delete(abort);
      release();
    });
    try {
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const info = await file.stat();
      const limit = name === "source" ? MAX_REFERENCE_BYTES : MAX_THUMBNAIL_BYTES;
      if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > limit || signal.aborted) throw notFound();
      const mime = name === "source" ? "video/mp4" : /\.png$/i.test(name) ? "image/png" : /\.webp$/i.test(name) ? "image/webp" : "image/jpeg";
      let offset = 0;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          abortStream = () => { controller.error(signal.reason); void close(); };
          signal.addEventListener("abort", abortStream, { once: true });
        },
        async pull(controller) {
          try {
            const chunk = new Uint8Array(Math.min(64 * 1024, info.size - offset));
            const { bytesRead } = await file!.read(chunk, 0, chunk.length, offset);
            signal.throwIfAborted();
            if (!bytesRead) throw new Error("Incomplete preview read");
            offset += bytesRead;
            controller.enqueue(chunk.subarray(0, bytesRead));
            if (offset === info.size) { controller.close(); await close(); }
          } catch (error) { controller.error(error); await close(); }
        },
        cancel: close,
      });
      return new Response(stream, { headers: { "Content-Type": mime, "Content-Length": String(info.size),
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    } catch {
      await close();
      throw notFound();
    }
  }

  async dispose() {
    this.stopped = true;
    const entries = [...this.entries.values()];
    for (const entry of entries) {
      clearTimeout(entry.expires);
      this.markCancelled(entry);
    }
    await Promise.all(entries.map(async entry => { await entry.running; await this.clean(entry); }));
    this.entries.clear();
    const root = await this.root.catch(() => null);
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
