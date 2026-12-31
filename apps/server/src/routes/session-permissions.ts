/**
 * Session permission mode routes.
 *
 * - GET    /workspace/:id/sessions/:rootSessionId/permission-mode
 * - PUT    /workspace/:id/sessions/:rootSessionId/permission-mode
 * - POST   /workspace/:id/sessions/:rootSessionId/permission-mode/grants/clear
 * - POST   /workspace/:id/sessions/:sessionId/interactions/:interactionId/permission/grant-reply
 * - POST   /workspace/:id/sessions/:sessionId/interactions/:interactionId/permission/remote-grant-reply
 * - GET    /workspace/:id/session-permission-mode-events?since=
 *
 * Authority is derived exclusively from authenticated transport context
 * (bearer scope or validated host token). Body-supplied origin fields are
 * never trusted for authorization (task 1.4).
 */

import {
  SESSION_PERMISSION_PROFILE_VERSION,
  remoteDirectoryGrant,
  type SessionPermissionAuthorizingPrincipal,
  type SessionPermissionModeUpdateRequest,
} from "@jugglework/types/session-permission-modes";
import { z } from "zod";

import { ApiError } from "../errors.js";
import type { InteractionResolutionCoordinator } from "../interaction-resolution-coordinator.js";
import {
  captureActivationBoundary,
  createInteractionPermissionCeiling,
  normalizePendingPermissionRequest,
  resolveLocalHostAuthorizingPrincipal,
  resolveServerFullAccessPolicy,
  type RootSerialization,
} from "../session-permission-broker.js";
import type { SessionPermissionModeStore } from "../session-permission-mode-store.js";
import type { ServerConfig, TokenScope, WorkspaceInfo } from "../types.js";
import {
  dispatchPermissionReply,
  identifierSchema,
  parseIdentifier,
  requireUnresolved,
  readInteractionSnapshot,
  readPendingPermissions,
  resolveSessionAncestry,
  type InteractionWorkspaceOpencodeClient,
} from "./interactions.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

type JsonResponse = (data: unknown, status?: number) => Response;
type ReadJsonBody = (request: Request) => Promise<Record<string, unknown>>;
type WorkspaceOpencodeClientFactory = (config: ServerConfig, workspace: WorkspaceInfo) => InteractionWorkspaceOpencodeClient;

interface RegisterSessionPermissionRoutesOptions {
  routes: Route[];
  config: ServerConfig;
  store: SessionPermissionModeStore;
  rootLocks: RootSerialization;
  jsonResponse: JsonResponse;
  readJsonBody: ReadJsonBody;
  ensureWritable: (config: ServerConfig) => void;
  requireClientScope: (ctx: RequestContext, required: TokenScope) => void;
  resolveWorkspace: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  createWorkspaceOpencodeClient: WorkspaceOpencodeClientFactory;
  interactionResolutions: InteractionResolutionCoordinator;
}

const modeUpdateSchema = z.object({
  requestedMode: z.enum(["request-approval", "full-access"]),
  expectedRevision: z.number().int().min(0),
  acknowledgement: z.object({
    profileVersion: z.number().int().min(1),
    acknowledgedAt: z.number().int().min(0),
  }).nullable(),
}).strict();

/**
 * Owner-or-host authority: an owner-scoped bearer token, or the validated
 * host token header (host-equivalent local authority). Both are
 * server-verified; nothing caller-asserted participates.
 */
async function requireOwnerOrHost(
  ctx: RequestContext,
  config: ServerConfig,
): Promise<SessionPermissionAuthorizingPrincipal | null> {
  const hostHeader = ctx.request.headers.get("x-jugglework-host-token");
  if (hostHeader && hostHeader === config.hostToken) {
    return resolveLocalHostAuthorizingPrincipal(config);
  }
  if (ctx.actor?.scope === "owner" && ctx.actor.tokenHash) {
    if (ctx.actor.type === "host") return resolveLocalHostAuthorizingPrincipal(config);
    return { id: ctx.actor.tokenHash, scope: "owner" };
  }
  return null;
}

async function principalFromActor(
  ctx: RequestContext,
  config: ServerConfig,
): Promise<SessionPermissionAuthorizingPrincipal | null> {
  const tokenHash = ctx.actor?.tokenHash;
  const scope = ctx.actor?.scope;
  if (!tokenHash || (scope !== "owner" && scope !== "collaborator")) return null;
  if (ctx.actor?.type === "host") return resolveLocalHostAuthorizingPrincipal(config);
  return { id: tokenHash, scope };
}

