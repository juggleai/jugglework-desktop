import { startMotionExport } from "../motion-export.js";
import { readMotionProject } from "../motion-project.js";
import { randomUUID } from "node:crypto";
import { mkdir, open, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { Message, Part } from "@opencode-ai/sdk/v2";
import type { FileDeliveryService } from "../artifacts/delivery.js";
import { ApiError } from "../errors.js";
import type { ServerConfig } from "../types.js";
import { stageVerifiedOutput } from "../hyperframes/output-proof.js";
import type { HyperFramesProjectStore, ProjectScope } from "../hyperframes/project-store.js";
import { parseHyperFramesSourceTree } from "../hyperframes/source-tools.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

export const hyperFramesChatPath = "/internal/hyperframes/render";
export const hyperFramesStudioPath = "/hyperframes/studio";
export const hyperFramesSyncHistoryPath = "/hyperframes/sync-history";
const marker = "[jugglework:hyperframes:v1]";
const id = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,255}$/);
const inputSchema = z.strictObject({ nonce: z.uuidv4(), workspaceId: id, directory: z.string().refine(isAbsolute), sessionId: id,
  messageId: id, callId: z.string().min(1).max(512).optional(), html: z.string().refine(value => !!value.trim()) });
type Input = z.infer<typeof inputSchema>;
const studioSchema = z.strictObject({ action: z.enum(["source", "preview", "export", "pin", "clip-preview", "clip-source"]), workspaceId: id, sessionId: id,
  turnId: id, projectId: z.uuidv4(), revision: z.int().positive() });
const previewSchema = z.object({ width: z.int().positive(), height: z.int().positive(), duration: z.number().positive(),
  fps: z.number().positive(), frames: z.array(z.base64().startsWith("/9j/")).min(1) });
const json = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });
type Messages = Array<{ info: Message; parts: Part[] }>;
type History = { messages: Messages; revert?: { messageID: string; partID?: string } };
type Target = { turnId: string; projectId: string; revision: number };

function historyTarget(store: HyperFramesProjectStore, scope: ProjectScope, current: Target, { messages, revert }: History) {
  const incomplete = () => new ApiError(409, "hyperframes_incomplete_history", "Cannot verify HyperFrames history");
  const boundary = revert == null ? messages.length : messages.findIndex(m => m.info.id === revert.messageID);
  if (boundary < 0 || revert?.partID != null) throw incomplete();
  const seen = new Set<string>();
  const turns = new Map<string, { target: Target; html?: string; visible?: boolean }>();
  for (const [index, { info, parts }] of messages.entries()) {
    if (!id.safeParse(info.id).success || seen.has(info.id) || info.sessionID !== scope.sessionId || !Array.isArray(parts)) throw incomplete();
    seen.add(info.id);
    if (info.role === "user") {
      const target = store.submissionTarget(scope, info.id);
      if (target?.projectId === current.projectId) turns.set(info.id, { target });
      continue;
    }
    if (info.role !== "assistant") throw incomplete();
    const turn = turns.get(info.parentID);
    for (const part of parts) {
      if (part.type !== "tool" || part.tool !== "jugglework_hyperframes_render" || part.state.status !== "completed") continue;
      if (!turn) throw incomplete();
      const { input, output } = part.state;
      const saved = JSON.parse(output);
      if (part.sessionID !== scope.sessionId || part.messageID !== info.id || turn.html ||
          saved.kind !== "hyperframes-project" || saved.turnId !== info.parentID || saved.projectId !== current.projectId ||
          saved.revision !== turn.target.revision || typeof input.html !== "string" || !input.html.trim()) throw incomplete();
      turn.html = input.html;
      turn.visible = index < boundary;
    }
  }
  // Absence of a visible call is not proof of undo: the creation itself must be present and hidden.
  let latest: { turnId: string; html: string } | null = null;
  let creationHidden = false;
  if (!turns.has(current.turnId)) throw incomplete();
  for (const [turnId, turn] of turns) {
    if (!turn.html) throw incomplete();
    if (turn.visible) latest = { turnId, html: turn.html };
    else if (turn.target.revision === 1) creationHidden = true;
  }
  if (!latest && !creationHidden) throw incomplete();
  return latest;
}

