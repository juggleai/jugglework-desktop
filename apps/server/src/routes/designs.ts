import { applyDesign, applyInput, type DesignHistory } from "../design-apply.js";
import { planInput, reviseInput, type DesignPlanner, type DesignReviser } from "../design-plan.js";
import { designId, designInput, getDesign, listDesigns, maxDesignBytes, saveDesign, sessionId } from "../designs.js";
import { ApiError } from "../errors.js";
import type { ServerConfig, TokenScope, WorkspaceInfo } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

async function readBody(request: Request, limit: number): Promise<unknown> {
  const tooLarge = () => new ApiError(413, "design_too_large", `Design body exceeds ${limit / 1024 / 1024} MiB`);
  if (Number(request.headers.get("content-length")) > limit) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > limit) throw tooLarge();
      chunks.push(chunk);
    }
  }
  try {
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
}

async function readDesign(request: Request) {
  const input = designInput.safeParse(await readBody(request, maxDesignBytes));
  if (!input.success) throw new ApiError(400, "invalid_design", "Invalid design payload");
  return input.data;
}

export function registerDesignRoutes(options: {
  routes: Route[];
  config: ServerConfig;
  jsonResponse(data: unknown): Response;
  ensureWritable(config: ServerConfig): void;
  requireClientScope(ctx: RequestContext, scope: TokenScope): void;
  resolveWorkspaceWithoutBootstrap(config: ServerConfig, id: string): Promise<WorkspaceInfo>;
  verifySession(workspace: WorkspaceInfo, session: string, signal: AbortSignal): Promise<void>;
  history(workspace: WorkspaceInfo, session: string, signal: AbortSignal): Promise<DesignHistory>;
  plan: DesignPlanner;
  revise: DesignReviser;
}) {
  const { routes, config, jsonResponse } = options;
  const base = "/workspace/:id/designs";
  async function workspace(ctx: RequestContext, write = false) {
    options.requireClientScope(ctx, write ? "collaborator" : "viewer");
    if (write) options.ensureWritable(config);
    const target = await options.resolveWorkspaceWithoutBootstrap(config, ctx.params.id);
    if (target.workspaceType === "remote") throw new ApiError(400, "local_workspace_required", "Designs require a local workspace");
    if (ctx.params.designId !== undefined && !designId.safeParse(ctx.params.designId).success)
      throw new ApiError(400, "invalid_design_id", "Expected UUID v4");
    return target;
  }
  async function read(ctx: RequestContext) {
    const target = await workspace(ctx);
    const session = sessionId.safeParse(ctx.url.searchParams.get("sessionId"));
    if (!session.success) throw new ApiError(400, "invalid_session_id", "Invalid sessionId");
    await options.verifySession(target, session.data, ctx.request.signal);
    return jsonResponse(ctx.params.designId
      ? await getDesign(target, session.data, ctx.params.designId)
      : await listDesigns(target, session.data));
  }
  addRoute(routes, "GET", base, "client", read);
  addRoute(routes, "GET", `${base}/:designId`, "client", read);
  addRoute(routes, "POST", `${base}/apply`, "client", async ctx => {
    const target = await workspace(ctx, true);
    const input = applyInput.safeParse(await readBody(ctx.request, 320 * 1024));
    if (!input.success) throw new ApiError(400, "invalid_design_apply", "Invalid design changes");
    const { signal } = ctx.request;
    await options.verifySession(target, input.data.sessionId, signal);
    const history = await options.history(target, input.data.sessionId, signal);
    return jsonResponse(await applyDesign(target, input.data, history, signal));
  });
  addRoute(routes, "POST", `${base}/plan`, "client", async ctx => {
    const target = await workspace(ctx, true);
    const input = planInput.safeParse(await readBody(ctx.request, 3 * 1024 * 1024));
    if (!input.success) throw new ApiError(400, "invalid_design_plan", "Invalid design plan request");
    await options.verifySession(target, input.data.sessionId, ctx.request.signal);
    return jsonResponse({ plan: await options.plan(target, input.data, ctx.request.signal) });
  });
  addRoute(routes, "POST", `${base}/revise`, "client", async ctx => {
    const target = await workspace(ctx, true);
    const input = reviseInput.safeParse(await readBody(ctx.request, 3 * 1024 * 1024));
    if (!input.success) throw new ApiError(400, "invalid_design_revise", "Invalid design revision request");
    await options.verifySession(target, input.data.sessionId, ctx.request.signal);
    return jsonResponse({ changes: await options.revise(target, input.data, ctx.request.signal) });
  });
  addRoute(routes, "POST", `${base}/:designId`, "client", async ctx => {
    const target = await workspace(ctx, true);
    const input = await readDesign(ctx.request);
    await options.verifySession(target, input.sessionId, ctx.request.signal);
    return jsonResponse(await saveDesign(target, ctx.params.designId, input));
  });
}