export function registerSessionPermissionRoutes(options: RegisterSessionPermissionRoutesOptions): void {
  const {
    routes,
    config,
    store,
    rootLocks,
    jsonResponse,
    readJsonBody,
    ensureWritable,
    requireClientScope,
    resolveWorkspace,
    createWorkspaceOpencodeClient,
    interactionResolutions,
  } = options;

  addRoute(routes, "GET", "/workspace/:id/sessions/:sessionId/permission-mode", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = ctx.params.sessionId;
    const state = store.readModeState(workspace.id, sessionId);
    const grants = store.listGrants(workspace.id, sessionId);
    return jsonResponse({
      state,
      grants,
      supported: true,
      profileVersion: SESSION_PERMISSION_PROFILE_VERSION,
    });
  });

  addRoute(routes, "GET", "/workspace/:id/session-permission-mode-events", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const raw = ctx.url.searchParams.get("since");
    const since = raw === null || raw === "" ? 0 : Number(raw);
    if (!Number.isSafeInteger(since) || since < 0) {
      throw new ApiError(400, "invalid_payload", "since must be a non-negative integer");
    }
    store.pruneModeEvents(workspace.id);
    return jsonResponse(store.listModeEvents(workspace.id, since));
  });

  const updatePermissionMode = async (ctx: RequestContext, fromRemoteHost: boolean) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const rootSessionId = ctx.params.sessionId;

    const parsed = modeUpdateSchema.safeParse(await readJsonBody(ctx.request));
    if (!parsed.success) throw new ApiError(400, "invalid_payload", "Permission mode payload is invalid");
    const body: SessionPermissionModeUpdateRequest = parsed.data;
    if (fromRemoteHost && body.requestedMode !== "full-access") {
      throw new ApiError(400, "invalid_payload", "This endpoint only activates Full access");
    }

    const client = createWorkspaceOpencodeClient(config, workspace);
    // The pane session must be an authoritative root for mode configuration.
    const ancestrySnapshot = await readInteractionSnapshot(client, rootSessionId, false);
    if (ancestrySnapshot.rootSessionId !== rootSessionId) {
      throw new ApiError(400, "session_not_root", "Permission mode requires a root session");
    }

    const now = Date.now();
    if (body.requestedMode === "full-access") {
      const principal = await requireOwnerOrHost(ctx, config);
      if (!principal) {
        throw new ApiError(403, "forbidden", "Enabling Full access requires owner or host authority");
      }
      if (!resolveServerFullAccessPolicy(config)) {
        throw new ApiError(403, "organization_policy", "Session Full access is disabled by policy");
      }
      const acknowledgement = body.acknowledgement;
      if (
        !acknowledgement ||
        acknowledgement.profileVersion !== SESSION_PERMISSION_PROFILE_VERSION ||
        !Number.isSafeInteger(acknowledgement.acknowledgedAt) ||
        acknowledgement.acknowledgedAt > now + 5 * 60_000
      ) {
        throw new ApiError(400, "acknowledgement_required", "Full access requires a current-profile acknowledgement");
      }

      const result = await rootLocks.with(`${workspace.id}\0${rootSessionId}`, async () => {
        // Arming: the complete pending snapshot read is the linearization
        // point. Upstream failure fails the activation closed (task 4.3).
        let activationExclusionRequestIds: string[];
        try {
          activationExclusionRequestIds = await captureActivationBoundary(client, rootSessionId);
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw new ApiError(502, "activation_snapshot_unavailable", "Activation snapshot could not be read");
        }
        // Durable audit intent before the mode change takes effect (task 5.4).
        const decision = store.appendDecisionIntent({
          workspaceId: workspace.id,
          rootSessionId,
          targetSessionId: null,
          kind: "mode-change",
          resourceSummary: ["full-access"],
          actor: { origin: fromRemoteHost ? "system" : "renderer", id: principal.id },
          authorityRevision: body.expectedRevision,
          requestId: null,
          now,
        });
        const update = store.updateMode({
          workspaceId: workspace.id,
          rootSessionId,
          requestedMode: "full-access",
          expectedRevision: body.expectedRevision,
          acknowledgementProfileVersion: acknowledgement.profileVersion,
          authorizingPrincipal: principal,
          activationExclusionRequestIds,
          now,
        });
        if (!update.ok) {
          store.resolveDecision(decision.id, "failed", now);
          throw new ApiError(409, "permission_mode_changed", "Permission mode was modified concurrently");
        }
        store.resolveDecision(decision.id, "succeeded", now);
        return update;
      });
      return jsonResponse({ state: result.state, clearedGrantIds: result.clearedGrantIds });
    }

    // Downgrade to request approval: collaborator+ may narrow authority.
    const principal = await principalFromActor(ctx, config);
    const decision = store.appendDecisionIntent({
      workspaceId: workspace.id,
      rootSessionId,
      targetSessionId: null,
      kind: "mode-change",
      resourceSummary: ["request-approval"],
      actor: { origin: "renderer", id: principal?.id ?? null },
      authorityRevision: body.expectedRevision,
      requestId: null,
      now,
    });
    const update = store.updateMode({
      workspaceId: workspace.id,
      rootSessionId,
      requestedMode: "request-approval",
      expectedRevision: body.expectedRevision,
      acknowledgementProfileVersion: null,
      authorizingPrincipal: null,
      activationExclusionRequestIds: [],
      now,
    });
    if (!update.ok) {
      store.resolveDecision(decision.id, "failed", now);
      throw new ApiError(409, "permission_mode_changed", "Permission mode was modified concurrently");
    }
    store.resolveDecision(decision.id, "succeeded", now);
    return jsonResponse({ state: update.state, clearedGrantIds: update.clearedGrantIds });
  };
  addRoute(routes, "PUT", "/workspace/:id/sessions/:sessionId/permission-mode", "client", (ctx) => updatePermissionMode(ctx, false));
  addRoute(routes, "PUT", "/workspace/:id/sessions/:sessionId/permission-mode/remote-activation", "host-token", (ctx) => updatePermissionMode(ctx, true));

  addRoute(routes, "POST", "/workspace/:id/sessions/:sessionId/permission-mode/grants/clear", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const rootSessionId = ctx.params.sessionId;
    const now = Date.now();
    const principal = await principalFromActor(ctx, config);
    const clearedGrantIds = await rootLocks.with(`${workspace.id}\0${rootSessionId}`, () =>
      Promise.resolve(store.clearGrants(workspace.id, rootSessionId, now)),
    );
    for (const grantId of clearedGrantIds) {
      const decision = store.appendDecisionIntent({
        workspaceId: workspace.id,
        rootSessionId,
        targetSessionId: null,
        kind: "grant-remove",
        resourceSummary: ["cleared-by-user"],
        actor: { origin: "renderer", id: principal?.id ?? null },
        authorityRevision: null,
        requestId: grantId,
        now,
      });
      store.resolveDecision(decision.id, "succeeded", now);
    }
    return jsonResponse({
      state: store.readModeState(workspace.id, rootSessionId),
      clearedGrantIds,
    });
  });

  const remoteGrantSchema = z.object({
    origin: z.literal("remote-control"),
    response: z.literal("allow_always"),
    commandCorrelationId: identifierSchema,
    rootSessionId: identifierSchema,
    parentSessionId: identifierSchema.nullable(),
  }).strict();
  const checkCeiling = createInteractionPermissionCeiling(config);
  const grantReply = async (ctx: RequestContext, remote: boolean) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const principal = await principalFromActor(ctx, config);
    if (!principal) throw new ApiError(403, "forbidden", "Grant creation requires collaborator authority");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const targetSessionId = parseIdentifier(ctx.params.sessionId, "sessionId");
    const interactionId = parseIdentifier(ctx.params.interactionId, "interactionId");
    const body = await readJsonBody(ctx.request);
    const binding = remote ? remoteGrantSchema.safeParse(body).data : null;
    if (remote ? !binding : Object.keys(body).length > 0) {
      throw new ApiError(400, "invalid_payload", "Invalid session grant reply");
    }
    const client = createWorkspaceOpencodeClient(config, workspace);
    const ancestry = await resolveSessionAncestry(client);
    const rootSessionId = ancestry.rootOf(targetSessionId);
    if (!rootSessionId || (binding && (binding.rootSessionId !== rootSessionId ||
        binding.parentSessionId !== ancestry.parentOf(targetSessionId)))) {
      throw new ApiError(404, "interaction_not_found", "The interaction was not found");
    }

    const scope = {
      workspaceId: workspace.id,
      sessionId: targetSessionId,
      interactionId,
      kind: "permission" as const,
    };

    const result = await rootLocks.with(`${workspace.id}\0${rootSessionId}`, async () => {
      requireUnresolved(interactionResolutions, scope);
      // Use the same complete, locked snapshot for ownership, source and exclusions.
      let snapshot;
      try {
        snapshot = await readInteractionSnapshot(client, rootSessionId, true);
      } catch {
        throw new ApiError(502, "activation_snapshot_unavailable", "Grant activation snapshot could not be read");
      }
      const source = snapshot.permissions.find(item => item.id === interactionId && item.sessionID === targetSessionId);
      if (!source || (binding && source.parentSessionId !== binding.parentSessionId)) {
        throw new ApiError(404, "interaction_not_found", "The interaction was not found");
      }
      const pending = (await readPendingPermissions(client, targetSessionId)).find(item => item.id === interactionId);
      if (!pending || pending.protocol !== source.protocol || (binding &&
          JSON.stringify(remoteDirectoryGrant(source)) !== JSON.stringify(remoteDirectoryGrant(pending)))) {
        throw new ApiError(404, "interaction_not_found", "The interaction was not found");
      }
      const request = normalizePendingPermissionRequest(pending);
      if (!request?.wellFormed) throw new ApiError(400, "malformed_request", "The permission request cannot be normalized");
      if (!request.reusableScopeResources.length || (binding && !remoteDirectoryGrant(pending))) {
        throw new ApiError(400, "no_reusable_scope", "The request offers no reusable session scope");
      }
      const verdict = await checkCeiling(workspace.id, pending);
      if (!verdict.allowed) {
        throw new ApiError(403, "permission_policy_blocked", `Blocked by server permission policy (${verdict.reason})`);
      }
      const exclusionRequestIds = snapshot.permissions.flatMap(item => {
        const candidate = normalizePendingPermissionRequest(item);
        return item !== source && candidate?.protocol === request.protocol && candidate.permissionAction === request.permissionAction
          ? [candidate.requestId] : [];
      });
      requireUnresolved(interactionResolutions, scope);
      const now = Date.now();

      // Durable intent + inactive pending grant BEFORE dispatch (tasks 3.4/3.5).
      const decision = store.appendDecisionIntent({
        workspaceId: workspace.id,
        rootSessionId,
        targetSessionId,
        kind: "grant-create",
        resourceSummary: request.reusableScopeResources,
        actor: binding ? { origin: "system", id: `remote-control:${principal.id}` } : { origin: "renderer", id: principal.id },
        authorityRevision: null,
        requestId: request.requestId,
        now,
      });
      const grant = store.insertPendingGrant({
        workspaceId: workspace.id,
        rootSessionId,
        protocol: request.protocol,
        permissionAction: request.permissionAction,
        resources: request.reusableScopeResources,
        authorizingPrincipal: principal,
        sourceRequestId: request.requestId,
        sourceTargetSessionId: targetSessionId,
        exclusionRequestIds,
        now,
      });
      store.transitionGrant(grant.id, "dispatching", now);

      interactionResolutions.observePending(scope);
      const reservation = interactionResolutions.reserve({
        ...scope,
        origin: binding ? "remote-control" : "local-renderer",
        commandCorrelationId: binding?.commandCorrelationId ?? null,
      });
      try {
        await dispatchPermissionReply(client, pending, "allow_once");
        interactionResolutions.accept(reservation);
        const activated = store.transitionGrant(grant.id, "active", now);
        store.resolveDecision(decision.id, "succeeded", now);
        return activated;
      } catch (error) {
        interactionResolutions.rollback(reservation);
        store.transitionGrant(grant.id, "failed", now);
        store.resolveDecision(decision.id, "failed", now);
        throw error;
      }
    });

    if (binding) return jsonResponse({ interactionId, status: "resolved" });
    return jsonResponse({ grant: result, state: store.readModeState(workspace.id, rootSessionId) });
  };
  const permissionPath = "/workspace/:id/sessions/:sessionId/interactions/:interactionId/permission";
  addRoute(routes, "POST", `${permissionPath}/grant-reply`, "client", ctx => grantReply(ctx, false));
  addRoute(routes, "POST", `${permissionPath}/remote-grant-reply`, "client", ctx => grantReply(ctx, true));
}