/** Trusted host verifies the rendered media and must stop work on abort. */
export interface HyperFramesRenderer {
  /** Live host authorization, independent of encoder preflight. */
  available?(): Promise<boolean>;
  preflight(signal: AbortSignal): Promise<boolean>;
  previewVerified?(revision: ReturnType<HyperFramesProjectStore["read"]>, signal: AbortSignal): Promise<z.infer<typeof previewSchema>>;
  renderVerified(revision: ReturnType<HyperFramesProjectStore["read"]>, signal: AbortSignal): Promise<{
    bytes: Uint8Array;
    renderKey: string;
  }>;
}

export function allowsHyperFramesChat(config: Pick<ServerConfig, "host" | "readOnly">) {
  return config.host === "127.0.0.1" && !config.readOnly;
}

const denied = () => new ApiError(403, "hyperframes_denied", "HyperFrames requires an enabled local turn");

// OpenCode's tool messageID is the assistant ID. Never infer the parent from text or a caller-supplied turn ID.
function verifiedTurn(messages: Messages, input: Input, deliveries: FileDeliveryService) {
  const { sessionId, messageId, callId, workspaceId, html } = input;
  const assistant = messages.find(m => m.info.id === messageId && m.info.role === "assistant");
  const user = messages.slice().reverse().find(m => m.info.role === "user");
  if (assistant?.info.role !== "assistant" || !user || assistant.info.sessionID !== sessionId || user.info.sessionID !== sessionId ||
      assistant.info.time?.completed != null || assistant.info.parentID !== user.info.id ||
      !assistant.parts.some(p => p.type === "tool" && p.sessionID === sessionId && p.messageID === messageId &&
        p.tool === "jugglework_hyperframes_render" && (!callId || p.callID === callId) && p.state?.status === "running" && p.state.input.html === html) ||
      !user.parts.some(p => p.type === "text" && p.sessionID === sessionId && p.messageID === user.info.id &&
        p.synthetic === true && !p.ignored && p.text?.split(/\r?\n/, 1)[0] === marker)) throw denied();
  const turnId = id.parse(user.info.id);
  const turn = deliveries.registry(workspaceId).list(sessionId).turns.find(item => item.turnId === turnId);
  const runId = turn?.runIds.at(-1);
  if (!turn || !runId || turn.finishedRunIds.includes(runId)) throw denied();
  return { sessionId, turnId, runId };
}

async function readInput<T>(request: Request, signal: AbortSignal, schema: z.ZodType<T>) {
  const limit = 2 * 1024 * 1024;
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json" || !request.body) throw denied();
  const reader = request.body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > limit) throw denied();
      chunks.push(value);
    }
    signal.throwIfAborted();
    return schema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))));
  } catch { throw new ApiError(400, "hyperframes_invalid_input", "Invalid HyperFrames request"); }
  finally { signal.removeEventListener("abort", cancel); cancel(); reader.releaseLock(); }
}

