import path from "node:path";

import { z } from "zod";
import {
  desktopRemoteOperationRequestSchema,
  desktopRemoteOperationResultSchema,
  SESSION_PERMISSION_PROFILE_VERSION,
} from "../dist/runtime/desktop-remote-control.js";
import { desktopConfigSchema, readSessionFullAccessPolicy } from "../dist/runtime/desktop-policies.js";

import {
  REMOTE_CONTROL_DESCENDANT_PAYLOAD_VERSION,
  REMOTE_CONTROL_OPERATION_PAYLOAD_VERSION,
  REMOTE_CONTROL_REQUIRED_GATES,
  RemoteControlOperationExecutionError,
} from "./remote-control-operations.mjs";
import { ManagedRuntimeClientError } from "./managed-runtime-client.mjs";
import { serverRun } from "./session-mutation-coordinator.mjs";

const identifierSchema = z.string().trim().min(1).max(256).refine((value) => !/[\u0000-\u001f\u007f]/.test(value));

/** @param {unknown} value */
function isSessionCreateTitle(value) {
  if (typeof value !== "string" || value.trim() !== value || /\p{Cc}/u.test(value)) return false;
  let scalarCount = 0;
  for (const scalar of value) {
    const codePoint = scalar.codePointAt(0);
    if (codePoint === undefined || (codePoint >= 0xd800 && codePoint <= 0xdfff) || ++scalarCount > 120) return false;
  }
  return scalarCount >= 1;
}

const sessionCreateTitleSchema = z.string().refine(isSessionCreateTitle);

const ISO_EPOCH = new Date(0).toISOString();

/** @typedef {{ id: string, name?: unknown, displayName?: unknown, path: string, workspaceType?: unknown }} LocalWorkspace */
/** @typedef {{ getJson(pathname: string, options?: { signal?: AbortSignal }): Promise<unknown>, postJson(pathname: string, body: unknown, options?: { signal?: AbortSignal }): Promise<unknown>, putJson(pathname: string, body: unknown, options?: { signal?: AbortSignal }): Promise<unknown> }} ManagedRuntimeClient */
/** @typedef {{ recordServerRun(input: unknown): boolean, activeRuns(): unknown[] }} Coordinator */

/** @param {unknown} value */
function parseArguments(value, keys) {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length) {
    throw new TypeError("Remote mutation arguments are invalid.");
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key) || !identifierSchema.safeParse(value[key]).success) {
      if (key === "prompt") {
        if (typeof value[key] !== "string" || value[key].trim().length < 1 || value[key].length > 200_000) {
          throw new TypeError("Remote mutation arguments are invalid.");
        }
        continue;
      }
      throw new TypeError("Remote mutation arguments are invalid.");
    }
  }
  return Object.freeze(Object.fromEntries(keys.map((key) => [key, value[key]])));
}

/** @param {unknown} value */
function canonicalPath(value) {
  const input = typeof value === "string" ? value.trim() : "";
  return input ? path.resolve(input).replace(/\\/g, "/").replace(/\/+$/, "") || "/" : "";
}

/** @param {unknown} value @param {number} max */
function boundedText(value, max) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function timestamp() {
  return new Date().toISOString();
}

/** A mutation response is authoritative, but an old generation must not apply it locally. */
function assertMutationGeneration(signal) {
  if (signal?.aborted) throw new RemoteControlOperationExecutionError("internal_error");
}

/**
 * Project the server-owned permission-mode state into the remote contract.
 * Principals, timestamps of activation, and grant records stay on Desktop.
 * @param {unknown} state
 */
export function remotePermissionModeFromState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return null;
  const value = /** @type {Record<string, unknown>} */ (state);
  return {
    revision: value.authorityRevision,
    requestedMode: value.requestedMode,
    effectiveMode: value.effectiveMode,
    profileVersion: value.profileVersion,
    updatedAt: value.updatedAt,
  };
}

/** @param {unknown} error */
function mapPermissionModeClientError(error) {
  if (error instanceof RemoteControlOperationExecutionError) throw error;
  if (error instanceof ManagedRuntimeClientError && error.code === "http_error") {
    if (error.serverCode === "permission_mode_changed") throw new RemoteControlOperationExecutionError("revision_conflict");
    if (error.status === 403) throw new RemoteControlOperationExecutionError("forbidden");
    if (error.status === 404) throw new RemoteControlOperationExecutionError("session_not_found");
    if (error.status === 400) throw new RemoteControlOperationExecutionError("invalid_request");
  }
  throw new RemoteControlOperationExecutionError("internal_error");
}

/** @param {unknown} error @param {string} notFoundCode */
function mapClientError(error, notFoundCode) {
  if (error instanceof RemoteControlOperationExecutionError) throw error;
  if (error instanceof ManagedRuntimeClientError && ["session_busy", "run_mismatch", "revision_conflict", "pending_operation_not_found", "pending_operation_not_cancellable"].includes(error.serverCode)) {
    if (error.serverCode === "pending_operation_not_found") throw new RemoteControlOperationExecutionError("pending_operation_not_found");
    if (error.serverCode === "pending_operation_not_cancellable") throw new RemoteControlOperationExecutionError("pending_operation_not_cancellable");
    throw new RemoteControlOperationExecutionError(error.serverCode, { currentRunId: error.currentRunId });
  }
  if (error instanceof ManagedRuntimeClientError && error.code === "http_error" && error.status === 404) {
    throw new RemoteControlOperationExecutionError(notFoundCode);
  }
  throw new RemoteControlOperationExecutionError("internal_error");
}

