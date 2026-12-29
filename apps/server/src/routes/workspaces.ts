import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { MediaGenerationRepository } from "../media-generation/repository.js";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { recordAudit } from "../audit.js";
import { ApiError } from "../errors.js";
import { inheritWorkspaceOpencodeConnection } from "../opencode-connection.js";
import { externalFetch } from "../server-fetch.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { ensureDir, exists, shortId } from "../utils.js";
import { defaultWorkspaceJuggleWorkConfig, ensureWorkspaceFiles } from "../workspace-init.js";
import { seedJuggleWorkWorkspaceConfigIfEmpty } from "../jugglework-workspace-config-store.js";
import { visibleWorkspaces, workspaceIdForPath, workspaceIdForRemote } from "../workspaces.js";
import { detectMotionProject } from "../motion-project.js";
import { compileReference } from "../motion-reference/compile.js";
import { authorizedMotionPath, canonicalDirectory, openLocalMotionReference, readMotionChat, sameFile } from "../motion-reference/chat.js";
import { openReferenceUrl } from "../motion-reference/ingest-url.js";
import { createFromReference, referenceOwner, type ReferenceJob, type ReferenceJobs } from "../motion-reference/jobs.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

type JsonResponse = (data: unknown, status?: number) => Response;

const maxMotionVideoBytes = 64 * 1024 * 1024;

// Check the video track as well as the container: audio-only MP4 also has ftyp/moov/mdat.
function hasVideoTrack(data: Buffer, start: number, end: number, depth = 0): boolean {
  const expected = ["trak", "mdia", "hdlr"][depth];
  for (let at = start; at + 8 <= end;) {
    const size = data.readUInt32BE(at);
    if (size < 8 || size > end - at) return false;
    if (data.toString("latin1", at + 4, at + 8) === expected) {
      if (depth === 2) return size >= 32 && data.toString("latin1", at + 16, at + 20) === "vide";
      if (hasVideoTrack(data, at + 8, at + size, depth + 1)) return true;
    }
    at += size;
  }
  return false;
}

function isMotionVideo(data: Buffer) {
  let movie = false, media = false;
  for (let offset = 0; offset < data.length;) {
    if (data.length - offset < 8) return false;
    const type = data.toString("latin1", offset + 4, offset + 8);
    let size = data.readUInt32BE(offset) || data.length - offset;
    const header = size === 1 ? 16 : 8;
    if (header === 16) {
      if (data.length - offset < header) return false;
      size = Number(data.readBigUInt64BE(offset + 8));
    }
    if (size < header || size > data.length - offset) return false;
    if (!offset && (type !== "ftyp" || size < header + 8 || !/^(iso[2-9m]|mp4[12]|avc1|M4V |MSNV)$/.test(data.toString("latin1", header, header + 4)))) return false;
    if (type === "moov") movie = hasVideoTrack(data, offset + header, offset + size);
    if (type === "mdat" && size > header) media = true;
    offset += size;
  }
  return movie && media;
}

async function readMotionImport(config: ServerConfig, input: unknown) {
  const denied = new ApiError(403, "invalid_motion_import", "仅可授权导入本会话生成的本地 MP4（最大 64 MiB）");
  if (!input || typeof input !== "object") throw denied;
  const { workspaceId, sessionId, jobId, name, bytes, authorized } = input as Record<string, unknown>;
  if (authorized !== true || typeof workspaceId !== "string" || typeof sessionId !== "string" || !sessionId.trim() ||
      typeof jobId !== "string" || typeof name !== "string" || !/^[a-z0-9-]{1,96}\.mp4$/.test(name) ||
      typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > maxMotionVideoBytes ||
      Object.keys(input).length !== 6) throw denied;
  const source = config.workspaces.find(w => w.id === workspaceId);
  if (!source || source.workspaceType !== "local" || source.hidden || source.projectType || source.fileAssistantManaged ||
      !isAbsolute(source.path) || !config.authorizedRoots.some(root => resolve(root) === source.path)) throw denied;
  const repo = await MediaGenerationRepository.open(config);
  try {
    const job = repo.get(jobId);
    if (!job || job.workspaceId !== source.id || job.sessionId !== sessionId || job.status !== "completed" ||
        job.artifact?.mimeType !== "video/mp4" || job.artifact.path !== `artifacts/${name}` || job.artifact.bytes !== bytes) throw denied;
  } finally {
    repo.close();
  }
  const path = join(source.path, "artifacts", name);
  try {
    if (await realpath(source.path) !== source.path || await realpath(dirname(path)) !== dirname(path)) throw denied;
    const before = await lstat(path);
    if (!before.isFile() || before.nlink !== 1 || before.size !== bytes) throw denied;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const verify = async () => {
        const info = await file.stat();
        if (!info.isFile() || info.nlink !== 1 || info.dev !== before.dev || info.ino !== before.ino ||
            info.size !== bytes || info.ctimeMs !== before.ctimeMs || await realpath(path) !== path) throw denied;
      };
      await verify();
      const data = Buffer.alloc(bytes);
      let offset = 0;
      while (offset < bytes) {
        const { bytesRead } = await file.read(data, offset, bytes - offset, offset);
        if (!bytesRead) throw denied;
        offset += bytesRead;
      }
      await verify();
      if (!isMotionVideo(data)) throw denied;
      return { data, asset: { path: "assets/video.mp4", name, bytes, mimeType: "video/mp4" } };
    } finally { await file.close(); }
  } catch { throw denied; }
}

