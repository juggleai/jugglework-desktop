import { ApiError } from "../errors.js";
import { requireMediaAccess } from "../media-generation/media-service.js";
import type { MediaEntry } from "../media-generation/service-registry.js";
import { hashToken } from "../utils.js";
import { canonicalDirectory } from "../motion-reference/chat.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

export type WorkshopAllowed = (id: string, version: string, capability: string) => Promise<boolean>;

type Options = {
  services: ReadonlyMap<string, MediaEntry>;
  verifySession: (workspace: WorkspaceInfo, id: string, signal: AbortSignal) => Promise<void>;
  workshopAllowed?: WorkshopAllowed;
  resolveWorkspaceWithoutBootstrap: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  authorizeWrite: (ctx: RequestContext) => void;
  readJsonBody: (request: Request) => Promise<Record<string, unknown>>;
};

const base = "/workspace/:id/workshops/:plugin/:version/media/:service";
const invalid = () => new ApiError(400, "invalid_media_parameters", "媒体请求参数无效。");
const json = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });
const binary = ({ bytes, contentType }: { bytes: Uint8Array<ArrayBuffer>; contentType: string }) =>
  new Response(bytes, { headers: {
    "Content-Type": contentType, "Content-Length": String(bytes.byteLength),
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
  } });
const notFound = () => new ApiError(404, "media_service_not_found", "未找到媒体服务。");

async function audioBody(request: Request, max = 16 * 1024) {
  const tooLarge = () => new ApiError(413, "audio_request_too_large", "音频请求过大。");
  if (Number(request.headers.get("content-length")) > max) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw invalid();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.byteLength) > max) { void reader.cancel().catch(() => {}); throw tooLarge(); }
    chunks.push(value);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch { /* Never echo parser diagnostics containing private samples. */ }
  throw invalid();
}