const INTERACTION_ERROR_CODES = new Set(["already_resolved", "interaction_expired", "interaction_not_found"]);

/** @param {unknown} error */
function mapInteractionClientError(error) {
  if (error instanceof RemoteControlOperationExecutionError) throw error;
  if (error instanceof ManagedRuntimeClientError && error.code === "http_error") {
    if (INTERACTION_ERROR_CODES.has(error.serverCode)) {
      throw new RemoteControlOperationExecutionError(error.serverCode);
    }
    if (error.status === 403) throw new RemoteControlOperationExecutionError("forbidden");
    if (error.status === 400) throw new RemoteControlOperationExecutionError("invalid_request");
  }
  throw new RemoteControlOperationExecutionError("internal_error");
}

/** @param {unknown} response @param {string} interactionId @param {"interaction.permission.reply" | "interaction.question.reply"} operation */
function resolvedInteractionResult(response, interactionId, operation) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
  const result = /** @type {Record<string, unknown>} */ (response);
  if (Object.keys(result).length !== 2 || result.interactionId !== interactionId || result.status !== "resolved") {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
  return desktopRemoteOperationResultSchema.parse({ operation, payloadVersion: 1, result }).result;
}

/**
 * @param {{ readWorkspaceState(): Promise<unknown> }} workspaceStore
 * @returns {Promise<LocalWorkspace[]>}
 */
async function localWorkspaces(workspaceStore) {
  const state = await workspaceStore.readWorkspaceState();
  const entries = state && typeof state === "object" && "workspaces" in state && Array.isArray(state.workspaces) ? state.workspaces : [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || entry.workspaceType === "remote") return [];
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const workspacePath = canonicalPath(entry.path);
    return identifierSchema.safeParse(id).success && workspacePath ? [{ ...entry, id, path: workspacePath }] : [];
  });
}

/**
 * @param {{ readWorkspaceState(): Promise<unknown> }} workspaceStore
 * @param {ManagedRuntimeClient} client
 * @param {string} workspaceId
 */
async function authorizedWorkspace(workspaceStore, client, workspaceId, signal) {
  // Try managed server first (authoritative), fall back to local store.
  try {
    const response = await client.getJson("/workspaces", { signal });
    if (response && typeof response === "object" && Array.isArray(/** @type {Record<string, unknown>} */ (response).items)) {
      const found = /** @type {Record<string, unknown>[]} */ (/** @type {Record<string, unknown>} */ (response).items).find(
        (/** @type {Record<string, unknown>} */ entry) =>
          entry && typeof entry === "object" && typeof entry.id === "string" && entry.id.trim() === workspaceId,
      );
      if (found) {
        const workspacePath = canonicalPath(found.path || found.directory);
        return {
          id: workspaceId,
          name: typeof found.name === "string" ? found.name : (typeof found.displayName === "string" ? found.displayName : ""),
          path: workspacePath || "/",
          workspaceType: typeof found.workspaceType === "string" ? found.workspaceType : "local",
        };
      }
    }
  } catch {
    // Fall through to local store.
  }
  const workspace = (await localWorkspaces(workspaceStore)).find((entry) => entry.id === workspaceId);
  if (!workspace) throw new RemoteControlOperationExecutionError("workspace_not_found");
  return workspace;
}

