import { z } from "zod";
import { ApiError } from "../errors.js";
import type { V2Workspace } from "../opencode-v2-workspace.js";
import { V2InteractionProtocolError } from "../opencode-v2-interactions.js";
import { parseIdentifier, parseIncludeDescendants, parsePermissionBody, parseQuestionBody, remapResolutionError } from "./interactions.js";
import type { WorkspaceInfo } from "../types.js";
import type { SessionModelPreferenceStore } from "../session-model-preferences.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";
import { parseSessionCreateTitle } from "./sessions.js";

const id = z.string().min(1).max(256).refine(s => s.trim() === s && !/[\u0000-\u001f\u007f]/.test(s));
const text = z.string().refine(s => !!s.trim() && Buffer.byteLength(s, "utf8") <= 200_000);
const create = z.strictObject({ title: z.string() });
const queue = z.strictObject({ id, prompt: text });
const admission = z.strictObject({ id, text, delivery: z.enum(["queue", "steer"]), resume: z.boolean().optional() });
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiError(400, "invalid_payload", "Unsupported workspace command payload");
  return result.data;
}

/** A separate dispatch table: an unsupported command for a selected workspace
 * cannot hit legacy session, remote pending-operation or run lifecycle handlers. */
export function workspaceInboxRoutes(binding: V2Workspace, options: {
  authorize(ctx: RequestContext, access: "read" | "coordinator" | "write"): Promise<WorkspaceInfo>;
  readJsonBody(request: Request): Promise<Record<string, unknown>>;
  jsonResponse(data: unknown, status?: number): Response;
  readModelPreference: SessionModelPreferenceStore["get"];
}) {
  const routes: Route[] = [], base = "/workspace/:id/sessions", session = `${base}/:sessionId`;
  const { readJsonBody, jsonResponse } = options;
  function route(method: string, path: string, handler: Route["handler"], { query = [], coordinator = false }: {
    query?: string[]; coordinator?: boolean;
  } = {}) {
    addRoute(routes, method, path, "client", async ctx => {
      const workspace = await options.authorize(ctx, coordinator ? "coordinator" : method === "GET" ? "read" : "write");
      await binding.authorize(ctx.params.id, workspace);
      if ([...ctx.url.searchParams.keys()].some(k => !query.includes(k) || ctx.url.searchParams.getAll(k).length !== 1))
        throw new ApiError(400, "invalid_query", "Unsupported workspace command query");
      return handler(ctx);
    });
  }
  function limit(url: URL, max = 1000) {
    const raw = url.searchParams.get("limit") ?? "100";
    if (!/^[1-9]\d{0,4}$/.test(raw) || Number(raw) > max) throw new ApiError(400, "invalid_query", `limit must be 1 to ${max}`);
    return Number(raw);
  }
  // Host selection metadata, independent of engine liveness or session ownership.
  route("GET", "/workspace/:id/session-read-capabilities", async () => jsonResponse({ mode: "product-snapshot" }));

  route("GET", base, async ({ url, request }) =>
    jsonResponse({ items: await binding.listRoots(limit(url, 10_000), request.signal) }), { query: ["limit"] });
  // Exact compatibility read for remote session.list; this is not an engine proxy.
  route("GET", "/workspace/:id/opencode/session/status", async ({ request }) =>
    jsonResponse(await binding.rootStatuses(request.signal)));

  // Candidate admissions do not have the host pending-operation ID, queue
  // sequence or acceptance/cancellation lifecycle. /runs/start is deliberately
  // absent: even exclusive candidate turn evidence is not a host run ID,
  // generation, abort contract or durable terminal journal.
  function remoteReadUnsupported() {
    return jsonResponse({
      code: "candidate_remote_read_unsupported",
      message: "Remote session coordinator reads are unavailable for this workspace candidate",
    }, 501);
  }
  route("GET", `${session}/pending`, async ({ params }) => {
    binding.requireOwnedRoot(params.sessionId);
    return remoteReadUnsupported();
  }, { coordinator: true });
  route("GET", "/workspace/:id/session-runs", async () => remoteReadUnsupported(), { coordinator: true });

  route("GET", session, async ({ params, request }) => jsonResponse({ item: await binding.detail(params.sessionId, request.signal) }));
  route("GET", `${session}/messages`, async ({ params, url, request }) =>
    jsonResponse(await binding.messages(params.sessionId, limit(url), url.searchParams.get("before"), request.signal)), { query: ["limit", "before"] });
  route("GET", `${session}/snapshot`, async ({ params, url, request }) => {
    const variants = url.searchParams.get("includeModelVariants");
    if (variants !== null && variants !== "true" && variants !== "false") throw new ApiError(400, "invalid_query", "Invalid includeModelVariants");
    const item = await binding.snapshot(params.sessionId, limit(url), request.signal);
    return jsonResponse({ item: { ...item, modelPreference: options.readModelPreference(params.id, params.sessionId) } });
  }, { query: ["limit", "includeModelVariants"] });
  route("POST", "/workspace/:id/blueprint/sessions/materialize", async () => {
    throw new ApiError(409, "candidate_blueprint_unsupported", "Blueprint sessions cannot yet be imported by this workspace engine");
  });
  route("POST", base, async ({ request }) => {
    const { title } = parse(create, await readJsonBody(request));
    return jsonResponse(await binding.create(parseSessionCreateTitle(title), request.signal), 201);
  });
  route("POST", `${session}/queue`, async ({ params, request }) => {
    const { id, prompt } = parse(queue, await readJsonBody(request));
    await binding.admit(params.sessionId, id, { text: prompt, delivery: "queue" }, request.signal);
    return jsonResponse({ disposition: "enqueued", admissionId: id }, 202);
  });
  route("POST", `${session}/inbox`, async ({ params, request }) => {
    const { id, ...prompt } = parse(admission, await readJsonBody(request));
    const receipt = await binding.admit(params.sessionId, id, prompt, request.signal);
    return jsonResponse({ admissionId: id, messageId: receipt.id, delivery: receipt.delivery }, 202);
  });
  route("GET", `${session}/inbox`, async ({ params, request }) => jsonResponse(await binding.inbox(params.sessionId, request.signal)));
  route("DELETE", `${session}/inbox/:admissionId`, async ({ params, request }) => {
    if (await request.text()) throw new ApiError(400, "invalid_payload", "Unexpected cancellation body");
    await binding.cancelPending(params.sessionId, parse(id, params.admissionId), request.signal);
    return jsonResponse({ admissionId: params.admissionId, disposition: "pending_removal_requested" });
  });
  route("POST", `${session}/interrupt`, async ({ params, request }) => {
    if (await request.text()) throw new ApiError(400, "invalid_payload", "Unexpected interruption body");
    return jsonResponse(await binding.interrupt(params.sessionId, request.signal));
  });
  const interactions = `${session}/interactions`;
  async function interact<T>(run: (adapter: Awaited<ReturnType<typeof binding.interactions>>) => Promise<T>) {
    try { return await run(await binding.interactions()); } catch (err) {
      if (err instanceof V2InteractionProtocolError) {
        if (err.code === "invalid_scope") throw new ApiError(404, "interaction_not_found", "The interaction was not found");
        if (err.code === "already_attempted") throw new ApiError(409, "already_resolved", "The interaction is already reserved or resolved");
        throw new ApiError(502, "opencode_request_failed", "OpenCode interaction request failed");
      }
      remapResolutionError(err);
    }
  }
  route("GET", `${interactions}/snapshot`, async ({ params, url }) => {
    const sessionId = parseIdentifier(params.sessionId, "sessionId");
    const descendants = parseIncludeDescendants(url.searchParams.get("includeDescendants"));
    return jsonResponse({ item: await interact(a => a.snapshot(sessionId, descendants)) });
  }, { query: ["includeDescendants"] });
  route("POST", `${interactions}/:interactionId/permission/reply`, async ({ params, request }) => {
    const body = parsePermissionBody(await readJsonBody(request));
    return jsonResponse(await interact(a => a.replyPermission(parseIdentifier(params.sessionId, "sessionId"), parseIdentifier(params.interactionId, "interactionId"), body)));
  });
  route("POST", `${interactions}/:interactionId/question/reply`, async ({ params, request }) => {
    const body = parseQuestionBody(await readJsonBody(request));
    return jsonResponse(await interact(a => a.replyQuestion(parseIdentifier(params.sessionId, "sessionId"), parseIdentifier(params.interactionId, "interactionId"), body)));
  });
  return routes;
}