type MotionManifestContent = ReturnType<typeof compileReference>;

async function createMotionManifest(root: string, template: unknown, config: ServerConfig, motionImport: unknown,
  contentOverride?: MotionManifestContent, guard?: () => Promise<void>, id: string = randomUUID()) {
  const lines = typeof template === "string" ? template.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [];
  if (!contentOverride && (!lines.length || lines.length > 100 || lines.some(line => line.length > 96 || /[\p{Cs}\x00-\x08\x0b-\x1f]/u.test(line)))) {
    throw new ApiError(400, "invalid_payload", "请输入 1 至 100 行有效分镜，每行最多 96 字");
  }
  const conflict = new ApiError(409, "workspace_conflict", "请选择未登记、非链接的空目录");
  const info = await lstat(root).catch(() => null);
  if (!info?.isDirectory() || await realpath(root) !== root) throw conflict;
  // Also reject aliases of registered roots on case-insensitive volumes.
  for (const workspace of config.workspaces) {
    if (workspace.workspaceType === "remote" || !workspace.path) continue;
    const other = await stat(workspace.path).catch(() => null);
    if (other && other.dev === info.dev && other.ino === info.ino) throw conflict;
  }
  if ((await readdir(root)).length) throw conflict;
  const video = motionImport === undefined ? null : await readMotionImport(config, motionImport);
  const verifyRoot = async () => {
    await guard?.();
    const current = await lstat(root);
    if (!current.isDirectory() || current.dev !== info.dev || current.ino !== info.ino || await realpath(root) !== root) throw conflict;
  };
  const content = contentOverride ?? { scenes: lines.map((title, index) => ({
    id: `scene-${index + 1}`, title, frames: 120, ...(video && index === 0 ? { media: video.asset.path } : {}),
  })) };
  try {
    if (video || contentOverride) {
      await verifyRoot();
      if ((await readdir(root)).length) throw conflict;
    }
    const manifest = await open(join(root, "motion.json"), "wx");
    try {
      if (guard) {
        await verifyRoot();
        const path = join(root, "motion.json");
        const info = await manifest.stat();
        if (info.nlink !== 1 || await realpath(path) !== path || !sameFile(info, await lstat(path))) throw conflict;
      }
      if (video) {
        const assets = join(root, "assets");
        await verifyRoot();
        await mkdir(assets, { mode: 0o700 });
        const target = join(root, video.asset.path);
        if (await realpath(assets) !== assets) throw conflict;
        const output = await open(target, "wx", 0o600);
        try {
          await verifyRoot();
          if (await realpath(target) !== target || (await output.stat()).nlink !== 1) throw conflict;
          await output.writeFile(video.data);
        } finally { await output.close(); }
      }
      await manifest.writeFile(JSON.stringify({ id, revision: 1, fps: 30, ...content, ...(video ? { assets: [video.asset] } : {}) }, null, 2));
    } finally { await manifest.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw conflict;
    throw error;
  }
  if (await detectMotionProject(root) !== id) throw conflict;
  return id;
}
type ReadJsonBody = (request: Request) => Promise<Record<string, unknown>>;
type ParseOptionalBoolean = (value: string | null, name: string) => boolean | undefined;

interface RegisterWorkspaceRoutesOptions {
  routes: Route[];
  config: ServerConfig;
  onWorkspacesChanged: () => void;
  jsonResponse: JsonResponse;
  readJsonBody: ReadJsonBody;
  readOptionalJsonBody: ReadJsonBody;
  parseOptionalBoolean: ParseOptionalBoolean;
  ensureWritable: (config: ServerConfig) => void;
  resolveWorkspaceWithoutBootstrap: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  serializeWorkspace: (workspace: ServerConfig["workspaces"][number]) => unknown;
  /** 后台预热该工作区在引擎中的目录实例；不得抛错、不得阻塞响应。 */
  warmWorkspaceEngine?: (workspace: WorkspaceInfo) => void;
  prepareWorkspaceRemoval?: (workspace: WorkspaceInfo) => Promise<void>;
  requireVideoWorkshop?: () => Promise<void>;
  motionChat?: {
    jobs: ReferenceJobs;
    verifySession: (workspace: WorkspaceInfo, sessionId: string, signal: AbortSignal) => Promise<void>;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(value: unknown, key: string): string {
  if (!isRecord(value)) return "";
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}

function normalizeRemoteDirectory(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

function parseJuggleWorkWorkspaceIdFromUrl(input: string | null | undefined): string | null {
  const raw = input?.trim() ?? "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    const workspaceIndex = segments.indexOf("workspace");
    const legacyIndex = segments.indexOf("w");
    const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
    return mountIndex >= 0 && segments[mountIndex + 1]
      ? decodeURIComponent(segments[mountIndex + 1])
      : null;
  } catch {
    const match = raw.match(/\/(?:workspace|w)\/([^/?#]+)/);
    if (!match?.[1]) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
}

function stripJuggleWorkWorkspaceMount(input: string | null | undefined): string | null {
  const raw = input?.trim() ?? "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    const workspaceIndex = segments.indexOf("workspace");
    const legacyIndex = segments.indexOf("w");
    const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
    if (mountIndex >= 0 && segments[mountIndex + 1]) {
      const prefix = segments.slice(0, mountIndex).join("/");
      url.pathname = prefix ? `/${prefix}` : "/";
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    return raw.replace(/\/(?:workspace|w)\/[^/?#]+.*$/, "").replace(/\/+$/, "") || raw;
  }
}

function juggleworkRemoteWorkspaceId(hostUrl: string, workspaceId: string | null | undefined): string {
  const remoteWorkspaceId = workspaceId?.trim() || parseJuggleWorkWorkspaceIdFromUrl(hostUrl);
  return remoteWorkspaceId ? `rem_${remoteWorkspaceId}` : workspaceIdForRemote(hostUrl, null);
}

function workspaceDirectoryCandidates(workspace: Record<string, unknown>): string[] {
  const opencode = isRecord(workspace.opencode) ? workspace.opencode : {};
  return [workspace.directory, workspace.path, opencode.directory]
    .map(normalizeRemoteDirectory)
    .filter(Boolean);
}

function selectJuggleWorkWorkspaceForConnection(list: unknown, directory: string | null): Record<string, unknown> | null {
  if (!isRecord(list)) return null;
  const rawItems = Array.isArray(list.items)
    ? list.items
    : Array.isArray(list.workspaces)
      ? list.workspaces
      : [];
  const items = rawItems.filter(isRecord);
  if (!items.length) return null;

  const expectedDirectory = normalizeRemoteDirectory(directory);
  if (expectedDirectory) {
    return items.find((item) => workspaceDirectoryCandidates(item).includes(expectedDirectory)) ?? null;
  }

  const activeId = readStringField(list, "activeId");
  return (activeId ? items.find((item) => readStringField(item, "id") === activeId) : null) ?? items[0] ?? null;
}

function juggleworkWorkspaceDisplayName(workspace: Record<string, unknown>): string | null {
  return readStringField(workspace, "displayName")
    || readStringField(workspace, "juggleworkWorkspaceName")
    || readStringField(workspace, "name")
    || readStringField(workspace, "id")
    || null;
}

async function fetchJuggleWorkWorkspaceList(hostUrl: string, token: string, hostToken: string): Promise<unknown> {
  const url = `${hostUrl.replace(/\/+$/, "")}/workspaces`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (hostToken) headers.set("X-JuggleWork-Host-Token", hostToken);

  try {
    const response = await externalFetch(url, { headers, signal: controller.signal });
    if (!response.ok) {
      throw new ApiError(
        502,
        "jugglework_workspace_discovery_failed",
        `JuggleWork workspace discovery failed (${response.status} ${response.statusText || "HTTP error"})`,
      );
    }
    return await response.json();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "jugglework_workspace_discovery_failed", "JuggleWork workspace discovery failed", {
      error: String(error),
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function discoverJuggleWorkWorkspace(input: {
  hostUrl: string;
  token: string;
  hostToken: string;
  directory: string | null;
}): Promise<Record<string, unknown> | null> {
  const list = await fetchJuggleWorkWorkspaceList(input.hostUrl, input.token, input.hostToken);
  return selectJuggleWorkWorkspaceForConnection(list, input.directory);
}

function ensurePlainObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  return value;
}

async function readServerConfigFile(configPath: string): Promise<Record<string, unknown>> {
  if (!(await exists(configPath))) {
    return {};
  }

  try {
    const raw = await readFile(configPath, "utf8");
    return ensurePlainObject(JSON.parse(raw));
  } catch (error) {
    throw new ApiError(422, "invalid_json", "Failed to parse server config", {
      path: configPath,
      error: String(error),
    });
  }
}

function serializeWorkspaceConfigEntry(workspace: WorkspaceInfo): Record<string, unknown> {
  const isLocalWorkspace = workspace.workspaceType !== "remote";
  return {
    id: workspace.id,
    path: workspace.path,
    name: workspace.name,
    preset: workspace.preset,
    workspaceType: workspace.workspaceType,
    ...(workspace.hidden ? { hidden: true } : {}),
    ...(workspace.projectType === "game" ? { projectType: "game", gameProjectId: workspace.gameProjectId } : {}),
    ...(isLocalWorkspace && !workspace.hidden && workspace.projectType === "motion"
      ? { projectType: "motion", motionProjectId: workspace.motionProjectId } : {}),
    ...(workspace.fileAssistantManaged ? { fileAssistantManaged: true } : {}),
    ...(workspace.remoteType ? { remoteType: workspace.remoteType } : {}),
    ...(!isLocalWorkspace && workspace.baseUrl ? { baseUrl: workspace.baseUrl } : {}),
    ...(!isLocalWorkspace && workspace.directory ? { directory: workspace.directory } : {}),
    ...(workspace.displayName ? { displayName: workspace.displayName } : {}),
    ...(workspace.juggleworkHostUrl ? { juggleworkHostUrl: workspace.juggleworkHostUrl } : {}),
    ...(workspace.juggleworkToken ? { juggleworkToken: workspace.juggleworkToken } : {}),
    ...(workspace.juggleworkWorkspaceId ? { juggleworkWorkspaceId: workspace.juggleworkWorkspaceId } : {}),
    ...(workspace.juggleworkWorkspaceName ? { juggleworkWorkspaceName: workspace.juggleworkWorkspaceName } : {}),
    ...(workspace.sandboxBackend ? { sandboxBackend: workspace.sandboxBackend } : {}),
    ...(workspace.sandboxRunId ? { sandboxRunId: workspace.sandboxRunId } : {}),
    ...(workspace.sandboxContainerName ? { sandboxContainerName: workspace.sandboxContainerName } : {}),
    ...(!isLocalWorkspace && workspace.opencodeUsername ? { opencodeUsername: workspace.opencodeUsername } : {}),
    ...(!isLocalWorkspace && workspace.opencodePassword ? { opencodePassword: workspace.opencodePassword } : {}),
  };
}

export async function persistServerWorkspaceState(config: ServerConfig): Promise<boolean> {
  const configPath = config.configPath?.trim() ?? "";
  if (!configPath) return false;

  const parsed = await readServerConfigFile(configPath);
  const activeIds = new Set(config.workspaces.map((workspace) => workspace.id));
  // 只补回本次隔离的登记；正常重新登记的同 ID 条目优先，不合并磁盘旧列表。
  const workspaces = [
    ...config.workspaces,
    ...(config.quarantinedWorkspaces ?? []).filter((workspace) => !activeIds.has(workspace.id)),
  ];
  const next = {
    ...parsed,
    workspaces: workspaces.map(serializeWorkspaceConfigEntry),
    authorizedRoots: Array.from(new Set(config.authorizedRoots.map((root) => resolve(root)))),
  };

  await ensureDir(dirname(configPath));
  const tmpPath = `${configPath}.tmp.${shortId()}`;
  try {
    await writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    await rename(tmpPath, configPath);
    return true;
  } finally {
    try {
      await rm(tmpPath);
    } catch {
      // ignore
    }
  }
}

export type IndexedGame = { workspaceId: string; root: string; gameProjectId: string };

// Only the embedded host supplies these bindings, never a request body or a
// workspace-owned file. Do not recreate forgotten registrations from the index.
export async function publishGameWorkspaces(config: ServerConfig, games: IndexedGame[], allowLocalConversion = false) {
  if (config.readOnly || !games.length) return;
  const changes = new Map<WorkspaceInfo, WorkspaceInfo>();
  for (const game of games) {
    const entry = config.workspaces.find(item => item.id === game.workspaceId);
    if (!entry || (!entry.hidden && !allowLocalConversion) || entry.fileAssistantManaged || entry.workspaceType !== "local" ||
        entry.gameProjectId || entry.projectType ||
        entry.path !== game.root || !game.gameProjectId) continue;
    const next = { ...entry, projectType: "game" as const, gameProjectId: game.gameProjectId };
    delete next.hidden;
    changes.set(entry, next);
  }
  if (!changes.size) return;
  const workspaces = config.workspaces.map(entry => changes.get(entry) ?? entry);
  await persistServerWorkspaceState({ ...config, workspaces });
  config.workspaces = config.workspaces.map(entry => changes.get(entry) ?? entry);
}

export function registerWorkspaceRoutes(options: RegisterWorkspaceRoutesOptions): void {
  const {
    routes,
    config,
    onWorkspacesChanged,
    jsonResponse,
    readJsonBody,
    readOptionalJsonBody,
    parseOptionalBoolean,
    ensureWritable,
    resolveWorkspaceWithoutBootstrap,
    serializeWorkspace,
    warmWorkspaceEngine,
    prepareWorkspaceRemoval,
    motionChat,
  } = options;

  const resolveWorkspaceForRegistry = async (id: string): Promise<WorkspaceInfo> => {
    const workspaceId = id.trim();
    const aliasWorkspaceId = workspaceId.startsWith("rem_") ? workspaceId.slice("rem_".length) : "";
    const workspace =
      config.workspaces.find((entry) => entry.id === workspaceId) ??
      (aliasWorkspaceId ? config.workspaces.find((entry) => entry.id === aliasWorkspaceId) : undefined);
    if (!workspace) {
      throw new ApiError(404, "workspace_not_found", "Workspace not found");
    }
    if (workspace.workspaceType === "remote") {
      return { ...workspace, path: workspace.path?.trim() ?? "" };
    }
    // Registry mutations and navigation must not bootstrap files: bootstrap
    // may require an engine reload, while merely selecting a workspace must
    // never disturb its active runs.
    return resolveWorkspaceWithoutBootstrap(config, id);
  };

  addRoute(routes, "POST", "/workspaces/local", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    if (body.motionTemplate !== undefined || body.motionReference !== undefined || body.motionImport !== undefined || body.motionProjectId !== undefined) {
      await options.requireVideoWorkshop?.();
    }
    if (body.motionReference === undefined) return createLocalWorkspace(ctx, body);
    const owner = referenceOwner(ctx);
    const reference = body.motionReference as { id?: unknown; revision?: unknown } | null;
    if (!reference || typeof reference.id !== "string" || !Number.isSafeInteger(reference.revision) ||
        Number(reference.revision) < 1 || body.motionTemplate !== undefined || body.motionImport !== undefined ||
        body.motionProjectId !== undefined || body.gameProjectId !== undefined ||
        body.purpose === "jugglegame-project" || body.purpose === "jugglegame" ||
        typeof body.folderPath !== "string" || body.folderPath.trim() !== body.folderPath || !isAbsolute(body.folderPath)) {
      throw new ApiError(400, "invalid_payload", "请选择本地空目录和有效的参考草稿版本，不可同时使用模板或视频交接");
    }
    return createFromReference(owner, reference.id, Number(reference.revision), resolve(body.folderPath),
      (draft, creation) => createLocalWorkspace(ctx, body, { draft, creation }));
  });

  if (motionChat) {
    type Delivery = { activeId: string; motionProjectId: string; persisted: boolean };
    type Intent = { fingerprint: string; pending: Promise<Delivery>; expires?: number };
    const intents = new Map<string, Intent>();
    let registration = Promise.resolve();
    const forbiddenParent = () => new ApiError(403, "motion_chat_workspace_forbidden", "当前工作区不是符合条件的已授权本地目录");
    const conflict = () => new ApiError(409, "workspace_conflict", "Motion 工程目录已变更或不存在");
    addRoute(routes, "POST", "/workspace/:id/motion-chat", "host", async ctx => {
      const owner = referenceOwner(ctx);
      ensureWritable(config);
      if (ctx.url.search) throw new ApiError(400, "invalid_payload", "此接口不接受查询参数");
      const input = await readMotionChat(ctx.request);
      const parent = config.workspaces.find(workspace => workspace.id === ctx.params.id);
      if (!parent) throw new ApiError(404, "workspace_not_found", "Workspace not found");
      if (parent.workspaceType !== "local" || parent.hidden || parent.fileAssistantManaged || parent.projectType === "game" ||
          !isAbsolute(parent.path) || resolve(parent.path) !== parent.path) throw forbiddenParent();
      const parentInfo = await canonicalDirectory(parent.path);
      if (!parentInfo) throw forbiddenParent();
      const verifyParent = async () => {
        const current = config.workspaces.find(workspace => workspace.id === parent.id);
        if (!current || current.path !== parent.path || current.workspaceType !== "local" || current.hidden ||
            current.fileAssistantManaged || current.projectType === "game" || !await authorizedMotionPath(config, parent.path)) throw forbiddenParent();
        const info = await canonicalDirectory(parent.path);
        if (!info || !sameFile(info, parentInfo)) throw forbiddenParent();
      };
      const signal = AbortSignal.any([ctx.request.signal, AbortSignal.timeout(105_000)]);
      await verifyParent();
      await motionChat.verifySession(parent, input.sessionId, signal);
      const key = JSON.stringify([owner, parent.id, input.sessionId, input.requestId]);
      const fingerprint = JSON.stringify(input);
      const now = Date.now();
      for (const [id, entry] of intents) if (entry.expires !== undefined && entry.expires <= now) intents.delete(id);
      const existing = intents.get(key);
      if (existing && existing.fingerprint !== fingerprint) {
        throw new ApiError(409, "motion_chat_request_conflict", "同一 requestId 不可用于不同的创建内容");
      }
      if (!existing && intents.size >= 1024) throw new ApiError(429, "motion_chat_capacity", "Motion 创建请求过多，请稍后重试");

      const create = async (): Promise<Delivery> => {
        const source = input.source;
        let content: MotionManifestContent;
        signal.throwIfAborted();
        if (source) {
          const draft = await motionChat.jobs.analyzeOnce(owner, async signal => {
            await verifyParent();
            return source.kind === "local" ? openLocalMotionReference(config, parent.path, source.value, signal)
              : openReferenceUrl(source.value, signal);
          }, signal);
          content = compileReference(draft);
          await motionChat.verifySession(parent, input.sessionId, signal);
        } else {
          content = { aspectRatio: "16:9", resolution: 720, scenes: input.scenes!.map((scene, index) => ({ ...scene, id: `scene-${index + 1}` })) };
        }
        if (input.aspectRatio) content.aspectRatio = input.aspectRatio;
        const pending = registration.then(async () => {
          signal.throwIfAborted();
          await verifyParent();
          const projectId = randomUUID();
          const folder = input.reuseWorkspace ? join(parent.path, "artifacts") : parent.path;
          if (input.reuseWorkspace) {
            await mkdir(folder, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
            if (!await canonicalDirectory(folder)) throw conflict();
          }
          const root = join(folder, `motion-${projectId}`);
          await mkdir(root, { mode: 0o700 });
          const info = await canonicalDirectory(root);
          if (!info) throw conflict();
          const guard = async () => {
            await verifyParent();
            const current = await canonicalDirectory(root);
            if (!current || !sameFile(info, current)) throw conflict();
          };
          try {
            if (input.reuseWorkspace) {
              await createMotionManifest(root, undefined, config, undefined, content, guard, projectId);
              return jsonResponse({ activeId: parent.id, persisted: true, projectId });
            }
            const response = await createLocalWorkspace(ctx, { folderPath: root }, undefined, { content, guard });
            return response;
          } catch (error) {
            // Only remove an unchanged empty directory. Never recursively delete a workspace path.
            await guard().then(() => rmdir(root)).catch(() => undefined);
            throw error;
          }
        });
        registration = pending.then(() => undefined, () => undefined);
        return pending.then(async response => {
          const { activeId, persisted, projectId } = await response.json() as { activeId: string; persisted: boolean; projectId?: string };
          if (input.reuseWorkspace && projectId) return { activeId, persisted, motionProjectId: projectId };
          const entry = config.workspaces.find(workspace => workspace.id === activeId);
          if (!entry?.motionProjectId) throw conflict();
          return { activeId, persisted, motionProjectId: entry.motionProjectId };
        });
      };

      const intent = existing ?? { fingerprint, pending: create() };
      if (!existing) {
        intents.set(key, intent);
        void intent.pending.then(() => { intent.expires = Date.now() + 60 * 60_000; }, () => { intents.delete(key); });
      }
      const { activeId, persisted, motionProjectId } = await intent.pending;
      await verifyParent();
      if (input.reuseWorkspace) {
        const root = join(parent.path, "artifacts", `motion-${motionProjectId}`);
        if (!await canonicalDirectory(root) || await detectMotionProject(root) !== motionProjectId) throw conflict();
        return Response.json({ activeId, projectId: motionProjectId, persisted }, {
          status: existing ? 200 : 201, headers: { "Cache-Control": "no-store" },
        });
      }
      const created = config.workspaces.find(workspace => workspace.id === activeId);
      if (!created || created.hidden || created.workspaceType !== "local" || created.projectType !== "motion" ||
          created.motionProjectId !== motionProjectId || dirname(created.path) !== parent.path ||
          !await canonicalDirectory(created.path) || await detectMotionProject(created.path) !== motionProjectId) throw conflict();
      return Response.json({ activeId, workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace), persisted },
        { status: existing ? 200 : 201, headers: { "Cache-Control": "no-store" } });
    });
  }

  async function createLocalWorkspace(ctx: RequestContext, body: Record<string, unknown>,
    reference?: { draft: ReferenceJob; creation: { projectId?: string } },
    chat?: { content: MotionManifestContent; guard: () => Promise<void> }) {
    const folderPath = typeof body.folderPath === "string" ? body.folderPath.trim() : "";
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : basename(folderPath || "Workspace");
    const preset = typeof body.preset === "string" && body.preset.trim() ? body.preset.trim() : "starter";

    if (!folderPath) {
      throw new ApiError(400, "invalid_payload", "folderPath is required");
    }

    const workspacePath = resolve(folderPath);
    const workspaceId = workspaceIdForPath(workspacePath);
    const creatingGame = body.purpose === "jugglegame-project";
    const gameWorkspace = creatingGame || body.purpose === "jugglegame";
    const existing = config.workspaces.find(entry => entry.id === workspaceId ||
      (entry.workspaceType !== "remote" && entry.path === workspacePath));
    const creatingMotion = body.motionTemplate !== undefined || !!reference || !!chat;
    const previousProjectId = reference?.creation.projectId;
    if (!creatingMotion && body.motionImport !== undefined) throw new ApiError(400, "invalid_payload", "视频素材仅可导入新工程");
    if (creatingMotion && ((existing && (!previousProjectId || existing.motionProjectId !== previousProjectId)) || gameWorkspace || body.gameProjectId !== undefined ||
        body.motionProjectId !== undefined || !isAbsolute(folderPath) || folderPath !== body.folderPath)) {
      throw new ApiError(409, "workspace_conflict", "请选择未登记的本地空目录");
    }
    if (body.motionProjectId !== undefined && (gameWorkspace || existing?.projectType !== "motion")) {
      throw new ApiError(409, "workspace_conflict", "Motion project is no longer registered");
    }
    if (existing && (existing.workspaceType === "remote" || existing.path !== workspacePath)) {
      throw new ApiError(409, "workspace_conflict", "Workspace identity mismatch");
    }
    if (creatingGame && existing) throw new ApiError(409, "workspace_conflict", "Workspace already registered");
    if (existing?.projectType === "game" && existing.path === workspacePath) {
      if (gameWorkspace) {
        if (body.gameProjectId !== existing.gameProjectId) throw new ApiError(409, "workspace_conflict", "Game project mismatch");
        return jsonResponse({ workspaceId: existing.id });
      }
      return jsonResponse({ activeId: existing.id, workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace), persisted: true });
    }
    if (gameWorkspace && body.gameProjectId) throw new ApiError(409, "workspace_conflict", "Game workspace is no longer registered");
    if (gameWorkspace || existing?.hidden) {
      if (existing && (!gameWorkspace || !existing.hidden || (existing.name !== "JuggleGame" && existing.name !== basename(workspacePath)))) {
        throw new ApiError(409, "workspace_conflict", "Workspace already belongs to another surface");
      }
      if (existing) return jsonResponse({ workspaceId: existing.id });
    }
    const motionProjectId = creatingMotion && !previousProjectId ? await createMotionManifest(workspacePath, body.motionTemplate, config, body.motionImport,
      chat?.content ?? (reference && compileReference(reference.draft)), chat?.guard)
      : gameWorkspace || existing?.fileAssistantManaged ? undefined : await detectMotionProject(workspacePath);
    if (previousProjectId && previousProjectId !== motionProjectId) {
      throw new ApiError(409, "workspace_conflict", "先前创建的参考工程已变更或不存在");
    }
    if (reference) reference.creation.projectId = motionProjectId;
    if ((existing?.projectType === "motion" && (!motionProjectId || existing.motionProjectId !== motionProjectId)) ||
        (body.motionProjectId !== undefined && body.motionProjectId !== motionProjectId)) {
      throw new ApiError(409, "workspace_conflict", "Motion project mismatch");
    }
    if (existing && motionProjectId) {
      if (existing.projectType !== "motion") {
        config.workspaces = config.workspaces.map(entry => entry === existing
          ? { ...entry, projectType: "motion", motionProjectId } : entry);
        await persistServerWorkspaceState(config);
        onWorkspacesChanged();
      }
      return jsonResponse({ activeId: existing.id, workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace), persisted: !!config.configPath });
    }
    if (chat) await chat.guard(); // Fresh Motion directories have no engine config to bootstrap.
    else {
      await ensureDir(workspacePath);
      await ensureWorkspaceFiles(workspacePath, preset);
    }
    // Seed the per-workspace jugglework config in the runtime DB (replaces the
    // legacy `.opencode/jugglework.json` file). No-op if a row already exists.
    await seedJuggleWorkWorkspaceConfigIfEmpty(
      config,
      workspaceId,
      defaultWorkspaceJuggleWorkConfig(workspacePath, preset),
    );

    const workspace: WorkspaceInfo = {
      id: workspaceId,
      name: gameWorkspace ? basename(workspacePath) : name,
      ...(gameWorkspace ? { hidden: true } : {}),
      ...(motionProjectId ? { projectType: "motion", motionProjectId } : {}),
      path: workspacePath,
      preset,
      workspaceType: "local",
      ...inheritWorkspaceOpencodeConnection(config),
    };

    await chat?.guard();
    const workspaces = gameWorkspace ? [...config.workspaces, workspace] : [workspace, ...config.workspaces.filter((entry) => entry.id !== workspace.id)];
    const authorizedRoots = config.authorizedRoots.some((root) => resolve(root) === workspacePath)
      ? config.authorizedRoots : [...config.authorizedRoots, workspacePath];
    let persisted: boolean;
    if (chat) {
      persisted = await persistServerWorkspaceState({ ...config, workspaces, authorizedRoots });
      config.workspaces = [workspace, ...config.workspaces.filter(entry => entry.id !== workspace.id)];
      if (!config.authorizedRoots.includes(workspacePath)) config.authorizedRoots = [...config.authorizedRoots, workspacePath];
    } else {
      config.workspaces = workspaces;
      config.authorizedRoots = authorizedRoots;
      persisted = await persistServerWorkspaceState(config);
    }
    onWorkspacesChanged();
    // 后台预热新目录的引擎实例，不等待、不影响响应。
    warmWorkspaceEngine?.(workspace);

    const audit = recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.create",
      target: workspace.path,
      summary: `Created workspace ${name}`,
      timestamp: Date.now(),
    });
    if (chat) await audit.catch(error => console.warn("[motion-chat] workspace creation audit failed", error));
    else await audit;

    if (gameWorkspace) return jsonResponse({ workspaceId: workspace.id }, 201);
    return jsonResponse({
      activeId: workspace.id,
      workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
      persisted,
    }, 201);
  }

  addRoute(routes, "POST", "/workspaces/remote", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const baseUrl = readStringField(body, "baseUrl");
    if (!baseUrl) {
      throw new ApiError(400, "invalid_payload", "baseUrl is required");
    }
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new ApiError(400, "invalid_payload", "baseUrl must start with http:// or https://");
    }

    const remoteType = readStringField(body, "remoteType") === "opencode" ? "opencode" : "jugglework";
    const directory = readStringField(body, "directory") || null;
    const displayName = readStringField(body, "displayName") || null;
    const rawJuggleWorkHostUrl = readStringField(body, "juggleworkHostUrl") || null;
    const juggleworkHostUrl = remoteType === "jugglework"
      ? stripJuggleWorkWorkspaceMount(rawJuggleWorkHostUrl ?? baseUrl)
      : rawJuggleWorkHostUrl;
    const juggleworkToken = readStringField(body, "juggleworkToken");
    const juggleworkHostToken = readStringField(body, "juggleworkHostToken");
    const sandboxBackend = readStringField(body, "sandboxBackend");
    const sandboxRunId = readStringField(body, "sandboxRunId");
    const sandboxContainerName = readStringField(body, "sandboxContainerName");
    let juggleworkWorkspaceId = remoteType === "jugglework"
      ? readStringField(body, "juggleworkWorkspaceId")
        || parseJuggleWorkWorkspaceIdFromUrl(rawJuggleWorkHostUrl)
        || parseJuggleWorkWorkspaceIdFromUrl(baseUrl)
      : "";
    let juggleworkWorkspaceName = readStringField(body, "juggleworkWorkspaceName") || null;

    if (remoteType === "jugglework" && !juggleworkWorkspaceId) {
      const discovered = await discoverJuggleWorkWorkspace({
        hostUrl: juggleworkHostUrl ?? baseUrl,
        token: juggleworkToken,
        hostToken: juggleworkHostToken,
        directory,
      });
      juggleworkWorkspaceId = discovered ? readStringField(discovered, "id") : "";
      juggleworkWorkspaceName = discovered ? juggleworkWorkspaceDisplayName(discovered) : juggleworkWorkspaceName;
      if (!juggleworkWorkspaceId) {
        throw new ApiError(
          400,
          "jugglework_workspace_not_found",
          directory
            ? `JuggleWork server has no workspace matching ${directory}.`
            : "JuggleWork server returned no workspaces.",
        );
      }
    }

    const workspace: WorkspaceInfo = {
      id: remoteType === "jugglework"
        ? juggleworkRemoteWorkspaceId(juggleworkHostUrl ?? baseUrl, juggleworkWorkspaceId)
        : workspaceIdForRemote(baseUrl, directory),
      name: displayName ?? juggleworkWorkspaceName ?? "Remote workspace",
      path: directory ?? "",
      preset: "remote",
      workspaceType: "remote",
      remoteType,
      baseUrl: remoteType === "jugglework" ? (juggleworkHostUrl ?? baseUrl) : baseUrl,
      ...(directory ? { directory } : {}),
      ...(displayName ? { displayName } : {}),
      ...(remoteType === "jugglework" && juggleworkHostUrl ? { juggleworkHostUrl } : {}),
      ...(juggleworkToken ? { juggleworkToken } : {}),
      ...(remoteType === "jugglework" && juggleworkWorkspaceId ? { juggleworkWorkspaceId } : {}),
      ...(remoteType === "jugglework" && juggleworkWorkspaceName ? { juggleworkWorkspaceName } : {}),
      ...(sandboxBackend ? { sandboxBackend } : {}),
      ...(sandboxRunId ? { sandboxRunId } : {}),
      ...(sandboxContainerName ? { sandboxContainerName } : {}),
    };

    config.workspaces = [workspace, ...config.workspaces.filter((entry) => entry.id !== workspace.id)];
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.create",
      target: workspace.path || workspace.baseUrl || "workspace",
      summary: `Created remote workspace ${workspace.name}`,
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: workspace.id,
      workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
      persisted,
    }, 201);
  });

  addRoute(routes, "PATCH", "/workspaces/:id/display-name", "host", async (ctx) => {
    ensureWritable(config);
    const workspace = await resolveWorkspaceForRegistry(ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const nextDisplayName = typeof body.displayName === "string" && body.displayName.trim()
      ? body.displayName.trim()
      : undefined;

    config.workspaces = config.workspaces.map((entry) =>
      entry.id === workspace.id
        ? {
            ...entry,
            displayName: nextDisplayName,
            name: nextDisplayName ?? entry.name,
          }
        : entry,
    );

    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.rename",
      target: workspace.path || workspace.baseUrl || "workspace",
      summary: `Updated workspace display name${nextDisplayName ? ` to ${nextDisplayName}` : ""}`,
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: visibleWorkspaces(config.workspaces)[0]?.id ?? null,
      workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
      persisted,
    });
  });

  addRoute(routes, "POST", "/workspaces/:id/activate", "host", async (ctx) => {
    const workspace = await resolveWorkspaceForRegistry(ctx.params.id);
    const queryPersist = parseOptionalBoolean(ctx.url.searchParams.get("persist"), "persist");
    const body = queryPersist === undefined ? await readOptionalJsonBody(ctx.request) : {};
    const persist = queryPersist ?? (body.persist === true);
    if (persist) ensureWritable(config);
    config.workspaces = [
      workspace,
      ...config.workspaces.filter((entry) => entry.id !== workspace.id),
    ];
    const persisted = persist ? await persistServerWorkspaceState(config) : false;
    if (persist) onWorkspacesChanged();
    // 只预热被激活的这一个工作区；其余工作区保持按需初始化。
    warmWorkspaceEngine?.(workspace);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.activate",
      target: "workspace",
      summary: "Switched active workspace",
      timestamp: Date.now(),
    });
    // Activation is navigation/registry state only. Engine reload is an
    // explicit, separately gated operation because disposing a directory also
    // aborts every active OpenCode run in that workspace.
    return jsonResponse({ activeId: workspace.id, workspace: serializeWorkspace(workspace), persisted });
  });

  addRoute(routes, "DELETE", "/workspaces/:id", "host", async (ctx) => {
    ensureWritable(config);

    const workspaceId = ctx.params.id.trim();
    const quarantined = !config.workspaces.some((entry) => entry.id === workspaceId)
      ? config.quarantinedWorkspaces?.find((entry) => entry.id === workspaceId) : undefined;
    const workspace = quarantined ?? await resolveWorkspaceForRegistry(workspaceId);
    // 隔离项没有可运行的引擎；删除仅操作登记，不能访问其无效 cwd。
    if (!quarantined) await prepareWorkspaceRemoval?.(workspace);

    const before = config.workspaces.length + (config.quarantinedWorkspaces?.length ?? 0);
    config.workspaces = config.workspaces.filter((entry) => entry.id !== workspace.id);
    config.quarantinedWorkspaces = config.quarantinedWorkspaces?.filter((entry) => entry.id !== workspace.id);
    const deleted = before !== config.workspaces.length + (config.quarantinedWorkspaces?.length ?? 0);

    if (deleted && workspace.workspaceType === "local") {
      // Only remove exact matches; authorizedRoots can contain broader entries.
      config.authorizedRoots = config.authorizedRoots.filter((root) => resolve(root) !== resolve(workspace.path));
    }
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    if (!quarantined) await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.delete",
      target: "workspace",
      summary: "Deleted workspace from JuggleWork server",
      timestamp: Date.now(),
    });

    const active = visibleWorkspaces(config.workspaces)[0] ?? null;
    return jsonResponse({
      ok: true,
      deleted,
      persisted,
      activeId: active?.id ?? null,
      items: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
      workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
    });
  });
}