/** @param {unknown} response @param {LocalWorkspace} workspace */
function createdSessionResult(response, workspace) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
  const result = /** @type {Record<string, unknown>} */ (response);
  if (Object.keys(result).length !== 2 || !Object.hasOwn(result, "item") || !Object.hasOwn(result, "started") || result.started !== false ||
      !result.item || typeof result.item !== "object" || Array.isArray(result.item) || Object.keys(result.item).length > 32 ||
      Buffer.byteLength(JSON.stringify(response), "utf8") > 64 * 1024) {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
  const item = /** @type {Record<string, unknown>} */ (result.item);
  const sessionId = identifierSchema.safeParse(item.id);
  const directory = canonicalPath(item.directory);
  if (!sessionId.success || !directory || directory !== workspace.path ||
      (Object.hasOwn(item, "workspaceId") && item.workspaceId !== workspace.id)) {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
  const operationResult = { sessionId: sessionId.data };
  return desktopRemoteOperationResultSchema.parse({ operation: "session.create", payloadVersion: 1, result: operationResult }).result;
}

/**
 * @param {ManagedRuntimeClient} client
 * @param {string} workspaceId
 * @param {string} sessionId
 */
async function readSession(client, workspaceId, sessionId, signal) {
  try {
    const response = await client.getJson(`/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}`, { signal });
    if (!response || typeof response !== "object" || !("item" in response)) {
      throw new RemoteControlOperationExecutionError("session_not_found");
    }
    const item = /** @type {Record<string, unknown>} */ (/** @type {Record<string, unknown>} */ (response).item);
    return { directory: typeof item.directory === "string" ? item.directory : "", id: typeof item.id === "string" ? item.id : "" };
  } catch (error) {
    mapClientError(error, "session_not_found");
  }
}

/**
 * Validate a session-pins response from the local server and project it into
 * the remote contract (newest pin first).
 * @param {unknown} response
 * @param {"session.pin.list" | "session.pin.set"} operation
 */
export function remoteSessionPinsResult(response, operation) {
  if (!response || typeof response !== "object" || Array.isArray(response) ||
      !Array.isArray(/** @type {Record<string, unknown>} */ (response).pins)) {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
  const pins = /** @type {unknown[]} */ (/** @type {Record<string, unknown>} */ (response).pins).map((pin) => {
    const record = /** @type {Record<string, unknown>} */ (pin);
    return { sessionId: record?.sessionId, pinnedAt: record?.pinnedAt };
  });
  try {
    return desktopRemoteOperationResultSchema.parse({ operation, payloadVersion: 1, result: { pins } }).result;
  } catch {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
}

const sessionGroupLabelSchema = z.string().trim().min(1).max(120);

/**
 * Validate a session-groups response from the local server and project it into
 * the remote contract.
 * @param {unknown} response
 * @param {"session.group.list" | "session.group.create" | "session.group.rename" | "session.group.assign" | "session.group.delete"} operation
 */
export function remoteSessionGroupsResult(response, operation) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
  const state = /** @type {Record<string, unknown>} */ (response).state;
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
  try {
    return desktopRemoteOperationResultSchema.parse({ operation, payloadVersion: 1, result: { state } }).result;
  } catch {
    throw new RemoteControlOperationExecutionError("internal_error");
  }
}

/**
 * Confirm the session exists and belongs to the authorized workspace before a
 * per-session management write.
 */
async function authorizedSessionTarget(workspaceStore, client, workspaceId, sessionId, signal) {
  const workspace = await authorizedWorkspace(workspaceStore, client, workspaceId, signal);
  const session = await readSession(client, workspace.id, sessionId, signal);
  if (session.id !== sessionId || canonicalPath(session.directory) !== workspace.path) {
    throw new RemoteControlOperationExecutionError("session_not_found");
  }
  return workspace;
}

/**
 * Builds concrete mutation registrations for session.prompt and session.abort.
 *
 * @param {{
 *   workspaceStore: { readWorkspaceState(): Promise<unknown> },
 *   managedRuntimeClient: ManagedRuntimeClient,
 *   coordinator: Coordinator,
 *   interactions?: { resolveOwnership(input: { workspaceId: string, targetSessionId: string }): Promise<unknown> } | null,
 *   permissionModeHostClient?: { putHostPermissionMode(pathname: string, body: unknown, options?: { signal?: AbortSignal }): Promise<unknown> } | null,
 *   getDesktopConfig?: (() => unknown | Promise<unknown>) | null,
 *   now?: () => number,
 * }} options
 */
export function createRemoteControlMutationRegistrations({ workspaceStore, managedRuntimeClient, coordinator, interactions = null, permissionModeHostClient = null, getDesktopConfig = null, now = Date.now }) {
  if (!workspaceStore || typeof workspaceStore.readWorkspaceState !== "function" || !managedRuntimeClient || typeof managedRuntimeClient.getJson !== "function" || typeof managedRuntimeClient.postJson !== "function" || typeof managedRuntimeClient.putJson !== "function" || !coordinator || typeof coordinator.recordServerRun !== "function") {
    throw new TypeError("Remote mutation adapter dependencies are invalid.");
  }

  const registration = (operation, validateArguments, execute, payloadVersions = [REMOTE_CONTROL_OPERATION_PAYLOAD_VERSION]) => ({
    operation,
    payloadVersions,
    requiredGates: [...REMOTE_CONTROL_REQUIRED_GATES[operation]],
    validateArguments,
    execute,
  });
  /** Archive and delete need PATCH/DELETE; a client without them fails closed. */
  const writeMethod = (name) => {
    const method = managedRuntimeClient[name];
    if (typeof method !== "function") throw new RemoteControlOperationExecutionError("internal_error");
    return method.bind(managedRuntimeClient);
  };

  return [
    registration("session.create", (value) => {
      const parsed = z.object({ workspaceId: identifierSchema, title: sessionCreateTitleSchema }).strict().parse(value);
      return Object.freeze(parsed);
    }, async ({ arguments: args, signal }) => {
      try {
        const locallyAuthorized = (await localWorkspaces(workspaceStore)).find((entry) => entry.id === args.workspaceId);
        if (!locallyAuthorized) throw new RemoteControlOperationExecutionError("workspace_not_found");
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        if (workspace.workspaceType === "remote" || workspace.path !== locallyAuthorized.path) {
          throw new RemoteControlOperationExecutionError("workspace_not_found");
        }
        assertMutationGeneration(signal);
        const response = await managedRuntimeClient.postJson(
          `/workspace/${encodeURIComponent(workspace.id)}/sessions`,
          { title: args.title },
        );
        assertMutationGeneration(signal);
        return createdSessionResult(response, workspace);
      } catch (error) {
        mapClientError(error, "workspace_not_found");
      }
    }),
    registration("session.prompt", (value, payloadVersion) => {
      let parsed;
      try {
        parsed = desktopRemoteOperationRequestSchema.parse({ operation: "session.prompt", payloadVersion: payloadVersion ?? REMOTE_CONTROL_OPERATION_PAYLOAD_VERSION, arguments: value });
      } catch {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
      return Object.freeze(parsed.arguments);
    }, async ({ arguments: args, correlationId, signal, payloadVersion }) => {
      try {
        const effectivePayloadVersion = payloadVersion ?? REMOTE_CONTROL_OPERATION_PAYLOAD_VERSION;
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        if (args.variant !== undefined && workspace.workspaceType === "remote") {
          throw new RemoteControlOperationExecutionError("workspace_not_found");
        }
        const session = await readSession(managedRuntimeClient, workspace.id, args.sessionId, signal);
        if (canonicalPath(session.directory) !== workspace.path) {
          throw new RemoteControlOperationExecutionError("session_not_found");
        }
        assertMutationGeneration(signal);
        const response = await managedRuntimeClient.postJson(
          `/workspace/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(args.sessionId)}/runs/start`,
          {
            origin: "remote-control",
            startCommandCorrelationId: correlationId,
            whenBusy: args.whenBusy,
            prompt: {
              parts: effectivePayloadVersion === REMOTE_CONTROL_DESCENDANT_PAYLOAD_VERSION ? args.parts : [{ type: "text", text: args.prompt }],
              ...(args.model === undefined ? {} : { model: args.model }),
              ...(args.variant === undefined ? {} : { variant: args.variant }),
            },
          },
        );
        assertMutationGeneration(signal);
        if (!response || typeof response !== "object") throw new TypeError("Invalid start response.");
        const responseRecord = /** @type {Record<string, any>} */ (response);
        let result;
        if ("run" in responseRecord) {
          const run = serverRun(responseRecord.run);
          if (run.workspaceId !== workspace.id || run.sessionId !== args.sessionId ||
              run.startCommandCorrelationId !== correlationId || run.origin !== "remote-control") {
            throw new TypeError("Mismatched start response.");
          }
          // A newer SSE observation may already have updated or cleared the
          // mirror. Rejecting that stale mirror write must not reject the ACK.
          coordinator.recordServerRun(run);
          const recordedRun = /** @type {{ runId: string, generation: number }} */ (run);
          result = { disposition: "started", runId: recordedRun.runId, generation: recordedRun.generation };
        } else if (responseRecord.disposition === "enqueued" && identifierSchema.safeParse(responseRecord.pendingOperationId).success && Number.isSafeInteger(responseRecord.position) && responseRecord.position > 0) {
          result = { disposition: "enqueued", pendingOperationId: responseRecord.pendingOperationId, position: responseRecord.position };
        } else if (responseRecord.disposition === "steered" && identifierSchema.safeParse(responseRecord.pendingOperationId).success && identifierSchema.safeParse(responseRecord.admittedId).success) {
          result = { disposition: "steered", pendingOperationId: responseRecord.pendingOperationId, admittedId: responseRecord.admittedId };
        } else throw new TypeError("Invalid start response.");
        return desktopRemoteOperationResultSchema.parse({ operation: "session.prompt", payloadVersion: effectivePayloadVersion, result }).result;
      } catch (error) {
        if (args.variant !== undefined && error instanceof ManagedRuntimeClientError && error.status === 400 &&
          ["variant_unavailable", "model_unavailable", "invalid_payload"].includes(error.serverCode)) {
          throw new RemoteControlOperationExecutionError("invalid_request");
        }
        mapClientError(error, "session_not_found");
      }
    }, [REMOTE_CONTROL_OPERATION_PAYLOAD_VERSION, REMOTE_CONTROL_DESCENDANT_PAYLOAD_VERSION]),
    registration("session.model.set", (value) => {
      try {
        return Object.freeze(desktopRemoteOperationRequestSchema.parse({ operation: "session.model.set", payloadVersion: 1, arguments: value }).arguments);
      } catch {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
    }, async ({ arguments: args, signal }) => {
      try {
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        const session = await readSession(managedRuntimeClient, workspace.id, args.sessionId, signal);
        if (canonicalPath(session.directory) !== workspace.path) throw new RemoteControlOperationExecutionError("session_not_found");
        const response = await managedRuntimeClient.putJson(
          `/workspace/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(args.sessionId)}/model-preference`,
          { ...args.preference, expectedRevision: args.expectedRevision },
          { signal },
        );
        const item = response && typeof response === "object" && "item" in response ? response.item : null;
        const result = item && typeof item === "object" ? {
          revision: "revision" in item ? item.revision : undefined,
          mode: "mode" in item ? item.mode : undefined,
          model: "model" in item ? item.model : undefined,
          updatedAt: "updatedAt" in item ? item.updatedAt : undefined,
        } : null;
        return desktopRemoteOperationResultSchema.parse({ operation: "session.model.set", payloadVersion: 1, result }).result;
      } catch (error) {
        mapClientError(error, "session_not_found");
      }
    }),
    registration("session.permission-mode.set", (value) => {
      try {
        return Object.freeze(desktopRemoteOperationRequestSchema.parse({ operation: "session.permission-mode.set", payloadVersion: 1, arguments: value }).arguments);
      } catch {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
    }, async ({ arguments: args, context, signal }) => {
      try {
        // The mode belongs to the visible root session bound to this control session.
        const binding = context?.remoteSessionBinding;
        if (binding?.rootVerified !== true || binding.rootSessionId !== args.sessionId || binding.workspaceId !== args.workspaceId) {
          throw new RemoteControlOperationExecutionError("session_not_found");
        }
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        const session = await readSession(managedRuntimeClient, workspace.id, args.sessionId, signal);
        if (session.id !== args.sessionId || canonicalPath(session.directory) !== workspace.path) throw new RemoteControlOperationExecutionError("session_not_found");
        const pathname = `/workspace/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(args.sessionId)}/permission-mode`;
        let response;
        if (args.requestedMode === "full-access") {
          // Widening authority: the phone user acknowledged the exact profile,
          // the organization policy must allow it, and only the local host may
          // authorize it. The server re-checks policy, root ancestry, and CAS.
          if (args.acknowledgedProfileVersion !== SESSION_PERMISSION_PROFILE_VERSION) {
            throw new RemoteControlOperationExecutionError("invalid_request");
          }
          if (!permissionModeHostClient || typeof getDesktopConfig !== "function") {
            throw new RemoteControlOperationExecutionError("feature_disabled");
          }
          let desktopConfig;
          try {
            desktopConfig = await getDesktopConfig();
          } catch {
            throw new RemoteControlOperationExecutionError("policy_unavailable");
          }
          // A missing policy document means the organization state is unknown.
          const policy = desktopConfigSchema.safeParse(desktopConfig);
          if (!policy.success) throw new RemoteControlOperationExecutionError("policy_unavailable");
          if (!readSessionFullAccessPolicy(policy.data.allowSessionFullAccess).allowed) {
            throw new RemoteControlOperationExecutionError("forbidden");
          }
          assertMutationGeneration(signal);
          response = await permissionModeHostClient.putHostPermissionMode(`${pathname}/remote-activation`, {
            requestedMode: "full-access",
            expectedRevision: args.expectedRevision,
            acknowledgement: { profileVersion: args.acknowledgedProfileVersion, acknowledgedAt: now() },
          }, { signal });
        } else {
          // Narrowing authority only needs collaborator scope and clears grants.
          assertMutationGeneration(signal);
          response = await managedRuntimeClient.putJson(pathname, {
            requestedMode: "request-approval",
            expectedRevision: args.expectedRevision,
            acknowledgement: null,
          }, { signal });
        }
        const state = response && typeof response === "object" && "state" in response ? response.state : null;
        return desktopRemoteOperationResultSchema.parse({ operation: "session.permission-mode.set", payloadVersion: 1, result: remotePermissionModeFromState(state) }).result;
      } catch (error) {
        mapPermissionModeClientError(error);
      }
    }),
    registration("session.pending.cancel", (value) => {
      parseArguments(value, ["workspaceId", "sessionId", "pendingOperationId"]);
      return Object.freeze({ workspaceId: String(value.workspaceId), sessionId: String(value.sessionId), pendingOperationId: String(value.pendingOperationId) });
    }, async ({ arguments: args, correlationId, signal }) => {
      try {
        await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        assertMutationGeneration(signal);
        const response = await managedRuntimeClient.postJson(
          `/workspace/${encodeURIComponent(args.workspaceId)}/sessions/${encodeURIComponent(args.sessionId)}/pending/${encodeURIComponent(args.pendingOperationId)}/cancel`,
          { commandCorrelationId: correlationId },
        );
        assertMutationGeneration(signal);
        const responseRecord = /** @type {Record<string, any>} */ (response);
        if (!response || typeof response !== "object" || responseRecord.pendingOperationId !== args.pendingOperationId ||
          !["cancelled", "already_cancelled", "not_cancellable"].includes(responseRecord.status)) throw new TypeError("Invalid cancel response.");
        return desktopRemoteOperationResultSchema.parse({ operation: "session.pending.cancel", payloadVersion: 1, result: responseRecord }).result;
      } catch (error) {
        mapClientError(error, "session_not_found");
      }
    }),
    registration("session.pin.set", (value) => {
      const parsed = z.object({ workspaceId: identifierSchema, sessionId: identifierSchema, pinned: z.boolean() }).strict().parse(value);
      return Object.freeze(parsed);
    }, async ({ arguments: args, signal }) => {
      try {
        const workspace = await authorizedSessionTarget(workspaceStore, managedRuntimeClient, args.workspaceId, args.sessionId, signal);
        assertMutationGeneration(signal);
        const pathname = `/workspace/${encodeURIComponent(workspace.id)}/session-pins/${encodeURIComponent(args.sessionId)}`;
        const response = args.pinned
          ? await managedRuntimeClient.putJson(pathname, {}, { signal })
          : await writeMethod("deleteJson")(pathname, { signal });
        assertMutationGeneration(signal);
        return remoteSessionPinsResult(response, "session.pin.set");
      } catch (error) {
        mapClientError(error, "session_not_found");
      }
    }),
    registration("session.archive", (value) => {
      const parsed = z.object({ workspaceId: identifierSchema, sessionId: identifierSchema, archived: z.boolean() }).strict().parse(value);
      return Object.freeze(parsed);
    }, async ({ arguments: args, signal }) => {
      try {
        const workspace = await authorizedSessionTarget(workspaceStore, managedRuntimeClient, args.workspaceId, args.sessionId, signal);
        assertMutationGeneration(signal);
        const response = await writeMethod("patchJson")(
          `/workspace/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(args.sessionId)}`,
          { archived: args.archived },
          { signal },
        );
        assertMutationGeneration(signal);
        const item = response && typeof response === "object" ? /** @type {Record<string, any>} */ (response).item : null;
        if (!item || typeof item !== "object" || item.id !== args.sessionId) throw new TypeError("Invalid archive response.");
        const archivedAt = item.time && typeof item.time === "object" ? item.time.archived : undefined;
        const archived = typeof archivedAt === "number" && archivedAt > 0;
        if (archived !== args.archived) throw new TypeError("Archive state was not applied.");
        return desktopRemoteOperationResultSchema.parse({
          operation: "session.archive", payloadVersion: 1, result: { sessionId: args.sessionId, archived },
        }).result;
      } catch (error) {
        mapClientError(error, "session_not_found");
      }
    }),
    registration("session.group.create", (value) => {
      const parsed = z.object({ workspaceId: identifierSchema, label: sessionGroupLabelSchema }).strict().parse(value);
      return Object.freeze(parsed);
    }, async ({ arguments: args, signal }) => {
      try {
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        assertMutationGeneration(signal);
        const response = await writeMethod("postJson")(
          `/workspace/${encodeURIComponent(workspace.id)}/session-groups`,
          { label: args.label },
          { signal },
        );
        assertMutationGeneration(signal);
        return remoteSessionGroupsResult(response, "session.group.create");
      } catch (error) {
        mapClientError(error, "workspace_not_found");
      }
    }),
    registration("session.group.rename", (value) => {
      const parsed = z.object({ workspaceId: identifierSchema, groupId: identifierSchema, label: sessionGroupLabelSchema }).strict().parse(value);
      return Object.freeze(parsed);
    }, async ({ arguments: args, signal }) => {
      try {
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        assertMutationGeneration(signal);
        const response = await writeMethod("patchJson")(
          `/workspace/${encodeURIComponent(workspace.id)}/session-groups/${encodeURIComponent(args.groupId)}`,
          { label: args.label },
          { signal },
        );
        assertMutationGeneration(signal);
        return remoteSessionGroupsResult(response, "session.group.rename");
      } catch (error) {
        mapClientError(error, "workspace_not_found");
      }
    }),
    registration("session.group.assign", (value) => {
      const parsed = z.object({ workspaceId: identifierSchema, sessionId: identifierSchema, groupId: identifierSchema.nullable() }).strict().parse(value);
      return Object.freeze(parsed);
    }, async ({ arguments: args, signal }) => {
      try {
        const workspace = await authorizedSessionTarget(workspaceStore, managedRuntimeClient, args.workspaceId, args.sessionId, signal);
        assertMutationGeneration(signal);
        const response = await writeMethod("patchJson")(
          `/workspace/${encodeURIComponent(workspace.id)}/session-groups/assignments/${encodeURIComponent(args.sessionId)}`,
          { groupId: args.groupId },
          { signal },
        );
        assertMutationGeneration(signal);
        return remoteSessionGroupsResult(response, "session.group.assign");
      } catch (error) {
        mapClientError(error, "session_not_found");
      }
    }),
    registration("session.group.delete", (value) => {
      const parsed = z.object({ workspaceId: identifierSchema, groupId: identifierSchema }).strict().parse(value);
      return Object.freeze(parsed);
    }, async ({ arguments: args, signal }) => {
      try {
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        assertMutationGeneration(signal);
        const response = await writeMethod("deleteJson")(
          `/workspace/${encodeURIComponent(workspace.id)}/session-groups/${encodeURIComponent(args.groupId)}`,
          { signal },
        );
        assertMutationGeneration(signal);
        return remoteSessionGroupsResult(response, "session.group.delete");
      } catch (error) {
        mapClientError(error, "workspace_not_found");
      }
    }),
    registration("session.delete", (value) => {
      parseArguments(value, ["workspaceId", "sessionId"]);
      return Object.freeze({ workspaceId: String(value.workspaceId), sessionId: String(value.sessionId) });
    }, async ({ arguments: args, signal }) => {
      try {
        const workspace = await authorizedSessionTarget(workspaceStore, managedRuntimeClient, args.workspaceId, args.sessionId, signal);
        assertMutationGeneration(signal);
        const response = await writeMethod("deleteJson")(
          `/workspace/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(args.sessionId)}`,
          { signal },
        );
        assertMutationGeneration(signal);
        if (!response || typeof response !== "object" || /** @type {Record<string, unknown>} */ (response).ok !== true) {
          throw new TypeError("Invalid delete response.");
        }
        return desktopRemoteOperationResultSchema.parse({
          operation: "session.delete", payloadVersion: 1, result: { sessionId: args.sessionId, deleted: true },
        }).result;
      } catch (error) {
        mapClientError(error, "session_not_found");
      }
    }),
    registration("session.abort", (value) => {
      parseArguments(value, ["workspaceId", "sessionId", "expectedRunId"]);
      return Object.freeze({ workspaceId: String(value.workspaceId), sessionId: String(value.sessionId), expectedRunId: String(value.expectedRunId) });
    }, async ({ arguments: args, correlationId, signal }) => {
      try {
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        assertMutationGeneration(signal);
        const response = await managedRuntimeClient.postJson(
          `/workspace/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(args.sessionId)}/runs/${encodeURIComponent(args.expectedRunId)}/abort`,
          { abortCommandCorrelationId: correlationId },
        );
        assertMutationGeneration(signal);
        if (!response || typeof response !== "object" || !("run" in response) || !("abortRequested" in response) || response.abortRequested !== true) throw new TypeError("Invalid abort response.");
        const run = serverRun(response.run);
        if (run.workspaceId !== workspace.id || run.sessionId !== args.sessionId ||
            run.runId !== args.expectedRunId || run.abortCommandCorrelationId !== correlationId) {
          throw new TypeError("Mismatched abort response.");
        }
        coordinator.recordServerRun(run);
        const recordedRun = /** @type {{ runId: string }} */ (response.run);
        const result = { runId: recordedRun.runId, abortRequested: true };
        return desktopRemoteOperationResultSchema.parse({ operation: "session.abort", payloadVersion: 1, result }).result;
      } catch (error) {
        mapClientError(error, "session_not_found");
      }
    }),
    registration("interaction.permission.reply", (value, payloadVersion) => {
      const keys = payloadVersion === 2
        ? ["workspaceId", "rootSessionId", "targetSessionId", "parentSessionId", "interactionId", "response"]
        : ["workspaceId", "sessionId", "interactionId", "response"];
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length ||
          keys.some((key) => !Object.hasOwn(value, key))) {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
      for (const key of payloadVersion === 2 ? ["workspaceId", "rootSessionId", "targetSessionId", "interactionId"] : ["workspaceId", "sessionId", "interactionId"]) {
        if (!Object.hasOwn(value, key) || !identifierSchema.safeParse(value[key]).success) {
          throw new TypeError("Remote mutation arguments are invalid.");
        }
      }
      if (value.response !== "allow_once" && value.response !== "allow_always" && value.response !== "reject") {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
      if (payloadVersion === 2 && !(value.parentSessionId === null || identifierSchema.safeParse(value.parentSessionId).success)) {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
      return Object.freeze(payloadVersion === 2
        ? { workspaceId: String(value.workspaceId), rootSessionId: String(value.rootSessionId), targetSessionId: String(value.targetSessionId), parentSessionId: value.parentSessionId, interactionId: String(value.interactionId), response: value.response }
        : { workspaceId: String(value.workspaceId), sessionId: String(value.sessionId), interactionId: String(value.interactionId), response: value.response });
    }, async ({ arguments: args, correlationId, payloadVersion = 1, context, signal }) => {
      try {
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        const binding = context?.remoteSessionBinding;
        const boundRootSessionId = binding?.rootSessionId;
        const grant = args.response === "allow_always";
        if (grant && (binding?.rootVerified !== true || binding.workspaceId !== workspace.id || !identifierSchema.safeParse(correlationId).success)) {
          throw new RemoteControlOperationExecutionError("interaction_not_found");
        }
        const expectedRootSessionId = payloadVersion === 2 ? args.rootSessionId : args.sessionId;
        const targetSessionId = payloadVersion === 2 ? args.targetSessionId : args.sessionId;
        if (!identifierSchema.safeParse(boundRootSessionId).success || boundRootSessionId !== expectedRootSessionId ||
            !interactions || typeof interactions.resolveOwnership !== "function") {
          throw new RemoteControlOperationExecutionError("interaction_not_found");
        }
        const ownership = await interactions.resolveOwnership({ workspaceId: workspace.id, targetSessionId });
        const owner = ownership && typeof ownership === "object" ? /** @type {Record<string, unknown>} */ (ownership) : null;
        if (!owner || owner.rootSessionId !== boundRootSessionId || owner.targetSessionId !== targetSessionId ||
            (payloadVersion === 2 && owner.parentSessionId !== args.parentSessionId) ||
            (grant && (targetSessionId === boundRootSessionId ? owner.parentSessionId !== null : !identifierSchema.safeParse(owner.parentSessionId).success))) {
          throw new RemoteControlOperationExecutionError("interaction_not_found");
        }
        assertMutationGeneration(signal);
        const response = await managedRuntimeClient.postJson(
          `/workspace/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(targetSessionId)}/interactions/${encodeURIComponent(args.interactionId)}/permission/${grant ? "remote-grant-reply" : "reply"}`,
          { origin: "remote-control", commandCorrelationId: correlationId, rootSessionId: boundRootSessionId, response: args.response,
            ...(grant ? { parentSessionId: owner.parentSessionId } : {}) },
          { signal },
        );
        assertMutationGeneration(signal);
        return desktopRemoteOperationResultSchema.parse({
          operation: "interaction.permission.reply",
          payloadVersion,
          result: resolvedInteractionResult(response, args.interactionId, "interaction.permission.reply"),
        }).result;
      } catch (error) {
        mapInteractionClientError(error);
      }
    }, [REMOTE_CONTROL_OPERATION_PAYLOAD_VERSION, REMOTE_CONTROL_DESCENDANT_PAYLOAD_VERSION]),
    registration("interaction.question.reply", (value, payloadVersion) => {
      const keys = payloadVersion === 2
        ? ["workspaceId", "rootSessionId", "targetSessionId", "parentSessionId", "interactionId", "answers"]
        : ["workspaceId", "sessionId", "interactionId", "answers"];
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length ||
          keys.some((key) => !Object.hasOwn(value, key))) {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
      for (const key of payloadVersion === 2 ? ["workspaceId", "rootSessionId", "targetSessionId", "interactionId"] : ["workspaceId", "sessionId", "interactionId"]) {
        if (!Object.hasOwn(value, key) || !identifierSchema.safeParse(value[key]).success) {
          throw new TypeError("Remote mutation arguments are invalid.");
        }
      }
      if (!Array.isArray(value.answers) || value.answers.length < 1 || value.answers.length > 100) {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
      for (const answer of value.answers) {
        if (!answer || typeof answer !== "object" || Array.isArray(answer) || Object.keys(answer).length !== 2 ||
          !identifierSchema.safeParse(answer.questionId).success ||
          !Array.isArray(answer.values) || answer.values.length < 1 || answer.values.length > 100 ||
          answer.values.some((/** @type {unknown} */ v) => typeof v !== "string" || v.length > 10_000)) {
          throw new TypeError("Remote mutation arguments are invalid.");
        }
      }
      if (payloadVersion === 2 && !(value.parentSessionId === null || identifierSchema.safeParse(value.parentSessionId).success)) {
        throw new TypeError("Remote mutation arguments are invalid.");
      }
      return Object.freeze({
        workspaceId: String(value.workspaceId),
        ...(payloadVersion === 2
          ? { rootSessionId: String(value.rootSessionId), targetSessionId: String(value.targetSessionId), parentSessionId: value.parentSessionId }
          : { sessionId: String(value.sessionId) }),
        interactionId: String(value.interactionId),
        answers: value.answers.map((/** @type {Record<string, unknown>} */ a) => ({ questionId: String(a.questionId), values: /** @type {string[]} */ (a.values) })),
      });
    }, async ({ arguments: args, correlationId, payloadVersion = 1, context, signal }) => {
      try {
        const workspace = await authorizedWorkspace(workspaceStore, managedRuntimeClient, args.workspaceId, signal);
        const boundRootSessionId = context?.remoteSessionBinding?.rootSessionId;
        const expectedRootSessionId = payloadVersion === 2 ? args.rootSessionId : args.sessionId;
        const targetSessionId = payloadVersion === 2 ? args.targetSessionId : args.sessionId;
        if (!identifierSchema.safeParse(boundRootSessionId).success || boundRootSessionId !== expectedRootSessionId ||
            !interactions || typeof interactions.resolveOwnership !== "function") {
          throw new RemoteControlOperationExecutionError("interaction_not_found");
        }
        const ownership = await interactions.resolveOwnership({ workspaceId: workspace.id, targetSessionId });
        const owner = ownership && typeof ownership === "object" ? /** @type {Record<string, unknown>} */ (ownership) : null;
        if (!owner || owner.rootSessionId !== boundRootSessionId || owner.targetSessionId !== targetSessionId ||
            (payloadVersion === 2 && owner.parentSessionId !== args.parentSessionId)) {
          throw new RemoteControlOperationExecutionError("interaction_not_found");
        }
        assertMutationGeneration(signal);
        const response = await managedRuntimeClient.postJson(
          `/workspace/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(targetSessionId)}/interactions/${encodeURIComponent(args.interactionId)}/question/reply`,
          { origin: "remote-control", commandCorrelationId: correlationId, rootSessionId: boundRootSessionId, answers: args.answers },
        );
        assertMutationGeneration(signal);
        return desktopRemoteOperationResultSchema.parse({
          operation: "interaction.question.reply",
          payloadVersion,
          result: resolvedInteractionResult(response, args.interactionId, "interaction.question.reply"),
        }).result;
      } catch (error) {
        mapInteractionClientError(error);
      }
    }, [REMOTE_CONTROL_OPERATION_PAYLOAD_VERSION, REMOTE_CONTROL_DESCENDANT_PAYLOAD_VERSION]),
  ];
}