export function registerHyperFramesChat(routes: Route[], deps: {
  authorize(ctx: RequestContext): void;
  deliveries: FileDeliveryService;
  directory(scope: ProjectScope, signal: AbortSignal): Promise<string>;
  inspect: ConstructorParameters<typeof FileDeliveryService>[0]["inspect"];
  messages(scope: ProjectScope & { directory: string }, signal: AbortSignal): Promise<History>;
  renderer: HyperFramesRenderer;
  ffmpeg?: string | null;
  authorizeFilm?(scope: ProjectScope, scoped: boolean, id: string, signal: AbortSignal): Promise<void>;
  openStore(directory: string): Promise<{ store: HyperFramesProjectStore; close(): void }>;
}) {
  const shutdown = new AbortController();
  let active: Promise<Response> | undefined;
  let invocation: { nonce: string; controller: AbortController } | undefined;
  async function requireAvailable(signal: AbortSignal) {
    const { renderer } = deps;
    if (renderer.available) {
      let allowed: boolean;
      try { allowed = await renderer.available(); }
      catch { throw denied(); }
      if (allowed !== true) throw denied();
    }
    signal.throwIfAborted();
  }
  async function save(request: Request, signal: AbortSignal) {
    const input = await readInput(request, AbortSignal.any([signal, AbortSignal.timeout(5000)]), inputSchema);
    invocation = { nonce: input.nonce, controller: new AbortController() };
    signal = AbortSignal.any([signal, invocation.controller.signal]);
    const { workspaceId, sessionId, directory, html } = input;
    const scope = { workspaceId, sessionId };
    const { messages } = await deps.messages({ ...scope, directory }, signal);
    const files = parseHyperFramesSourceTree({ files: [{ path: "index.html", content: html }] });
    signal.throwIfAborted();
    const db = await deps.openStore(directory);
    try {
      await requireAvailable(signal);
      const { turnId } = verifiedTurn(messages, input, deps.deliveries);
      if (!db.store.claimSubmission(scope, turnId)) throw new ApiError(409, "hyperframes_duplicate", "Turn already submitted");
      const { projectId, revision } = db.store.createForSubmission(scope, turnId, files);
      return json({ kind: "hyperframes-project", turnId, projectId, revision });
    } finally { db.close(); }
  }
  async function syncHistory(request: Request, signal: AbortSignal) {
    const scope = await readInput(request, AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      z.strictObject({ workspaceId: id, sessionId: id }));
    const directory = await deps.directory(scope, signal);
    const db = await deps.openStore(directory);
    try {
      const current = db.store.currentSubmission(scope);
      if (!current) return json({ changed: false, current: null });
      const history = await deps.messages({ ...scope, directory }, signal);
      const target = historyTarget(db.store, scope, current, history);
      await requireAvailable(signal);
      if (target?.turnId === current.turnId) return json({ changed: false, current });
      db.store.restoreSubmission(scope, target);
      return json({ changed: true, current: db.store.currentSubmission(scope) });
    } finally { db.close(); }
  }
  async function studio(request: Request, signal: AbortSignal) {
    const input = await readInput(request, AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      z.union([studioSchema, z.strictObject({ action: z.literal("film-export"), workspaceId: id, sessionId: id,
        projectId: z.uuidv4(), revision: z.int().positive(), scoped: z.boolean() })]));
    const { action, workspaceId, sessionId, projectId, revision } = input;
    const scope = { workspaceId, sessionId };
    const directory = await deps.directory(scope, signal);
    if (input.action === "film-export") {
      if (!deps.authorizeFilm) throw denied();
      await deps.authorizeFilm(scope, input.scoped, projectId, signal);
      const root = input.scoped ? join(directory, "artifacts", `motion-${projectId}`) : directory;
      if (await realpath(root) !== root) throw denied();
      const film = await readMotionProject(root);
      if (!film || film.id !== projectId || film.revision !== revision ||
          !film.scenes.some(scene => scene.composition?.kind === "html")) throw denied();
      await requireAvailable(signal);
      if (!await deps.renderer.preflight(signal)) throw denied();
      await startMotionExport(root, film, deps.ffmpeg, async (clip, cancel) => {
        const running = AbortSignal.any([cancel, shutdown.signal, AbortSignal.timeout(300_000)]);
        await requireAvailable(running);
        if (clip.workspaceId !== workspaceId || clip.sessionId !== sessionId ||
            await deps.directory(scope, running) !== directory) throw denied();
        const db = await deps.openStore(directory);
        let source;
        try { source = db.store.pinned(scope, clip.turnId); }
        finally { db.close(); }
        if (source.projectId !== clip.projectId || source.revision !== clip.revision ||
            source.manifest.files[0]?.sha256 !== clip.sha256) throw denied();
        const output = await deps.renderer.renderVerified(source, running);
        await requireAvailable(running);
        return output.bytes;
      });
      return json({ started: true });
    }
    const { turnId } = input;
    const db = await deps.openStore(directory);
    let revisionData, current;
    try {
      const binding = db.store.submissionTarget(scope, turnId);
      const pinned = action === "pin" || action === "clip-source" || action === "clip-preview";
      current = pinned ? binding : db.store.currentSubmission(scope);
      if (binding?.projectId !== projectId || binding.revision !== revision || current?.projectId !== projectId ||
          (action === "export" && (current.turnId !== turnId || current.revision !== revision))) throw denied();
      revisionData = pinned ? db.store.pinned(scope, turnId, action === "pin") : db.store.readSubmission(scope, current.turnId);
    }
    finally { db.close(); }
    await requireAvailable(signal);
    if (!revisionData || revisionData.projectId !== projectId || revisionData.revision !== current.revision) throw denied();
    if (action === "pin") return json({ sha256: revisionData.manifest.files[0]!.sha256 });
    if (action === "source" || action === "clip-source") {
      const index = revisionData.files.find(file => file.path === "index.html");
      if (!index) throw denied();
      return json({ html: Buffer.from(index.bytes).toString("utf8") });
    }
    if (action === "preview" || action === "clip-preview") {
      if (!deps.renderer.previewVerified) throw new ApiError(503, "hyperframes_unavailable", "Preview unavailable");
      const preview = await deps.renderer.previewVerified(revisionData, signal);
      await requireAvailable(signal);
      return json({ ...previewSchema.parse(preview), ...current });
    }
    // Only a native host request after confirmation can reach encoding. The original run may be finished.
    const registry = deps.deliveries.registry(workspaceId);
    const runId = registry.list(sessionId).turns.find(t => t.turnId === turnId)?.runIds.at(-1);
    if (!runId) throw denied();
    const origin = { sessionId, turnId, runId };
    if (!await deps.renderer.preflight(signal)) throw new ApiError(503, "hyperframes_unavailable", "HyperFrames renderer unavailable");
    signal.throwIfAborted();
    const { bytes, renderKey } = await deps.renderer.renderVerified(revisionData, signal);
    signal.throwIfAborted();
    const staged = stageVerifiedOutput({ ...scope, projectId, revision, renderKey }, bytes);
    const output = staged.review(scope, staged.proof.id);
    if (!renderKey.trim() || output.length < 16 || output.length > 16 * 1024 * 1024 || output.toString("latin1", 4, 8) !== "ftyp") throw denied();
    if (await deps.directory(scope, signal) !== directory) throw denied();
    await requireAvailable(signal);
    const folder = join(directory, "artifacts");
    await mkdir(folder, { recursive: true });
    if (await realpath(folder) !== folder) throw denied();
    const name = `hyperframes-${projectId}-r${revision}-${randomUUID()}.mp4`;
    const path = `artifacts/${name}`;
    const target = join(folder, name);
    const file = await open(target, "wx", 0o600);
    try {
      try { await file.writeFile(output, { signal }); await file.sync(); }
      finally { await file.close(); }
      if (await realpath(target) !== target) throw denied();
      const observed = await deps.inspect(workspaceId, path);
      await requireAvailable(signal);
      if (!observed?.exists || observed.value !== path || observed.size !== output.length ||
          registry.list(sessionId).turns.find(t => t.turnId === turnId)?.runIds.at(-1) !== runId) throw denied();
      const key = `generated:${path}`;
      registry.track(origin, { key, source: "tool", path });
      registry.confirm(origin, key, observed);
    } catch (error) {
      if (await realpath(folder).catch(() => null) === folder) await unlink(target).catch(() => undefined);
      throw error;
    }
    return json({ kind: "hyperframes-video", turnId, projectId, revision, path, sha256: staged.proof.sha256 });
  }
  function authorize(ctx: RequestContext) {
    if (!allowsHyperFramesChat(ctx.config) || ctx.request.headers.has("origin") || ctx.request.headers.has("sec-fetch-site")) throw denied();
  }
  addRoute(routes, "POST", `${hyperFramesChatPath}/abort`, "client", async ctx => {
    deps.authorize(ctx);
    authorize(ctx);
    if (!invocation || Number(ctx.request.headers.get("content-length") ?? Infinity) > 128) throw denied();
    const payload = z.strictObject({ nonce: z.uuidv4() }).safeParse(await ctx.request.json().catch(() => null));
    if (!payload.success || payload.data.nonce !== invocation?.nonce) throw denied();
    invocation.controller.abort();
    return new Response(null, { status: 204 });
  });
  async function run(ctx: RequestContext, operation: typeof save) {
    authorize(ctx);
    if (active || shutdown.signal.aborted) throw new ApiError(409, "hyperframes_busy", "HyperFrames unavailable");
    const signal = AbortSignal.any([ctx.request.signal, shutdown.signal, AbortSignal.timeout(300_000)]);
    active = requireAvailable(signal).then(() => operation(ctx.request, signal));
    try { return await active; }
    catch (error) {
      if (signal.aborted || invocation?.controller.signal.aborted) throw new ApiError(504, "hyperframes_cancelled", "HyperFrames cancelled or timed out");
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, "hyperframes_failed", "HyperFrames operation failed");
    } finally { active = undefined; invocation = undefined; }
  }
  addRoute(routes, "POST", hyperFramesChatPath, "client", async ctx => {
    deps.authorize(ctx);
    return run(ctx, save);
  });
  addRoute(routes, "POST", hyperFramesStudioPath, "host-token", ctx => run(ctx, studio));
  addRoute(routes, "POST", hyperFramesSyncHistoryPath, "host-token", ctx => run(ctx, syncHistory));
  return async () => { shutdown.abort(); await active?.catch(() => undefined); };
}
