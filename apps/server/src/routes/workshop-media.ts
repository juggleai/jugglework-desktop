import { ApiError } from "../errors.js";
import { requireMediaAccess, type MediaService } from "../media-generation/media-service.js";
import { canonicalDirectory } from "../motion-reference/chat.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

export type WorkshopAllowed = (id: string, version: string, capability: string) => Promise<boolean>;

type Options = {
  services: ReadonlyMap<string, { capability: string; service: MediaService }>;
  workshopAllowed?: WorkshopAllowed;
  resolveWorkspaceWithoutBootstrap: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  authorizeWrite: (ctx: RequestContext) => void;
  readJsonBody: (request: Request) => Promise<Record<string, unknown>>;
};

const base = "/workspace/:id/workshops/:plugin/:version/media/:service";
const invalid = () => new ApiError(400, "invalid_media_parameters", "媒体请求参数无效。");
const json = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });

export function registerWorkshopMediaRoutes(routes: Route[], options: Options) {
  async function access(ctx: RequestContext, queryKey?: string) {
    const { id, plugin, version, service } = ctx.params;
    const entry = options.services.get(service);
    if (!entry) throw new ApiError(404, "media_service_not_found", "未找到媒体服务。");
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(plugin) || !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(version)) throw invalid();
    const query = ctx.url.searchParams;
    for (const key of query.keys()) if (key !== queryKey || query.getAll(key).length !== 1) throw invalid();

    const workspace = await options.resolveWorkspaceWithoutBootstrap(ctx.config, id);
    if (workspace.workspaceType !== "local" || !await canonicalDirectory(workspace.path)) {
      throw new ApiError(403, "media_workspace_invalid", "仅支持已授权的本地工作区。");
    }
    // Only the server registry chooses the capability. Capture the same identity for revalidation.
    const { capability } = entry;
    const authorize = async () => await options.workshopAllowed?.(plugin, version, capability) === true;
    await requireMediaAccess(authorize);
    return { workspace, service: entry.service, authorize };
  }

  addRoute(routes, "GET", `${base}/models`, "client", async ctx => {
    const { workspace, service } = await access(ctx, "mode");
    return json(await service.models(workspace, ctx.url.searchParams.get("mode")));
  });
  addRoute(routes, "GET", `${base}/jobs`, "client", async ctx => {
    const { workspace, service } = await access(ctx, "sessionId");
    return json(await service.jobs(workspace, ctx.url.searchParams.get("sessionId")));
  });
  addRoute(routes, "POST", `${base}/generate`, "client", async ctx => {
    options.authorizeWrite(ctx);
    const { workspace, service, authorize } = await access(ctx);
    const body = await options.readJsonBody(ctx.request);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !service.generateFields.includes(key))) throw invalid();
    return json(await service.generate(workspace, body, authorize));
  });
  addRoute(routes, "GET", `${base}/assets`, "client", async ctx => {
    const { workspace, service } = await access(ctx);
    return json(await service.assets(workspace, ctx.request.signal));
  });
  addRoute(routes, "GET", `${base}/preview`, "client", async ctx => {
    const { workspace, service } = await access(ctx, "path");
    const { bytes, contentType } = await service.preview(workspace, ctx.url.searchParams.get("path") ?? "");
    return new Response(bytes, { headers: {
      "Content-Type": contentType, "Content-Length": String(bytes.byteLength),
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    } });
  });
}