export function registerWorkshopMediaRoutes(routes: Route[], options: Options) {
  async function access(ctx: RequestContext, ...keys: string[]) {
    const { id, plugin, version, service } = ctx.params;
    const entry = options.services.get(service);
    if (!entry || entry.capability === "media:audio" && plugin !== "workshop-sound") throw notFound();
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(plugin) || !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(version)) throw invalid();
    const query = ctx.url.searchParams;
    for (const key of query.keys()) if (!keys.includes(key) || query.getAll(key).length !== 1) throw invalid();

    const workspace = await options.resolveWorkspaceWithoutBootstrap(ctx.config, id);
    if (workspace.workspaceType !== "local" || !await canonicalDirectory(workspace.path)) {
      throw new ApiError(403, "media_workspace_invalid", "仅支持已授权的本地工作区。");
    }
    // Only the server registry chooses the capability. Capture the same identity for revalidation.
    const { capability } = entry;
    const authorize = async () => await options.workshopAllowed?.(plugin, version, capability) === true;
    await requireMediaAccess(authorize);
    const enroll = async () => await authorize() && await options.workshopAllowed?.(plugin, version, "voice:enroll") === true;
    const actor = ctx.actor?.tokenHash;
    if (entry.capability === "media:audio" && !actor) throw new ApiError(401, "unauthorized", "缺少身份验证。");
    // Desktop's primary token can rotate on restart. Never key private data by a client-supplied header.
    const owner = hashToken(JSON.stringify([workspace.id, workspace.path, actor === hashToken(ctx.config.token) ? "desktop" : actor]));
    return { workspace, entry, authorize, enroll, owner };
  }

  async function session(ctx: RequestContext, a: Awaited<ReturnType<typeof access>>, sessionId: unknown) {
    if (typeof sessionId !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(sessionId)) throw invalid();
    await options.verifySession(a.workspace, sessionId, ctx.request.signal);
    return { ...a, sessionId };
  }

  addRoute(routes, "GET", `${base}/models`, "client", async ctx => {
    const a = await access(ctx, "mode"), mode = ctx.url.searchParams.get("mode");
    return json(a.entry.capability === "media:audio" ? await a.entry.service.models(a, mode) : await a.entry.service.models(a.workspace, mode));
  });
  addRoute(routes, "GET", `${base}/jobs`, "client", async ctx => {
    const a = await access(ctx, "sessionId"), id = ctx.url.searchParams.get("sessionId");
    return json(a.entry.capability === "media:audio" ? await a.entry.service.jobs(await session(ctx, a, id)) : a.entry.service.jobs(a.workspace, id));
  });
  addRoute(routes, "POST", `${base}/generate`, "client", async ctx => {
    options.authorizeWrite(ctx);
    const a = await access(ctx);
    if (a.entry.capability === "media:audio") {
      const { sessionId, ...body } = await audioBody(ctx.request, 14 * 1024 * 1024);
      return json(await a.entry.service.generate(await session(ctx, a, sessionId), body));
    }
    const { workspace, authorize, entry: { service } } = a;
    const body = await options.readJsonBody(ctx.request);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !service.generateFields.includes(key))) throw invalid();
    return json(await service.generate(workspace, body, authorize));
  });
  addRoute(routes, "GET", `${base}/assets`, "client", async ctx => {
    const a = await access(ctx);
    return json(a.entry.capability === "media:audio" ? await a.entry.service.assets(a, ctx.request.signal) : await a.entry.service.assets(a.workspace, ctx.request.signal));
  });
  addRoute(routes, "GET", `${base}/preview`, "client", async ctx => {
    const a = await access(ctx, "path"), path = ctx.url.searchParams.get("path") ?? "";
    return binary(a.entry.capability === "media:audio" ? await a.entry.service.preview(a, path) : await a.entry.service.preview(a.workspace, path));
  });

  async function audio(ctx: RequestContext, sensitive: boolean, ...keys: string[]) {
    if (ctx.params.service !== "audio") throw notFound();
    const post = ctx.request.method === "POST";
    if (ctx.request.method !== "GET") options.authorizeWrite(ctx);
    const a = await access(ctx, ...(post ? [] : ["sessionId", ...keys]));
    if (a.entry.capability !== "media:audio") throw notFound();
    if (sensitive) await requireMediaAccess(a.enroll);
    const { sessionId, ...args } = post ? await audioBody(ctx.request) : Object.fromEntries(ctx.url.searchParams);
    if (Object.keys(args).some(key => !keys.includes(key))) throw invalid();
    return { service: a.entry.service, scope: await session(ctx, a, sessionId), args };
  }

  addRoute(routes, "GET", `${base}/voices`, "client", async ctx => {
    const { service, scope, args } = await audio(ctx, false, "providerID", "modelID", "mode");
    return json(await service.voices(scope, args));
  });
  addRoute(routes, "GET", `${base}/jobs/:jobId`, "client", async ctx => {
    const { service, scope } = await audio(ctx, false);
    return json(await service.job(scope, ctx.params.jobId));
  });
  addRoute(routes, "POST", `${base}/jobs/:jobId/cancel`, "client", async ctx => {
    const { service, scope } = await audio(ctx, false);
    return json(await service.job(scope, ctx.params.jobId, true));
  });
  addRoute(routes, "GET", `${base}/jobs/:jobId/audition`, "client", async ctx => {
    const { service, scope } = await audio(ctx, true, "candidateId");
    return binary(await service.audition(scope, ctx.params.jobId, ctx.url.searchParams.get("candidateId") ?? undefined));
  });
  addRoute(routes, "POST", `${base}/voices`, "client", async ctx => {
    const { service, scope, args } = await audio(ctx, true, "jobId", "candidateId", "name", "clientRequestId");
    return json(await service.save(scope, args));
  });
  addRoute(routes, "DELETE", `${base}/voices/:voiceRef`, "client", async ctx => {
    // The desktop client's DELETE deadline includes session verification and native consent.
    const signal = AbortSignal.any([ctx.request.signal, AbortSignal.timeout(30_000)]);
    const { service, scope } = await audio(ctx, true);
    return json(await service.remove(scope, ctx.params.voiceRef, signal));
  });
  addRoute(routes, "DELETE", `${base}/jobs/:jobId/audition`, "client", async ctx => {
    const { service, scope } = await audio(ctx, true);
    return json(await service.discard(scope, ctx.params.jobId));
  });
}
