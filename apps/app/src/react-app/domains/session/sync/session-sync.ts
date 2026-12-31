import { isToolUIPart, type UIMessage } from "ai";
import { officeSelectionDisplay } from "./office-selection-display";
import { officePluginDisplayPart } from "./office-plugin-display";
import { promptSuggestionsStore } from "../surface/prompt-suggestions-store";
import type { FilePart, Part, PermissionRequest, PermissionV2Request, QuestionRequest, Session, SessionStatus, Todo } from "@opencode-ai/sdk/v2/client";

import { getReactQueryClient } from "../../../infra/query-client";
import { captureAnalyticsEvent, takeTaskRunStart } from "@/app/lib/analytics";
import { trackTaskCompleted, trackTaskFailed } from "@/app/lib/den-telemetry";
import { createClient } from "@/app/lib/opencode";
import { recordInspectorEvent } from "@/app/lib/app-inspector";
import { isFileWindowRuntime } from "@/app/lib/runtime-env";
import { normalizeEvent } from "@/app/utils";
import { SYNTHETIC_RUN_DIAGNOSTIC_MESSAGE_PREFIX, SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX, type OpencodeEvent, type PendingPermission, type PendingQuestion } from "@/app/types";
import {
  createSessionErrorUIMessage,
  describeOpencodeSessionError,
  isCompactionContinuePart,
  isGoalContinuationPart,
  isMessageAbortedError,
  sessionErrorMessageId,
  snapshotToUIMessages,
  toStepStartUIPart,
} from "./usechat-adapter";
import {
  parseDynamicToolUIPart,
  parseStructuredOutputUIPart,
  STRUCTURED_OUTPUT_TOOL,
  visibleToolAttachments,
} from "./parse-tool-parts";
import type { JuggleWorkServerClient, JuggleWorkSessionSnapshot } from "@/app/lib/jugglework-server";
import { applyRevertCursor, reconcileTranscriptMessages } from "./transcript-reconcile";
import { getPartMetadataId, mergeSnapshotAndLiveMessages } from "./message-merge";
import {
  applyRevertToSessionHistory,
  removeMessageFromSessionHistory,
  sessionHistoryKey,
  type SessionHistoryData,
} from "./session-history";
import {
  SESSION_STALLED_AFTER_MS,
  useSessionActivityStore,
  type SessionActivityRecord,
} from "../status/session-activity-store";
import { notifyDesktopEvent as notifyMainDesktopEvent, type DesktopNotificationEvent } from "../../../shell/desktop-notifications";
import { reconcileRunCompletionDiagnostic } from "./run-completion-diagnostics";
import { isGoalToolName, sessionGoalQueryKey, sessionGoalWorkspaceKey } from "../surface/use-session-goal";
import {
  completeRunningSessionCompactions,
  getSessionCompactionFromMessage,
  getSessionCompactionFromPart,
  upsertSessionCompactionMessage,
  type SessionCompactionMode,
} from "@/app/lib/session-compaction";
import {
  captureInteractionSnapshotFence,
  getWorkspaceInteractionState,
  interactionRootsForSessions,
  reconcileInteractionSnapshot,
  removeWorkspaceSessionAncestry,
  resolveLiveInteraction,
  seedWorkspaceSessionAncestry,
  upsertLivePermission,
  upsertLiveQuestion,
} from "./workspace-interactions";
import {
  gatewayCredentialRepairRequestFromError,
  requestGatewayCredentialRepair,
} from "@/react-app/domains/connections/provider-auth/gateway-credential-repair";
import { assertProductSnapshotBinding, startProductSnapshotSync, type ProductSnapshotSelection } from "./product-snapshot-sync";

/** 全局通知仍由主窗口消费，文件窗口只维护自己的会话投影。 */
function notifyDesktopEvent(event: DesktopNotificationEvent) {
  if (!isFileWindowRuntime()) notifyMainDesktopEvent(event);
}

export type WorkspaceSessionTransport = {
  transport?: "legacy-sdk";
  baseUrl: string;
  juggleworkToken: string;
  interactionClient?: JuggleWorkServerClient;
} | (ProductSnapshotSelection & {
  baseUrl?: never;
  juggleworkToken?: never;
  interactionClient?: never;
});

export type ProductSessionSyncBinding = ProductSnapshotSelection & { workspaceId: string };

type SyncOptions = WorkspaceSessionTransport & {
  workspaceId: string;
  promptSuggestionsEndpoint?: string;
  onSessionCreated?: (session: Session) => void;
  onSessionUpdated?: (update: { sessionId: string; info: Record<string, unknown> }) => void;
  onSessionDeleted?: (sessionId: string) => void;
  onSessionStatus?: (update: { sessionId: string; status: SessionStatus }) => void;
  onReconnect?: () => void;
  /** Test-only override; production uses the heartbeat-derived defaults. */
  streamLiveness?: { silenceMs: number; checkMs: number };
};

export async function reconcileWorkspaceInteractionRoots(
  client: JuggleWorkServerClient,
  workspaceId: string,
  sessionIds: Iterable<string>,
) {
  const roots = interactionRootsForSessions(getWorkspaceInteractionState(workspaceId), sessionIds);
  await Promise.all(roots.map(async (rootSessionId) => {
    const snapshotFence = captureInteractionSnapshotFence(workspaceId);
    try {
      const { item } = await client.getInteractionSnapshot(workspaceId, rootSessionId);
      reconcileInteractionSnapshot(workspaceId, item, snapshotFence);
    } catch {
      // The live stream remains actionable; retry on the next successful connection.
    }
  }));
}

type PendingDelta = {
  sessionId: string;
  messageId: string;
  partId: string;
  reasoning: boolean;
  delta: string;
};

type SyncEntry = {
  workflowSessions?: Set<string>;
  input: SyncOptions;
  refs: number;
  dispose: () => void;
  productSnapshots?: ReturnType<typeof startProductSnapshotSync>;
  disposeTimer: ReturnType<typeof setTimeout> | null;
  trackedSessionRefs: Map<string, number>;
  retainedSessionTimers: Map<string, ReturnType<typeof setTimeout>>;
  sessionCreatedListeners: Set<NonNullable<SyncOptions["onSessionCreated"]>>;
  sessionUpdatedListeners: Set<NonNullable<SyncOptions["onSessionUpdated"]>>;
  sessionDeletedListeners: Set<NonNullable<SyncOptions["onSessionDeleted"]>>;
  sessionStatusListeners: Set<NonNullable<SyncOptions["onSessionStatus"]>>;
  reconnectListeners: Set<() => void>;
  pendingDeltas: Map<string, { sessionId: string; messageId: string; partId: string; text: string; overflow: boolean; recoveryOnly?: boolean }>;
  missingPartRecoveries: Map<string, { timer: ReturnType<typeof setTimeout> | null; attempts: number; inFlight: boolean }>;
  cancelDeltaFlush: (() => void) | null;
  disposed: boolean;
  // OpenCode's synthetic automatic-compaction continuation messages are
  // engine control flow, not user turns. Tombstone their ids per session
  // (message ids are only guaranteed unique within one session) so neither
  // a later message.updated, a late part event, nor a stale snapshot read
  // can resurrect the empty user shell. Bounded per session and cleared
  // when the session is deleted; entries disappear with the sync itself.
  suppressedCompactionContinueMessages: Map<string, Set<string>>;
  // OpenCode's compaction lifecycle event may omit `reason`, while the raw
  // boundary part still carries `auto`. Retain that authoritative mode until
  // the following summary message arrives so an automatic receipt is not
  // misclassified as a standalone manual task.
  pendingCompactionModes: Map<string, SessionCompactionMode>;
  // Coalesce rapid-fire delta events from the SSE stream into one cache
  // commit per animation frame. Without this, a long response produces a
  // setQueryData per token; each triggers a full transcript re-render
  // (~27ms on large sessions) which starves the main thread and looks to
  // the user like the app "freezes after 2 words."
  deltaFlushBuffer: PendingDelta[];
  deltaFlushScheduled: boolean;
};

const DELEGATED_TASK_STALL_RECOVERY_GRACE_MS = 60_000;

export function shouldRecoverStalledDelegatedTask(input: {
  record: SessionActivityRecord | undefined;
  messages: UIMessage[];
  now: number;
}) {
  const { record } = input;
  if (
    !record?.runActive ||
    record.stalledAt === null ||
    input.now - record.stalledAt < DELEGATED_TASK_STALL_RECOVERY_GRACE_MS ||
    record.providerRetry !== null ||
    record.waitingPermissionIds.length > 0 ||
    record.waitingQuestionIds.length > 0
  ) return false;

  return input.messages.some((message) => message.parts.some((part) => (
    part.type === "dynamic-tool" &&
    part.toolName.trim().toLowerCase().replace(/^functions\./, "") === "task" &&
    (part.state === "input-streaming" || part.state === "input-available")
  )));
}

function inFlightDelegatedTaskChildSessionIds(messages: UIMessage[]): string[] {
  const childSessionIds = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (
        part.type !== "dynamic-tool" ||
        part.toolName.trim().toLowerCase().replace(/^functions\./, "") !== "task" ||
        (part.state !== "input-streaming" && part.state !== "input-available")
      ) continue;
      const opencodeMetadata = part.callProviderMetadata?.opencode;
      if (!opencodeMetadata || typeof opencodeMetadata !== "object") continue;
      const toolMetadata = "toolMetadata" in opencodeMetadata ? opencodeMetadata.toolMetadata : undefined;
      if (!toolMetadata || typeof toolMetadata !== "object" || !("sessionId" in toolMetadata)) continue;
      const childSessionId = typeof toolMetadata.sessionId === "string" ? toolMetadata.sessionId.trim() : "";
      if (childSessionId) childSessionIds.add(childSessionId);
    }
  }
  return [...childSessionIds];
}

export type DelegatedTaskStallRecoveryPlan = {
  activeChildProgressAt: number | null;
  stalledChildSessionIds: string[];
};

/**
 * A quiet parent is expected while delegated children are working. Recovery
 * decisions must therefore use each child session's own liveness rather than
 * treating the parent's lack of text as proof that the entire run is stuck.
 */
export function planDelegatedTaskStallRecovery(input: {
  record: SessionActivityRecord | undefined;
  messages: UIMessage[];
  recordsBySessionId: Record<string, SessionActivityRecord>;
  now: number;
}): DelegatedTaskStallRecoveryPlan {
  const { record } = input;
  if (
    !record?.runActive ||
    record.stalledAt === null ||
    record.providerRetry !== null ||
    record.waitingPermissionIds.length > 0 ||
    record.waitingQuestionIds.length > 0
  ) {
    return { activeChildProgressAt: null, stalledChildSessionIds: [] };
  }

  const childRecoveryAllowed = shouldRecoverStalledDelegatedTask(input);
  let activeChildProgressAt: number | null = null;
  const stalledChildSessionIds: string[] = [];
  for (const childSessionId of inFlightDelegatedTaskChildSessionIds(input.messages)) {
    const child = input.recordsBySessionId[childSessionId];
    // Missing or already-idle child state is not sufficient evidence for a
    // destructive action. Snapshot reconciliation remains responsible for
    // terminalizing stale projections in that case.
    if (!child?.runActive) continue;

    // Runtime-only events include replayed busy/status snapshots, so only
    // model bytes and tool/message activity may extend the parent's liveness.
    const childProgressAt = child.lastMeaningfulProgressAt ?? 0;
    const childBlocked = child.compacting || child.providerRetry !== null ||
      child.waitingPermissionIds.length > 0 || child.waitingQuestionIds.length > 0;
    const childStallConfirmed = !childBlocked && child.stalledAt !== null &&
      input.now - child.stalledAt >= DELEGATED_TASK_STALL_RECOVERY_GRACE_MS;

    if (childStallConfirmed && childRecoveryAllowed) {
      stalledChildSessionIds.push(childSessionId);
      continue;
    }

    if (childProgressAt > 0 && input.now - childProgressAt < SESSION_STALLED_AFTER_MS) {
      activeChildProgressAt = Math.max(activeChildProgressAt ?? 0, childProgressAt);
    }
  }

  return { activeChildProgressAt, stalledChildSessionIds };
}

const idleStatus: SessionStatus = { type: "idle" };
const syncs = new Map<string, SyncEntry>();
const retainedSessionTtlMs = 10 * 60_000;
const idleRetainedSessionTtlMs = 10_000;
const missingPartRecoveryDelayMs = 1_000;
const missingPartRecoveryRetryMs = 5_000;
const missingPartRecoveryMaxAttempts = 3;
const pendingDeltaTextLimit = 64 * 1024;
const pendingDeltaPartsPerSession = 128;
const pendingDeltaKey = (sessionId: string, messageId: string, partId: string) =>
  `${sessionId}\0${messageId}\0${partId}`;
const continuationSuppressionCapacityPerSession = 256;
const liveTodoRevision = new Map<string, number>();
// Session snapshots retain the previous turn's todos until the agent writes
// a new plan. A reset must reject those snapshots even when requested AFTER
// the reset; a request revision alone cannot identify the owning turn.
const resetTodoSessions = new Set<string>();
const liveSessionRevision = new Map<string, number>();
const liveSessionTitles = new Map<string, { revision: number; title: string }>();
// 历史删除或回退前发出的请求不能再补历史，避免补缺时复活已删除消息。
const sessionHistoryRevision = new Map<string, number>();
const snapshotSessionRevisions = new WeakMap<JuggleWorkSessionSnapshot, number>();
let sessionRevision = 0;
let todoRevision = 0;
let legacyInteractionRevision = 0;

// Suppression state lives on sync entries, but snapshot seeding has no entry
// in scope, so these helpers scan every sync bound to the same workspace.
function isSuppressedContinuationMessage(workspaceId: string, sessionId: string, messageId: string) {
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId !== workspaceId) continue;
    if (entry.suppressedCompactionContinueMessages.get(sessionId)?.has(messageId)) return true;
  }
  return false;
}

function suppressContinuationMessage(workspaceId: string, sessionId: string, messageId: string) {
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId !== workspaceId) continue;
    let suppressed = entry.suppressedCompactionContinueMessages.get(sessionId);
    if (!suppressed) {
      suppressed = new Set();
      entry.suppressedCompactionContinueMessages.set(sessionId, suppressed);
    }
    if (suppressed.has(messageId)) continue;
    suppressed.add(messageId);
    if (suppressed.size > continuationSuppressionCapacityPerSession) {
      // Sets iterate in insertion order; evict the oldest tombstone.
      const oldest = suppressed.values().next().value;
      if (typeof oldest === "string") suppressed.delete(oldest);
    }
  }
}

function unsuppressContinuationMessage(workspaceId: string, sessionId: string, messageId: string) {
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId !== workspaceId) continue;
    entry.suppressedCompactionContinueMessages.get(sessionId)?.delete(messageId);
  }
}

function clearContinuationSuppression(workspaceId: string, sessionId: string) {
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId !== workspaceId) continue;
    entry.suppressedCompactionContinueMessages.delete(sessionId);
  }
}

function filterSuppressedContinuationMessages(workspaceId: string, sessionId: string, messages: UIMessage[]) {
  let hasSuppression = false;
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId === workspaceId && entry.suppressedCompactionContinueMessages.size > 0) {
      hasSuppression = true;
      break;
    }
  }
  if (!hasSuppression) return messages;
  return messages.filter((message) => !isSuppressedContinuationMessage(workspaceId, sessionId, message.id));
}

function dropContinuationRuntimeState(entry: SyncEntry, sessionId: string, messageId: string) {
  if (entry.deltaFlushBuffer.length > 0) {
    entry.deltaFlushBuffer = entry.deltaFlushBuffer.filter(
      (item) => !(item.sessionId === sessionId && item.messageId === messageId),
    );
  }
  if (entry.pendingDeltas.size > 0) {
    for (const [key, pending] of entry.pendingDeltas) {
      if (pending.sessionId === sessionId && pending.messageId === messageId) entry.pendingDeltas.delete(key);
    }
  }
  clearResolvedPartRecovery(entry, sessionId);
}

function clearResolvedPartRecovery(entry: SyncEntry, sessionId: string) {
  if ([...entry.pendingDeltas.values()].some((pending) => pending.sessionId === sessionId)) return;
  const recovery = entry.missingPartRecoveries.get(sessionId);
  if (recovery?.timer) clearTimeout(recovery.timer);
  entry.missingPartRecoveries.delete(sessionId);
}

function scheduleMissingPartRecovery(entry: SyncEntry, sessionId: string) {
  if (entry.disposed || !isTrackedSession(entry, sessionId)) return;
  let recovery = entry.missingPartRecoveries.get(sessionId);
  if (!recovery) {
    recovery = { timer: null, attempts: 0, inFlight: false };
    entry.missingPartRecoveries.set(sessionId, recovery);
  }
  if (recovery.timer || recovery.inFlight || recovery.attempts >= missingPartRecoveryMaxAttempts) return;
  const state = recovery;
  state.timer = setTimeout(() => {
    state.timer = null;
    if (entry.disposed || entry.missingPartRecoveries.get(sessionId) !== state) return;
    state.attempts += 1;
    state.inFlight = true;
    // Keep the same recovery episode during the request; incoming tokens must
    // neither cancel the refetch nor start one request per token.
    void getReactQueryClient().invalidateQueries(
      { queryKey: snapshotKey(entry.input.workspaceId, sessionId), exact: true },
      { cancelRefetch: false },
    ).catch(() => undefined).finally(() => {
      state.inFlight = false;
      if (entry.disposed || entry.missingPartRecoveries.get(sessionId) !== state) return;
      clearResolvedPartRecovery(entry, sessionId);
      if (entry.missingPartRecoveries.get(sessionId) === state) scheduleMissingPartRecovery(entry, sessionId);
    });
  }, state.attempts === 0 ? missingPartRecoveryDelayMs : missingPartRecoveryRetryMs);
}

// A stale snapshot can establish kind without covering the latest buffered bytes.
// Compare against the admitted snapshot itself, not a live projection that may
// already contain later deltas. Ambiguous overlap stays a bounded recovery episode.
function reconcilePendingSnapshotParts(workspaceId: string, sessionId: string, snapshotMessages: UIMessage[], current: boolean) {
  const queryClient = getReactQueryClient();
  const transcript = transcriptKey(workspaceId, sessionId);
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId !== workspaceId) continue;
    for (const [key, pending] of entry.pendingDeltas) {
      if (pending.sessionId !== sessionId) continue;
      const part = snapshotMessages.find((message) => message.id === pending.messageId)?.parts.find((item) => getPartMetadataId(item) === pending.partId);
      if (part?.type !== "text" && part?.type !== "reasoning") continue;
      const compatible = !pending.overflow && !pending.recoveryOnly &&
        (part.text.startsWith(pending.text) || pending.text.startsWith(part.text));
      if (!compatible && !current) {
        // Subsequent deltas may render on the recovered part, but must neither
        // replay these ambiguous bytes nor silently clear the recovery marker.
        pending.recoveryOnly = true;
        scheduleMissingPartRecovery(entry, sessionId);
        continue;
      }
      // A read with no intervening session event can also repair ambiguous
      // overlap/overflow; unlike a stale read, its cumulative body is authoritative.
      const recovered = compatible && pending.text.length > part.text.length
        ? { ...part, text: pending.text, state: "streaming" as const }
        : part;
      queryClient.setQueryData<UIMessage[]>(transcript, (messages = []) => messages.map((message) => {
        if (message.id !== pending.messageId) return message;
        return { ...message, parts: message.parts.map((live) => {
          if (getPartMetadataId(live) !== pending.partId) return live;
          if (current) return recovered;
          // Stale recovery only extends a compatible live prefix, never rewrites it.
          if ((live.type === "text" || live.type === "reasoning") &&
            recovered.text.length > live.text.length && recovered.text.startsWith(live.text)) {
            return { ...live, text: recovered.text, state: "streaming" as const };
          }
          return live;
        }) };
      }));
      entry.pendingDeltas.delete(key);
    }
    clearResolvedPartRecovery(entry, sessionId);
  }
}

function clearSyncBuffers(entry: SyncEntry) {
  entry.disposed = true;
  entry.cancelDeltaFlush?.();
  entry.cancelDeltaFlush = null;
  entry.deltaFlushScheduled = false;
  entry.deltaFlushBuffer = [];
  entry.pendingDeltas.clear();
  for (const recovery of entry.missingPartRecoveries.values()) if (recovery.timer) clearTimeout(recovery.timer);
  entry.missingPartRecoveries.clear();
}

export const snapshotKey = (workspaceId: string, sessionId: string) =>
  ["react-session-snapshot", workspaceId, sessionId] as const;
export const transcriptKey = (workspaceId: string, sessionId: string) =>
  ["react-session-transcript", workspaceId, sessionId] as const;
export const statusKey = (workspaceId: string, sessionId: string) =>
  ["react-session-status", workspaceId, sessionId] as const;
export const verifiedRunKey = (workspaceId: string, sessionId: string) =>
  ["react-session-verified-run", workspaceId, sessionId] as const;
export const todoKey = (workspaceId: string, sessionId: string) =>
  ["react-session-todos", workspaceId, sessionId] as const;
export const permissionKey = (workspaceId: string, sessionId: string) =>
  ["react-session-permissions", workspaceId, sessionId] as const;
export const questionKey = (workspaceId: string, sessionId: string) =>
  ["react-session-questions", workspaceId, sessionId] as const;
const todoRevisionKey = (workspaceId: string, sessionId: string) => `${workspaceId}:${sessionId}`;
export function captureTodoSnapshotRevision(): number {
  return todoRevision;
}

export function captureSessionTitleRevision(): number {
  return sessionRevision;
}

/** 读取单会话快照请求开始时的实时版本；其他会话的事件不会使该请求失效。 */
export function captureSessionSnapshotRevision(workspaceId: string, sessionId: string): number {
  const key = todoRevisionKey(workspaceId, sessionId);
  if (!liveSessionRevision.has(key)) liveSessionRevision.set(key, sessionRevision);
  return liveSessionRevision.get(key)!;
}

/** 将请求前版本绑定到快照对象，缓存重放仍遵守同一实时版本边界。 */
export function recordSessionSnapshotRevision(snapshot: JuggleWorkSessionSnapshot, revision: number) {
  snapshotSessionRevisions.set(snapshot, Math.min(snapshotSessionRevisions.get(snapshot) ?? revision, revision));
}

/** Rebase only metadata: an in-flight snapshot must not undo a live rename. */
export function reconcileSessionSnapshotTitle(workspaceId: string, snapshot: JuggleWorkSessionSnapshot, revision: number, titleRevision: number) {
  const live = liveSessionTitles.get(todoRevisionKey(workspaceId, snapshot.session.id));
  const next = live && live.revision > titleRevision
    ? { ...snapshot, session: { ...snapshot.session, title: live.title } }
    : snapshot;
  recordSessionSnapshotRevision(next, revision);
  return next;
}

/** 判断快照是否仍覆盖当前实时版本；失效快照只补缺失历史，状态需重新读取。 */
export function isSessionSnapshotCurrent(workspaceId: string, snapshot: JuggleWorkSessionSnapshot): boolean {
  const revision = snapshotSessionRevisions.get(snapshot);
  return revision === undefined || revision >= captureSessionSnapshotRevision(workspaceId, snapshot.session.id);
}

/** 更新缓存的局部字段时保留原读取版本，不能把旧正文和状态包装成新的权威快照。 */
function inheritSessionSnapshotRevision(workspaceId: string, current: JuggleWorkSessionSnapshot, next: JuggleWorkSessionSnapshot) {
  recordSessionSnapshotRevision(next, snapshotSessionRevisions.get(current) ?? captureSessionSnapshotRevision(workspaceId, current.session.id));
  return next;
}

/**
 * Clear progress from the previous task before submitting another task in the
 * same session. Recording a live revision prevents an older in-flight
 * snapshot from restoring the cleared progress.
 */
export function clearSessionTodos(workspaceId: string, sessionId: string) {
  resetTodoSessions.add(todoRevisionKey(workspaceId, sessionId));
  liveTodoRevision.set(todoRevisionKey(workspaceId, sessionId), ++todoRevision);
  getReactQueryClient().setQueryData(todoKey(workspaceId, sessionId), []);
}

function syncKey(input: SyncOptions) {
  if (input.transport === "product-snapshot") return `product-snapshot:${input.workspaceId}`;
  return `${input.workspaceId}:${input.baseUrl}:${input.juggleworkToken}`;
}

function findWorkspaceSync(input: SyncOptions) {
  const entry = syncs.get(syncKey(input));
  if (input.transport === "product-snapshot" &&
      (entry?.input.transport !== "product-snapshot" || entry.input.hostSignal !== input.hostSignal ||
        entry.input.productClient !== input.productClient)) return undefined;
  return entry;
}

export function productSessionSyncReady(binding: ProductSessionSyncBinding, sessionId: string) {
  return findWorkspaceSync(binding)?.productSnapshots?.canSubmit(sessionId) === true;
}

export function refreshProductSessionSync(binding: ProductSessionSyncBinding) {
  findWorkspaceSync(binding)?.productSnapshots?.wake();
}

export function watchProductSessionRun(binding: ProductSessionSyncBinding, identity: Parameters<ReturnType<typeof startProductSnapshotSync>["watchRun"]>[0]) {
  findWorkspaceSync(binding)?.productSnapshots?.watchRun(identity);
}

function getErrorStatus(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const record = error as {
    status?: unknown;
    response?: { status?: unknown };
    cause?: { status?: unknown };
  };
  const status = record.status ?? record.response?.status ?? record.cause?.status;
  return typeof status === "number" ? status : null;
}

function shouldRetrySyncSubscribe(error: unknown) {
  const status = getErrorStatus(error);
  return status !== 401 && status !== 403 && status !== 404;
}

/**
 * Maximum time without any SSE frame, heartbeats included, before the
 * transport is treated as half-open. OpenCode emits `server.heartbeat` every
 * 10 seconds, so a quiet but healthy stream never reaches this bound.
 */
export const SESSION_EVENT_STREAM_SILENCE_MS = 45_000;
const SESSION_EVENT_STREAM_LIVENESS_CHECK_MS = 5_000;

/** True only when a connected transport has received no frame within the bound. */
export function sessionEventStreamSilent(lastFrameAt: number, now: number, silenceMs = SESSION_EVENT_STREAM_SILENCE_MS): boolean {
  return now - lastFrameAt >= silenceMs;
}

export function sessionSyncRetryDelayMs(baseDelayMs: number, random = Math.random): number {
  const base = Math.min(30_000, Math.max(250, baseDelayMs));
  const sample = Math.min(1, Math.max(0, random()));
  return Math.min(30_000, Math.round(base * (0.8 + sample * 0.4)));
}

function isTrackedSession(entry: SyncEntry, sessionId: string) {
  return (entry.trackedSessionRefs.get(sessionId) ?? 0) > 0 || entry.retainedSessionTimers.has(sessionId);
}

function isTrackedByAnotherSync(input: SyncOptions, entry: SyncEntry, sessionId: string) {
  for (const candidate of syncs.values()) {
    if (candidate === entry) continue;
    if (candidate.input.workspaceId !== input.workspaceId) continue;
    if (isTrackedSession(candidate, sessionId)) return true;
  }
  return false;
}

function getSessionUpdatedInfo(event: OpencodeEvent) {
  if (event.type !== "session.updated") return null;
  const props = event.properties;
  if (!props || typeof props !== "object") return null;
  const record = props as { sessionID?: unknown; info?: unknown };
  const info = record.info;
  if (!info || typeof info !== "object") return null;
  const sessionId = typeof record.sessionID === "string"
    ? record.sessionID
    : typeof (info as { id?: unknown }).id === "string"
      ? (info as { id: string }).id
      : "";
  if (!sessionId) return null;
  return { sessionId, info: info as Record<string, unknown> };
}

function getSessionCreatedInfo(event: OpencodeEvent): Session | null {
  if (event.type !== "session.created") return null;
  const props = event.properties;
  if (!props || typeof props !== "object") return null;
  const info = (props as { info?: unknown }).info;
  if (!info || typeof info !== "object") return null;
  if ((info as { metadata?: { juggleworkWorkflow?: boolean } }).metadata?.juggleworkWorkflow) return null;
  const record = info as Partial<Session>;
  if (typeof record.id !== "string" || !record.id) return null;
  return record as Session;
}

function isLiveStatus(status: SessionStatus | null | undefined) {
  return status?.type === "busy" || status?.type === "retry";
}

function messageHasVisibleAssistantOutput(message: UIMessage) {
  if (message.role !== "assistant") return false;
  return message.parts.some((part) => {
    if ("text" in part && typeof part.text === "string") return part.text.trim().length > 0;
    return part.type === "dynamic-tool" || part.type === "file";
  });
}

function assistantOutputAfterLatestUser(messages: UIMessage[]) {
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  return messages.slice(lastUserIndex + 1).some(messageHasVisibleAssistantOutput);
}

function sessionIdFromProperties(properties: unknown) {
  if (!properties || typeof properties !== "object") return "";
  const sessionID = (properties as { sessionID?: unknown }).sessionID;
  return typeof sessionID === "string" ? sessionID : "";
}

function compactionEventProperties(properties: unknown) {
  if (!properties || typeof properties !== "object") return null;
  const record = properties as {
    sessionID?: unknown;
    messageID?: unknown;
    reason?: unknown;
    timestamp?: unknown;
  };
  if (typeof record.sessionID !== "string" || !record.sessionID) return null;
  const mode: SessionCompactionMode = record.reason === "auto" || record.reason === "manual"
    ? record.reason
    : "unknown";
  return {
    sessionId: record.sessionID,
    messageId: typeof record.messageID === "string" && record.messageID
      ? record.messageID
      : null,
    mode,
    timestamp: typeof record.timestamp === "number" && Number.isFinite(record.timestamp)
      ? record.timestamp
      : null,
  };
}

function sessionErrorFromProperties(properties: unknown) {
  if (!properties || typeof properties !== "object") return undefined;
  return (properties as { error?: unknown }).error;
}

function permissionNotificationDetail(permission: PermissionRequest | PermissionV2Request) {
  if ("action" in permission) {
    return `A session is waiting for permission to ${permission.action.replace(/[._-]/g, " ")}.`;
  }
  return `A session is waiting for ${permission.permission} permission.`;
}

function questionNotificationText(question: QuestionRequest) {
  const prompt = question.questions.find((item) => item.question.trim())?.question.trim();
  return prompt ? `Question: ${prompt}` : undefined;
}

function partHasVisibleAssistantOutput(part: Part) {
  if (part.type === "text" && part.synthetic) return false;
  if (part.type === "text" && part.ignored) return false;
  const partType = String(part.type);
  if ("text" in part && typeof part.text === "string" && part.text.trim().length > 0) return true;
  return partType === "tool" || partType === "file" || partType === "agent";
}

function retryMessage(error: unknown) {
  return describeOpencodeSessionError(error, "Provider request failed")
    .split("\n")
    .find((line) => line.trim())
    ?.trim()
    .slice(0, 300) || "Provider request failed";
}

function partMarksMeaningfulProgress(part: Part) {
  if (part.type === "retry") return false;
  if (part.type === "text" || part.type === "reasoning") return part.text.trim().length > 0;
  return part.type === "tool" || part.type === "file" || part.type === "agent";
}

function latestActiveSnapshotRetry(snapshot: JuggleWorkSessionSnapshot) {
  if (snapshot.status.type === "idle") return null;
  const lastUserIndex = snapshot.messages.findLastIndex((message) => message.info.role === "user");
  for (let messageIndex = snapshot.messages.length - 1; messageIndex > lastUserIndex; messageIndex -= 1) {
    const message = snapshot.messages[messageIndex];
    // Retry parts remain in history after recovery. Only restore a retry when
    // no subsequent assistant/tool progress supersedes it.
    if (message?.info.role !== "assistant") continue;
    for (const part of [...message.parts].reverse()) {
      if (partMarksMeaningfulProgress(part)) return null;
      if (part.type !== "retry") continue;
      return {
        attempt: part.attempt,
        message: retryMessage(part.error),
        next: null,
        observedAt: part.time.created,
      };
    }
  }
  return null;
}

function clearSessionBuffers(entry: SyncEntry, sessionId: string) {
  entry.deltaFlushBuffer = entry.deltaFlushBuffer.filter(
    (item) => item.sessionId !== sessionId,
  );
  for (const [key, pending] of entry.pendingDeltas) {
    if (pending.sessionId === sessionId) entry.pendingDeltas.delete(key);
  }
  clearResolvedPartRecovery(entry, sessionId);
}

function clearTrackedSession(input: SyncOptions, entry: SyncEntry, sessionId: string) {
  entry.trackedSessionRefs.delete(sessionId);
  const retainedTimer = entry.retainedSessionTimers.get(sessionId);
  if (retainedTimer) clearTimeout(retainedTimer);
  entry.retainedSessionTimers.delete(sessionId);
  clearSessionBuffers(entry, sessionId);
  const queryClient = getReactQueryClient();
  if (!isTrackedByAnotherSync(input, entry, sessionId)) {
    queryClient.removeQueries({ queryKey: todoKey(input.workspaceId, sessionId), exact: true });
    liveTodoRevision.delete(todoRevisionKey(input.workspaceId, sessionId));
    resetTodoSessions.delete(todoRevisionKey(input.workspaceId, sessionId));
  }
  if (entry.refs <= 0 && entry.retainedSessionTimers.size === 0) {
    disposeWorkspaceSync(syncKey(input), entry);
  }
}

function retainSession(input: SyncOptions, entry: SyncEntry, sessionId: string, ttlMs = retainedSessionTtlMs) {
  const existing = entry.retainedSessionTimers.get(sessionId);
  if (existing) clearTimeout(existing);
  entry.retainedSessionTimers.set(sessionId, setTimeout(() => {
    clearTrackedSession(input, entry, sessionId);
  }, ttlMs));
}

function disposeWorkspaceSync(key: string, entry: SyncEntry) {
  if (entry.refs > 0) return;
  if (entry.disposeTimer) {
    clearTimeout(entry.disposeTimer);
    entry.disposeTimer = null;
  }
  for (const timer of entry.retainedSessionTimers.values()) clearTimeout(timer);
  entry.retainedSessionTimers.clear();
  clearSyncBuffers(entry);
  entry.dispose();
  if (syncs.get(key) === entry) syncs.delete(key);
}

function releaseRetainedSessionSoon(input: SyncOptions, entry: SyncEntry, sessionId: string) {
  if (!entry.retainedSessionTimers.has(sessionId)) return;
  retainSession(input, entry, sessionId, idleRetainedSessionTtlMs);
}

function settleTerminalSessionStatus(entry: SyncEntry, workspaceId: string, sessionId: string) {
  const queryClient = getReactQueryClient();
  const tracked = isTrackedSession(entry, sessionId);
  if (tracked) queryClient.setQueryData(statusKey(workspaceId, sessionId), idleStatus);
  for (const listener of entry.sessionStatusListeners) listener({ sessionId, status: idleStatus });
  if (!tracked) return;
  // TIPS: 模型错误和消息级中断都可能没有后续 session.idle，必须在终态事件处主动刷新快照并
  // 缩短保留期，否则缓存里的 busy/retry 会让会话继续显示“停止”按钮。
  void queryClient.invalidateQueries({ queryKey: snapshotKey(workspaceId, sessionId) });
  releaseRetainedSessionSoon(entry.input, entry, sessionId);
}

type PermissionSeed = PermissionRequest | PermissionV2Request;

function isV2PermissionRequest(permission: PermissionSeed): permission is PermissionV2Request {
  return "action" in permission;
}

function legacyPermissionWithReceivedAt(permission: PermissionRequest, receivedAt: number): PendingPermission {
  return {
    ...permission,
    receivedAt,
    interactionRevision: receivedAt,
    protocol: "legacy",
    targetSessionId: permission.sessionID,
    parentSessionId: null,
    rootSessionId: permission.sessionID,
    ancestryPath: [permission.sessionID],
  };
}

export function captureLegacyInteractionSnapshotRevision(): number {
  return legacyInteractionRevision;
}

function v2PermissionKind(action: string): string {
  if (action === "external_directory") return "external_directory";
  if (action.endsWith(".external_directory")) return "external_directory";
  if (action === "file.read") return "read";
  if (action === "file.edit" || action === "file.write") return "edit";
  return action;
}

function v2PermissionWithReceivedAt(permission: PermissionV2Request, receivedAt: number): PendingPermission {
  const metadata: Record<string, unknown> = {
    ...(permission.metadata ?? {}),
    action: permission.action,
  };
  if (permission.save?.length) metadata.save = permission.save.join(", ");
  return {
    id: permission.id,
    sessionID: permission.sessionID,
    permission: v2PermissionKind(permission.action),
    patterns: permission.resources,
    metadata,
    always: permission.save ?? [],
    ...(permission.source ? { tool: { messageID: permission.source.messageID, callID: permission.source.callID } } : {}),
    receivedAt,
    interactionRevision: receivedAt,
    protocol: "v2",
    v2: {
      action: permission.action,
      resources: permission.resources,
      ...(permission.save ? { save: permission.save } : {}),
    },
    targetSessionId: permission.sessionID,
    parentSessionId: null,
    rootSessionId: permission.sessionID,
    ancestryPath: [permission.sessionID],
  };
}

function permissionWithReceivedAt(permission: PermissionSeed, receivedAt: number): PendingPermission {
  return isV2PermissionRequest(permission)
    ? v2PermissionWithReceivedAt(permission, receivedAt)
    : legacyPermissionWithReceivedAt(permission, receivedAt);
}

function questionWithReceivedAt(question: QuestionRequest, receivedAt: number): PendingQuestion {
  return {
    ...question,
    receivedAt,
    interactionRevision: receivedAt,
    protocol: "legacy",
    targetSessionId: question.sessionID,
    parentSessionId: null,
    rootSessionId: question.sessionID,
    ancestryPath: [question.sessionID],
  };
}

function sortPermissions(a: PendingPermission, b: PendingPermission) {
  return a.receivedAt - b.receivedAt || a.id.localeCompare(b.id);
}

function sortQuestions(a: PendingQuestion, b: PendingQuestion) {
  return a.receivedAt - b.receivedAt || a.id.localeCompare(b.id);
}

export function seedPermissionState(
  workspaceId: string,
  sessionId: string,
  permissions: PermissionSeed[],
  options: { snapshotRevision?: number } = {},
) {
  useSessionActivityStore.getState().replaceWaitingRequests(
    workspaceId,
    sessionId,
    "permission",
    permissions.flatMap((permission) => permission.sessionID === sessionId ? [permission.id] : []),
  );
  const queryClient = getReactQueryClient();
  const revision = ++legacyInteractionRevision;
  queryClient.setQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId), (current = []) => {
    const revisionById = new Map(current.map((permission) => [permission.id, permission.interactionRevision]));
    const seeded = permissions.flatMap((permission) =>
      permission.sessionID === sessionId ? [permissionWithReceivedAt(permission, revisionById.get(permission.id) ?? revision)] : [],
    );
    const seededIds = new Set(seeded.map((permission) => permission.id));
    const snapshotRevision = options.snapshotRevision;
    const liveAfterSnapshot =
      typeof snapshotRevision === "number"
        ? current.filter(
            (permission) =>
              permission.sessionID === sessionId &&
              permission.interactionRevision > snapshotRevision &&
              !seededIds.has(permission.id),
          )
        : [];
    return [...seeded, ...liveAfterSnapshot].sort(sortPermissions);
  });
}

export function seedQuestionState(
  workspaceId: string,
  sessionId: string,
  questions: QuestionRequest[],
  options: { snapshotRevision?: number } = {},
) {
  useSessionActivityStore.getState().replaceWaitingRequests(
    workspaceId,
    sessionId,
    "question",
    questions.flatMap((question) => question.sessionID === sessionId ? [question.id] : []),
  );
  const queryClient = getReactQueryClient();
  const revision = ++legacyInteractionRevision;
  queryClient.setQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId), (current = []) => {
    const revisionById = new Map(current.map((question) => [question.id, question.interactionRevision]));
    const seeded = questions.flatMap((question) =>
      question.sessionID === sessionId ? [questionWithReceivedAt(question, revisionById.get(question.id) ?? revision)] : [],
    );
    const seededIds = new Set(seeded.map((question) => question.id));
    const snapshotRevision = options.snapshotRevision;
    const liveAfterSnapshot =
      typeof snapshotRevision === "number"
        ? current.filter(
            (question) =>
              question.sessionID === sessionId &&
              question.interactionRevision > snapshotRevision &&
              !seededIds.has(question.id),
          )
        : [];
    return [...seeded, ...liveAfterSnapshot].sort(sortQuestions);
  });
}

function fileProviderMetadata(part: FilePart) {
  if (part.source) {
    return { opencode: { partId: part.id, source: part.source } };
  }
  return { opencode: { partId: part.id } };
}

function toFileUIPart(part: FilePart): UIMessage["parts"][number] {
  return {
    type: "file",
    url: part.url,
    filename: part.filename,
    mediaType: part.mime,
    providerMetadata: fileProviderMetadata(part),
  };
}

function toFileSourceUIPart(part: FilePart): UIMessage["parts"][number] | null {
  const source = part.source;
  if (!source) return null;

  const sourceId = `${part.id}:source`;
  const providerMetadata = { opencode: { partId: sourceId, sourcePartId: part.id, source } };

  if (source.type === "resource") {
    if (source.uri.startsWith("http://")) {
      return { type: "source-url", sourceId, url: source.uri, title: source.uri, providerMetadata };
    }
    if (source.uri.startsWith("https://")) {
      return { type: "source-url", sourceId, url: source.uri, title: source.uri, providerMetadata };
    }
    return { type: "source-document", sourceId, mediaType: part.mime, title: source.uri, providerMetadata };
  }

  if (source.type === "symbol") {
    return { type: "source-document", sourceId, mediaType: part.mime, title: source.name, filename: source.path, providerMetadata };
  }

  return { type: "source-document", sourceId, mediaType: part.mime, title: source.path, filename: source.path, providerMetadata };
}

function toFileUIParts(part: FilePart): UIMessage["parts"] {
  const sourcePart = toFileSourceUIPart(part);
  if (sourcePart) return [toFileUIPart(part), sourcePart];
  return [toFileUIPart(part)];
}

function toUIPart(part: Part): UIMessage["parts"][number] | null {
  if (part.type === "text") {
    if (part.synthetic || part.ignored) return officePluginDisplayPart(part);
    const officeSelection = officeSelectionDisplay(part.metadata);
    return {
      type: "text",
      text: part.text,
      state: "done",
      providerMetadata: { opencode: { partId: part.id, ...(officeSelection ? { officeSelection } : {}), ...(typeof (part.metadata as { cloudDocSourceText?: unknown } | undefined)?.cloudDocSourceText === "string" ? { cloudDocSourceText: (part.metadata as { cloudDocSourceText: string }).cloudDocSourceText } : {}) } },
    };
  }
  if (part.type === "reasoning") {
    return {
      type: "reasoning",
      text: part.text,
      state: "done",
      providerMetadata: { opencode: { partId: part.id } },
    };
  }
  if (part.type === "file") {
    return toFileUIPart(part);
  }
  if (part.type === "tool") {
    if (part.tool === STRUCTURED_OUTPUT_TOOL) {
      return parseStructuredOutputUIPart(part);
    }
    return parseDynamicToolUIPart(part);
  }
  if (part.type === "agent") {
    return {
      type: "text",
      text: part.name ? `@${part.name}` : "@agent",
      state: "done",
      providerMetadata: { opencode: { partId: part.id } },
    };
  }
  if (part.type === "step-start") return toStepStartUIPart(part.id);
  if (part.type === "compaction") {
    // A CompactionPart marks the context boundary that the engine will use;
    // it is not proof that summarization has finished. Completion is rendered
    // from session.next.compaction.ended or completed summary-message metadata.
    return null;
  }
  return null;
}

function toUIParts(part: Part): UIMessage["parts"] {
  if (part.type === "file") return toFileUIParts(part);
  const mapped = toUIPart(part);
  if (!mapped) return [];
  if (part.type === "tool" && part.tool === STRUCTURED_OUTPUT_TOOL) return [mapped];
  if (part.type === "tool" && part.state.status === "completed" && part.state.attachments) {
    return [mapped, ...visibleToolAttachments(part).flatMap(toFileUIParts)];
  }
  return [mapped];
}

function upsertMessage(messages: UIMessage[], next: UIMessage) {
  const index = messages.findIndex((message) => message.id === next.id);
  if (index === -1) return [...messages, next];
  return messages.map((message, messageIndex) =>
    messageIndex === index
      ? {
          ...message,
          ...next,
          metadata: message.metadata || next.metadata
            ? {
                ...(message.metadata ?? {}),
                ...(next.metadata ?? {}),
                opencode: {
                  ...((message.metadata as { opencode?: Record<string, unknown> } | undefined)?.opencode ?? {}),
                  ...((next.metadata as { opencode?: Record<string, unknown> } | undefined)?.opencode ?? {}),
                },
              }
            : undefined,
          parts: next.parts.length > 0 ? next.parts : message.parts,
        }
      : message,
  );
}

/**
 * When a message.part.updated or message.part.delta event arrives for a
 * messageID we haven't seen a message.updated for yet, we have to stub the
 * message so the part has somewhere to live. The stub's role used to be
 * hard-coded to "assistant", which meant that if part events beat the
 * message.updated event for a *user* turn (a common race during
 * promptAsync), that user message flashed as an assistant-styled block
 * until the real role arrived a tick later.
 *
 * Assistant-only part kinds provide a definitive role. For ambiguous text or
 * file parts, infer from the conversation until message.updated supplies the
 * authoritative role. If the transcript is empty the first ambiguous message
 * is the user's.
 */
function inferStubRole(
  messages: UIMessage[],
  part?: UIMessage["parts"][number],
): UIMessage["role"] {
  if (part?.type === "text" && (part.providerMetadata?.opencode?.officePlugin || part.providerMetadata?.opencode?.motionPlugin)) return "user";
  // Reasoning, tool calls, and step boundaries can only belong to assistant
  // output. Multi-step tool runs legitimately create consecutive assistant
  // messages, so the generic user/assistant alternation heuristic is wrong
  // for these parts.
  if (part && (part.type === "reasoning" || isToolUIPart(part) || part.type === "step-start")) {
    return "assistant";
  }
  const lastMessage = messages[messages.length - 1];
  if (!lastMessage) return "user";
  if (lastMessage.role === "user") return "assistant";
  if (lastMessage.role === "assistant") return "user";
  return "assistant";
}

function upsertPart(messages: UIMessage[], messageId: string, partId: string, next: UIMessage["parts"][number]) {
  const toolCallId = "toolCallId" in next ? next.toolCallId : undefined;
  const matches = (part: UIMessage["parts"][number]) => getPartMetadataId(part) === partId
    || ("toolCallId" in part && (part.toolCallId === partId || part.toolCallId === toolCallId));
  return messages.map((message) => {
    if (message.id !== messageId) return message;
    const index = message.parts.findIndex(matches);
    if (index === -1) {
      return { ...message, parts: [...message.parts, next] };
    }
    const parts = message.parts.filter((part, partIndex) => partIndex <= index || !matches(part));
    parts[index] = next;
    return { ...message, parts };
  });
}

function appendDelta(target: UIMessage, partId: string, delta: string, reasoning: boolean): UIMessage {
  const lastPart = target.parts[target.parts.length - 1];

  let partIndex = -1;
  for (let i = 0; i < target.parts.length; i++) {
    const part = target.parts[i]!;
    const id = getPartMetadataId(part);
    if (reasoning && part.type === "reasoning") {
      if (id === partId || (!id && part === lastPart)) {
        partIndex = i;
        break;
      }
    } else if (!reasoning && part.type === "text") {
      if (id === partId || (!id && part === lastPart)) {
        partIndex = i;
        break;
      }
    }
  }

  let nextParts: UIMessage["parts"];
  if (partIndex === -1) {
    // No existing matching part — append a fresh one so the delta is not lost.
    const newPart: UIMessage["parts"][number] = reasoning
      ? {
          type: "reasoning",
          text: delta,
          state: "streaming" as const,
          providerMetadata: { opencode: { partId } },
        }
      : {
          type: "text",
          text: delta,
          state: "streaming" as const,
          providerMetadata: { opencode: { partId } },
        };
    nextParts = target.parts.slice();
    nextParts.push(newPart);
  } else {
    const existing = target.parts[partIndex]!;
    nextParts = target.parts.slice();
    if (existing.type === "text") {
      nextParts[partIndex] = {
        ...existing,
        text: `${existing.text}${delta}`,
        state: "streaming",
      };
    } else if (existing.type === "reasoning") {
      nextParts[partIndex] = {
        ...existing,
        text: `${existing.text}${delta}`,
        state: "streaming",
      };
    }
  }

  return { ...target, parts: nextParts };
}

export function coalescePendingDeltas(items: PendingDelta[]) {
  if (items.length < 2) return items;

  const ordered: PendingDelta[] = [];
  const byKey = new Map<string, PendingDelta>();
  for (const item of items) {
    const key = `${item.sessionId}\u0000${item.messageId}\u0000${item.partId}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.delta += item.delta;
      existing.reasoning = existing.reasoning || item.reasoning;
      continue;
    }

    const next = { ...item };
    byKey.set(key, next);
    ordered.push(next);
  }
  return ordered;
}

/** 意味着工作区文件已落盘改动的引擎事件，「变更」面板据此重取，无需轮询 */
const FILE_CHANGE_EVENT_TYPES = new Set(["session.diff", "file.edited", "file.watcher.updated"]);

const fileChangeListeners = new Map<string, Set<() => void>>();

/**
 * 订阅某个工作区的文件改动事件
 *
 * TIPS: 引擎事件流由本模块统一维护，「文件」面板不在 kernel 的 GlobalSDKProvider
 * 作用域内，拿不到那条总线，只能从这里转发。
 *
 * @param workspaceId 工作区 id
 * @param listener 改动回调
 * @returns 取消订阅的函数
 */
export function subscribeWorkspaceFileChanges(workspaceId: string, listener: () => void) {
  let bucket = fileChangeListeners.get(workspaceId);

  if (!bucket) {
    bucket = new Set();
    fileChangeListeners.set(workspaceId, bucket);
  }

  bucket.add(listener);

  return () => {
    const current = fileChangeListeners.get(workspaceId);

    if (!current) return;

    current.delete(listener);

    if (current.size === 0) fileChangeListeners.delete(workspaceId);
  };
}

function applyEvent(entry: SyncEntry, workspaceId: string, event: OpencodeEvent) {
  // 工作流的交互由运行详情处理，避免重复弹出普通对话的授权通知。
  const data = event.properties as { sessionID?: string; info?: { id?: string; metadata?: { juggleworkWorkflow?: boolean } } } | undefined;
  if (event.type === "session.created" || event.type === "session.updated" || event.type === "session.deleted") {
    const sessionId = data?.sessionID ?? data?.info?.id;
    if (sessionId && data?.info?.metadata?.juggleworkWorkflow) (entry.workflowSessions ??= new Set()).add(sessionId);
    if (sessionId && event.type === "session.deleted") entry.workflowSessions?.delete(sessionId);
  }
  if (data?.sessionID && entry.workflowSessions?.has(data.sessionID) && /^(permission|question)\./.test(event.type)) return;
  const queryClient = getReactQueryClient();
  const input = entry.input;
  // TIPS: 会话实时事实推进版本；todo独立保护，其他会话的事件不能使本次快照失效。
  if (/^(?:message\.|permission\.|question\.|session\.(?:status|idle|error|compaction|compacted|next\.))/.test(event.type)) {
    const properties = event.properties as { sessionID?: string; info?: { sessionID?: string }; part?: { sessionID?: string } } | undefined;
    const id = properties?.sessionID ?? properties?.info?.sessionID ?? properties?.part?.sessionID;
    if (id) {
      const key = todoRevisionKey(workspaceId, id);
      liveSessionRevision.set(key, ++sessionRevision);
      if (event.type === "message.removed") sessionHistoryRevision.set(key, sessionRevision);
    }
  }

  if (FILE_CHANGE_EVENT_TYPES.has(event.type)) {
    for (const listener of fileChangeListeners.get(workspaceId) ?? []) listener();
    return;
  }

  if (event.type === "session.created") {
    const session = getSessionCreatedInfo(event);
    if (!session) return;
    seedWorkspaceSessionAncestry(workspaceId, [session]);
    for (const listener of entry.sessionCreatedListeners) listener(session);
    return;
  }

  if (event.type === "session.updated") {
    const update = getSessionUpdatedInfo(event);
    if (!update || (update.info.metadata as { juggleworkWorkflow?: boolean } | undefined)?.juggleworkWorkflow) return;
    if (typeof update.info.title === "string") {
      const revision = ++sessionRevision;
      liveSessionTitles.set(todoRevisionKey(workspaceId, update.sessionId), { revision, title: update.info.title });
    }
    const cachedSnapshot = queryClient.getQueryData<JuggleWorkSessionSnapshot>(snapshotKey(workspaceId, update.sessionId));
    const nextRevert = (update.info as { revert?: JuggleWorkSessionSnapshot["session"]["revert"] }).revert;
    // Full Session.Info events omit optional fields after they are cleared;
    // title-only metadata notifications must leave those fields untouched.
    const hasRevert = Object.prototype.hasOwnProperty.call(update.info, "revert") ||
      (typeof update.info.directory === "string" && typeof update.info.time === "object" && update.info.time !== null);
    if (hasRevert && cachedSnapshot?.session.revert?.messageID !== nextRevert?.messageID) {
      const key = todoRevisionKey(workspaceId, update.sessionId);
      liveSessionRevision.set(key, ++sessionRevision);
      sessionHistoryRevision.set(key, sessionRevision);
      void queryClient.cancelQueries({ queryKey: sessionHistoryKey(workspaceId, update.sessionId), exact: true });
      if (nextRevert?.messageID) {
        queryClient.setQueryData<SessionHistoryData>(
          sessionHistoryKey(workspaceId, update.sessionId),
          (current) => applyRevertToSessionHistory(current, nextRevert.messageID),
        );
      } else {
        queryClient.removeQueries({ queryKey: sessionHistoryKey(workspaceId, update.sessionId), exact: true });
      }
    }
    if (Object.prototype.hasOwnProperty.call(update.info, "parentID")) {
      seedWorkspaceSessionAncestry(workspaceId, [{
        id: update.sessionId,
        parentID: typeof update.info.parentID === "string" ? update.info.parentID : undefined,
      } as Session]);
    }
    // Keep the cached snapshot's revert cursor in sync with the server. The
    // renderer derives the visible transcript from this cursor, so a revert
    // (or its cleanup on the next prompt) must reach the snapshot cache or
    // the transcript stays frozen on stale history.
    queryClient.setQueryData<JuggleWorkSessionSnapshot>(
      snapshotKey(workspaceId, update.sessionId),
      (current) => {
        if (!current) return current;
        return inheritSessionSnapshotRevision(workspaceId, current, {
          ...current,
          session: { ...current.session, ...update.info, ...(hasRevert ? { revert: nextRevert } : {}), id: update.sessionId },
        });
      },
    );
    for (const listener of entry.sessionUpdatedListeners) listener(update);
    return;
  }

  if (event.type === "session.deleted") {
    const props = (event.properties ?? {}) as { sessionID?: string; info?: { id?: string } };
    const sessionId = props.sessionID ?? props.info?.id ?? "";
    if (sessionId) {
      const endpoint = input.promptSuggestionsEndpoint ?? input.interactionClient?.baseUrl ?? input.baseUrl;
      if (endpoint) promptSuggestionsStore.removeSession(endpoint, workspaceId, sessionId);
      clearSessionBuffers(entry, sessionId);
      // The session is gone server-side; its continuation tombstones can no
      // longer be observed by any snapshot and would only suppress a
      // legitimately reused id in a future session lifecycle.
      clearContinuationSuppression(workspaceId, sessionId);
      liveSessionTitles.delete(todoRevisionKey(workspaceId, sessionId));
      entry.pendingCompactionModes.delete(sessionId);
      removeWorkspaceSessionAncestry(workspaceId, sessionId);
      queryClient.removeQueries({ queryKey: sessionHistoryKey(workspaceId, sessionId), exact: true });
    }
    if (sessionId) {
      for (const listener of entry.sessionDeletedListeners) listener(sessionId);
    }
    return;
  }

  if (event.type === "session.error") {
    const sessionId = sessionIdFromProperties(event.properties);
    if (sessionId) {
      const sessionError = sessionErrorFromProperties(event.properties);
      if (isMessageAbortedError(sessionError)) {
        useSessionActivityStore.getState().setRunStatus(workspaceId, sessionId, idleStatus);
        if (isTrackedSession(entry, sessionId)) {
          queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
            const latestUserIndex = current.findLastIndex((message) => message.role === "user");
            const latestAssistantIndex = current.findLastIndex((message) =>
              message.role === "assistant" && !message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX),
            );
            if (latestAssistantIndex <= latestUserIndex) return current;
            return current.map((message, index) => {
              if (index !== latestAssistantIndex) return message;
              const metadata = message.metadata && typeof message.metadata === "object" ? message.metadata : {};
              const opencode = "opencode" in metadata && metadata.opencode && typeof metadata.opencode === "object"
                ? metadata.opencode
                : {};
              return {
                ...message,
                metadata: { ...metadata, opencode: { ...opencode, stopped: true, completed: Date.now() } },
              };
            });
          });
        }
        settleTerminalSessionStatus(entry, workspaceId, sessionId);
        return;
      }
      const gatewayCredentialRepair = gatewayCredentialRepairRequestFromError({
        workspaceId,
        sessionId,
        error: sessionError,
      });
      if (gatewayCredentialRepair) {
        requestGatewayCredentialRepair(gatewayCredentialRepair);
      }
      const errorText = describeOpencodeSessionError(sessionError);
      const runStartedAt = takeTaskRunStart(sessionId);
      if (runStartedAt !== null) {
        captureAnalyticsEvent("task_run_errored", {
          duration_ms: Date.now() - runStartedAt,
        });
        trackTaskFailed(sessionId, Date.now() - runStartedAt);
      }
      notifyDesktopEvent({ type: "task.failed", sessionId, errorText });
      useSessionActivityStore.getState().setError(workspaceId, sessionId, errorText);
      // This event has no assistant/parent ID. The session-level notice
      // covers the gap until message.updated or a snapshot can place it.
      settleTerminalSessionStatus(entry, workspaceId, sessionId);
    }
    return;
  }

  if (event.type === "session.next.compaction.started") {
    const compaction = compactionEventProperties(event.properties);
    if (!compaction) return;
    useSessionActivityStore.getState().setCompacting(workspaceId, compaction.sessionId, true);
    if (compaction.messageId && isTrackedSession(entry, compaction.sessionId)) {
      const pendingMode = entry.pendingCompactionModes.get(compaction.sessionId);
      queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, compaction.sessionId), (current = []) =>
        upsertSessionCompactionMessage(current, {
          messageId: compaction.messageId!,
          mode: compaction.mode === "unknown" ? pendingMode ?? "unknown" : compaction.mode,
          running: true,
          startedAt: compaction.timestamp,
        }),
      );
    }
    return;
  }

  if (event.type === "session.next.compaction.ended") {
    const compaction = compactionEventProperties(event.properties);
    if (!compaction) return;
    useSessionActivityStore.getState().setCompacting(workspaceId, compaction.sessionId, false);
    if (isTrackedSession(entry, compaction.sessionId)) {
      queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, compaction.sessionId), (current = []) => {
        if (compaction.messageId) {
          return upsertSessionCompactionMessage(current, {
            messageId: compaction.messageId,
            mode: compaction.mode,
            running: false,
            finishedAt: compaction.timestamp,
          });
        }
        return completeRunningSessionCompactions(current, compaction.timestamp);
      });
    }
    return;
  }

  if (event.type === "session.compacted") {
    const sessionId = sessionIdFromProperties(event.properties);
    if (!sessionId) return;
    useSessionActivityStore.getState().setCompacting(workspaceId, sessionId, false);
    if (isTrackedSession(entry, sessionId)) {
      queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) =>
        completeRunningSessionCompactions(current, Date.now()),
      );
    }
    return;
  }

  if (event.type === "session.status") {
    const props = (event.properties ?? {}) as { sessionID?: string; status?: SessionStatus };
    if (!props.sessionID || !props.status) return;
    useSessionActivityStore.getState().setRunStatus(workspaceId, props.sessionID, props.status);
    const tracked = isTrackedSession(entry, props.sessionID);
    if (tracked) {
      queryClient.setQueryData(statusKey(workspaceId, props.sessionID), props.status);
      if (isLiveStatus(props.status)) {
        // A provider/SSE interruption can recover. Once authoritative live
        // activity resumes, remove the provisional interruption receipt.
        queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, props.sessionID), (current = []) =>
          current.filter((message) => !message.id.startsWith(SYNTHETIC_RUN_DIAGNOSTIC_MESSAGE_PREFIX)),
        );
      }
    }
    for (const listener of entry.sessionStatusListeners) listener({ sessionId: props.sessionID, status: props.status });
    if (input && tracked && !isLiveStatus(props.status)) {
      void queryClient.invalidateQueries({ queryKey: snapshotKey(workspaceId, props.sessionID) });
      releaseRetainedSessionSoon(input, entry, props.sessionID);
    }
    return;
  }

  if (event.type === "session.next.retried") {
    const props = (event.properties ?? {}) as {
      timestamp?: number;
      sessionID?: string;
      attempt?: number;
      error?: unknown;
    };
    if (!props.sessionID || typeof props.attempt !== "number") return;
    const activityStore = useSessionActivityStore.getState();
    if (!activityStore.recordsByWorkspaceId[workspaceId]?.[props.sessionID]?.runActive) {
      activityStore.setRunStatus(workspaceId, props.sessionID, { type: "busy" });
    }
    activityStore.setProviderRetry(workspaceId, props.sessionID, {
      attempt: props.attempt,
      message: retryMessage(props.error),
      next: null,
      observedAt: typeof props.timestamp === "number" ? props.timestamp : Date.now(),
    });
    return;
  }

  if (event.type === "todo.updated") {
    const props = (event.properties ?? {}) as { sessionID?: string; todos?: Todo[] };
    if (!props.sessionID || !props.todos) return;
    if (!isTrackedSession(entry, props.sessionID)) return;
    liveTodoRevision.set(todoRevisionKey(workspaceId, props.sessionID), ++todoRevision);
    resetTodoSessions.delete(todoRevisionKey(workspaceId, props.sessionID));
    queryClient.setQueryData(todoKey(workspaceId, props.sessionID), props.todos);
    return;
  }

  if (event.type === "permission.asked") {
    const permission = event.properties as PermissionRequest;
    if (!permission?.id || !permission.sessionID) return;
    if (!upsertLivePermission(workspaceId, permission)) return;
    notifyDesktopEvent({
      type: "permission.asked",
      sessionId: permission.sessionID,
      detail: permissionNotificationDetail(permission),
    });
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, permission.sessionID, "permission", permission.id, true);
    return;
  }

  if (event.type === "permission.v2.asked") {
    const permission = event.properties as PermissionV2Request;
    if (!permission?.id || !permission.sessionID) return;
    if (!upsertLivePermission(workspaceId, permission)) return;
    notifyDesktopEvent({
      type: "permission.asked",
      sessionId: permission.sessionID,
      detail: permissionNotificationDetail(permission),
    });
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, permission.sessionID, "permission", permission.id, true);
    return;
  }

  if (event.type === "permission.replied" || event.type === "permission.v2.replied") {
    const props = (event.properties ?? {}) as { sessionID?: string; requestID?: string };
    if (!props.sessionID || !props.requestID) return;
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, props.sessionID, "permission", props.requestID, false);
    resolveLiveInteraction(workspaceId, "permission", props.sessionID, props.requestID);
    return;
  }

  if (event.type === "question.asked" || event.type === "question.v2.asked") {
    const question = event.properties as QuestionRequest;
    if (!question?.id || !question.sessionID) return;
    if (!upsertLiveQuestion(workspaceId, {
      ...question,
      protocol: event.type === "question.v2.asked" ? "v2" : "legacy",
    })) return;
    notifyDesktopEvent({
      type: "question.asked",
      sessionId: question.sessionID,
      question: questionNotificationText(question),
    });
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, question.sessionID, "question", question.id, true);
    return;
  }

  if (
    event.type === "question.replied" ||
    event.type === "question.rejected" ||
    event.type === "question.v2.replied" ||
    event.type === "question.v2.rejected"
  ) {
    const props = (event.properties ?? {}) as { sessionID?: string; requestID?: string };
    if (!props.sessionID || !props.requestID) return;
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, props.sessionID, "question", props.requestID, false);
    resolveLiveInteraction(workspaceId, "question", props.sessionID, props.requestID);
    return;
  }

  if (event.type === "message.updated") {
    const props = (event.properties ?? {}) as {
      info?: { id?: string; role?: UIMessage["role"] | string; model?: unknown; sessionID?: string; parentID?: string; finish?: string; summary?: boolean | { diffs?: unknown[] }; error?: unknown; time?: { created?: number; completed?: number } };
    };
    const info = props.info;
    if (!info?.id || !info.sessionID || (info.role !== "user" && info.role !== "assistant" && info.role !== "system")) {
      return;
    }
    if (isSuppressedContinuationMessage(workspaceId, info.sessionID, info.id)) return;
    const messageActivityStore = useSessionActivityStore.getState();
    messageActivityStore.markMessageRole(workspaceId, info.sessionID, info.id, info.role);
    if (info.role === "assistant") {
      // TIPS: 带 error 的助手消息就是这次运行的终点。中断（MessageAbortedError）只写在消息上，
      // 引擎不一定再发 session.error，session.idle 也可能因为 SSE 重连而丢；不在这里收口，
      // 侧栏（尤其工作区折叠后行尾的 loading）会一直转。
      if (info.error) {
        messageActivityStore.setRunStatus(workspaceId, info.sessionID, idleStatus);
        settleTerminalSessionStatus(entry, workspaceId, info.sessionID);
      }
      else if (info.summary === true && typeof info.time?.completed === "number") {
        messageActivityStore.setCompacting(workspaceId, info.sessionID, false);
      } else messageActivityStore.markRuntimeEvent(workspaceId, info.sessionID);
    }
    if (!isTrackedSession(entry, info.sessionID)) return;
    const stopped = info.role === "assistant" && isMessageAbortedError(info.error);
    const created = info.time?.created;
    const completed = info.time?.completed ?? (stopped ? Date.now() : undefined);
    const timingMetadata = {
      ...(info.role === "user" && info.model ? { model: info.model } : {}),
      ...(info.role === "user" && typeof info.summary === "object" && info.summary?.diffs ? { fileDiffs: info.summary.diffs } : {}),
      ...(typeof created === "number" ? { created } : {}),
      ...(typeof completed === "number" ? { completed } : {}),
      ...(info.role === "assistant" && typeof info.finish === "string" ? { finish: info.finish } : {}),
      ...(info.role === "assistant" && info.summary === true ? { summary: true } : {}),
      ...(stopped ? { stopped: true } : {}),
    };
    const next = {
      id: info.id,
      role: info.role,
      ...(Object.keys(timingMetadata).length > 0 ? { metadata: { opencode: timingMetadata } } : {}),
      parts: [],
    } satisfies UIMessage;
    const messageId = info.id;
    const pendingCompactionMode = info.summary === true
      ? entry.pendingCompactionModes.get(info.sessionID)
      : undefined;
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, info.sessionID), (current = []) => {
      const updated = upsertMessage(current, next);
      if (info.role === "assistant" && info.error && !stopped) {
        const error = createSessionErrorUIMessage(messageId, describeOpencodeSessionError(info.error), {
          created, completed, parentID: info.parentID,
        });
        const messages = updated.filter((message) => message.id !== error.id);
        const assistantIndex = messages.findIndex((message) => message.id === messageId);
        messages.splice(assistantIndex + 1, 0, error);
        return messages;
      }
      if (info.role !== "assistant" || info.summary !== true) {
        return updated;
      }
      const previous = updated.find((message) => message.id === messageId);
      const previousCompaction = previous ? getSessionCompactionFromMessage(previous) : null;
      return upsertSessionCompactionMessage(updated, {
        messageId,
        mode: pendingCompactionMode ?? previousCompaction?.mode ?? "unknown",
        running: typeof completed !== "number",
        startedAt: created,
        finishedAt: typeof completed === "number" ? completed : null,
      });
    });
    if (pendingCompactionMode) entry.pendingCompactionModes.delete(info.sessionID);
    return;
  }

  if (event.type === "message.removed") {
    // Revert cleanup (and explicit message deletion) removes messages
    // server-side; drop them from both the live transcript cache and the
    // cached snapshot so they can't be resurrected by later merges. The
    // continuation tombstone is deliberately kept: a delayed or replayed
    // message.updated for a suppressed continuation must not recreate the
    // empty shell. Tombstones clear with session.deleted instead.
    const props = (event.properties ?? {}) as { sessionID?: string; messageID?: string };
    if (!props.sessionID || !props.messageID) return;
    const messageId = props.messageID;
    const errorId = sessionErrorMessageId(messageId);
    dropContinuationRuntimeState(entry, props.sessionID, props.messageID);
    if (!isTrackedSession(entry, props.sessionID)) return;
    void queryClient.cancelQueries({ queryKey: sessionHistoryKey(workspaceId, props.sessionID), exact: true });
    queryClient.setQueryData<SessionHistoryData>(
      sessionHistoryKey(workspaceId, props.sessionID),
      (current) => removeMessageFromSessionHistory(current, props.messageID!),
    );
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, props.sessionID), (current = []) =>
      current.filter((message) => message.id !== messageId && message.id !== errorId),
    );
    queryClient.setQueryData<JuggleWorkSessionSnapshot>(
      snapshotKey(workspaceId, props.sessionID),
      (current) => {
        if (!current) return current;
        return inheritSessionSnapshotRevision(workspaceId, current, { ...current, messages: current.messages.filter((message) => message.info.id !== props.messageID) });
      },
    );
    return;
  }

  if (event.type === "message.part.updated") {
    const props = (event.properties ?? {}) as { part?: Part };
    const part = props.part;
    if (!part?.sessionID || !part.messageID) return;
    const activityStore = useSessionActivityStore.getState();
    activityStore.markRuntimeEvent(workspaceId, part.sessionID);
    // A finished goal tool call changed server goal state; refresh the card now.
    if (part.type === "tool" && isGoalToolName(part.tool) && (part.state?.status === "completed" || part.state?.status === "error")) {
      void queryClient.invalidateQueries({ queryKey: sessionGoalQueryKey(workspaceId, part.sessionID) });
    }
    if (part.type === "compaction") {
      const boundaryMode: SessionCompactionMode = part.auto ? "auto" : "manual";
      entry.pendingCompactionModes.set(part.sessionID, boundaryMode);
      if (isTrackedSession(entry, part.sessionID)) {
        let removedBoundaryShell = false;
        queryClient.setQueryData<UIMessage[]>(
          transcriptKey(workspaceId, part.sessionID),
          (current = []) => {
            const boundaryMessage = current.find((message) => message.id === part.messageID);
            removedBoundaryShell = boundaryMessage?.parts.length === 0;
            const withoutBoundary = removedBoundaryShell
              ? current.filter((message) => message.id !== part.messageID)
              : current;
            const runningUnknown = withoutBoundary.findLast((message) => {
              const compaction = getSessionCompactionFromMessage(message);
              return compaction?.running === true && compaction.mode === "unknown";
            });
            const runningCompaction = runningUnknown
              ? getSessionCompactionFromMessage(runningUnknown)
              : null;
            if (!runningUnknown || !runningCompaction) return withoutBoundary;
            return upsertSessionCompactionMessage(withoutBoundary, {
              messageId: runningUnknown.id,
              mode: boundaryMode,
              running: true,
              startedAt: runningCompaction.startedAt,
            });
          },
        );
        if (removedBoundaryShell) {
          activityStore.removeMessageRole(workspaceId, part.sessionID, part.messageID);
        }
      }
      return;
    }
    if (isCompactionContinuePart(part) || isGoalContinuationPart(part)) {
      // OpenCode resumes an automatic compaction by injecting a synthetic
      // user prompt. It is engine control flow, not a new user turn. Drop
      // any buffered streaming state first so a late flush cannot resurrect
      // the message, then remove a shell already inserted by
      // message.updated.
      dropContinuationRuntimeState(entry, part.sessionID, part.messageID);
      const liveMessage = isTrackedSession(entry, part.sessionID)
        ? queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, part.sessionID))
            ?.find((message) => message.id === part.messageID)
        : undefined;
      if (liveMessage && liveMessage.parts.length > 0) {
        // The marker shares a message with real visible content. Keep the
        // message (mirroring the snapshot adapter) and leave its lifecycle
        // unsuppressed; the synthetic part itself is never mapped, so this
        // branch inserts nothing for it.
        return;
      }
      // Tombstone the id so neither a later message.updated, a late part
      // event, nor a stale snapshot can recreate the empty shell.
      suppressContinuationMessage(workspaceId, part.sessionID, part.messageID);
      if (liveMessage) {
        queryClient.setQueryData<UIMessage[]>(
          transcriptKey(workspaceId, part.sessionID),
          (current = []) => current.filter((message) => message.id !== part.messageID),
        );
        // message.updated marked this shell as a user turn before the marker
        // arrived; undo the role so it cannot pollute stub-role inference or
        // assistant-output gating for reused ids.
        useSessionActivityStore.getState().removeMessageRole(workspaceId, part.sessionID, part.messageID);
      }
      return;
    }
    if (part.type === "retry") {
      if (!activityStore.recordsByWorkspaceId[workspaceId]?.[part.sessionID]?.runActive) {
        activityStore.setRunStatus(workspaceId, part.sessionID, { type: "busy" });
      }
      activityStore.setProviderRetry(workspaceId, part.sessionID, {
        attempt: part.attempt,
        message: retryMessage(part.error),
        next: null,
        observedAt: part.time.created,
      });
    } else if (partMarksMeaningfulProgress(part)) {
      activityStore.markProgress(workspaceId, part.sessionID);
    }
    if (partHasVisibleAssistantOutput(part)) {
      activityStore.markAssistantOutput(workspaceId, part.sessionID, part.messageID);
    }
    if (!isTrackedSession(entry, part.sessionID)) return;
    if (isSuppressedContinuationMessage(workspaceId, part.sessionID, part.messageID)) {
      // A tombstoned continuation message must not re-enter the transcript
      // through part events. If real visible content shows up on it (the
      // marker part arrived first), stop suppressing so the message and its
      // content survive — mirroring the snapshot adapter's rule of keeping
      // messages that carry visible parts.
      if (toUIParts(part).length > 0) {
        unsuppressContinuationMessage(workspaceId, part.sessionID, part.messageID);
      } else {
        return;
      }
    }
    const [mapped, ...attachments] = toUIParts(part);
    if (!mapped) return;
    const pendingKey = pendingDeltaKey(part.sessionID, part.messageID, part.id);
    const pending = entry.pendingDeltas.get(pendingKey);
    const queuedText = entry.deltaFlushBuffer.filter((item) =>
      item.sessionId === part.sessionID && item.messageId === part.messageID && item.partId === part.id,
    ).map((item) => item.delta).join("");
    const livePart = queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, part.sessionID))
      ?.find((message) => message.id === part.messageID)?.parts.find((item) => getPartMetadataId(item) === part.id);
    const liveText = livePart?.type === "text" || livePart?.type === "reasoning" ? livePart.text : "";
    const terminal = (part.type === "text" || part.type === "reasoning") && typeof part.time?.end === "number";
    // Already committed live text cannot outvote a cumulative declaration: it
    // may contain a delta also included in an earlier snapshot. Only use it as
    // the base for actual, still-uncommitted rAF bytes.
    const bufferedText = pending?.overflow || pending?.recoveryOnly ? ""
      : pending ? pending.text + queuedText : queuedText ? liveText + queuedText : "";
    // Seed the new part with deltas from both the deferred and rAF buffers.
    // We cannot trust the delta field because opencode emits `field: "text"` for
    // both text and reasoning streams. The part's actual kind
    // (`mapped.type`) is the source of truth.
    //
    // Do not concatenate two cumulative views. Only extend an unfinished
    // declaration when actual buffered bytes are ahead of it. A terminal
    // declaration supersedes all buffers; if mapped wins, keep its done state.
    const seededPart =
      !terminal && (mapped.type === "text" || mapped.type === "reasoning") && bufferedText.length > mapped.text.length
        ? {
            ...mapped,
            text: bufferedText,
            state: "streaming" as const,
          }
        : mapped;
    // The queued bytes are now reconciled with the cumulative declaration.
    // Without this, the rAF flush would re-append them on top of the
    // cumulative text we just wrote, duplicating bytes mid-stream.
    if (entry.deltaFlushBuffer.length > 0) {
      entry.deltaFlushBuffer = entry.deltaFlushBuffer.filter(
        (item) => item.sessionId !== part.sessionID || item.messageId !== part.messageID || item.partId !== part.id,
      );
    }
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, part.sessionID), (current = []) => {
      const compaction = getSessionCompactionFromPart(seededPart);
      if (compaction) {
        return upsertSessionCompactionMessage(current, {
          messageId: part.messageID,
          partId: part.id,
          mode: compaction.mode,
          running: compaction.running,
          startedAt: compaction.startedAt,
          finishedAt: compaction.finishedAt,
        });
      }
      // If we already have this message, keep its role; otherwise infer
      // from the alternation pattern. Only the newly-stubbed case needs
      // the inference — upsertMessage preserves existing role when the
      // stub's role matches what we'd write anyway, and any subsequent
      // message.updated will overwrite both.
      const existing = current.find((m) => m.id === part.messageID);
      const role = existing?.role ?? inferStubRole(current, seededPart);
      const withMessage = upsertMessage(current, { id: part.messageID, role, parts: [] });
      const seededPartId = getPartMetadataId(seededPart) ?? part.id;
      let next = upsertPart(withMessage, part.messageID, seededPartId, seededPart);
      for (const attachment of attachments) {
        const attachmentId = getPartMetadataId(attachment);
        if (attachmentId) next = upsertPart(next, part.messageID, attachmentId, attachment);
      }
      return next;
    });
    entry.pendingDeltas.delete(pendingKey);
    clearResolvedPartRecovery(entry, part.sessionID);
    return;
  }

  if (event.type === "message.part.delta") {
    const props = (event.properties ?? {}) as {
      sessionID?: string;
      messageID?: string;
      partID?: string;
      field?: string;
      delta?: string;
    };
    if (!props.sessionID || !props.messageID || !props.partID || !props.delta) return;
    useSessionActivityStore.getState().markProgress(workspaceId, props.sessionID);
    useSessionActivityStore.getState().markAssistantOutput(workspaceId, props.sessionID, props.messageID, { allowUnknownMessageRole: true });
    if (!isTrackedSession(entry, props.sessionID)) return;
    // Note: we do NOT trust `props.field` to disambiguate reasoning vs
    // text. Opencode emits `field: "text"` for both kinds; the actual
    // distinction lives on the part's `type`, which we only see via
    // `message.part.updated`. The flusher resolves the kind at apply
    // time, falling back to `pendingDeltas` if the part hasn't been
    // declared yet.
    entry.deltaFlushBuffer.push({
      sessionId: props.sessionID!,
      messageId: props.messageID!,
      partId: props.partID!,
      reasoning: false,
      delta: props.delta!,
    });
    scheduleDeltaFlush(entry, workspaceId);
    return;
  }

  if (event.type === "session.idle") {
    const props = (event.properties ?? {}) as { sessionID?: string };
    if (!props.sessionID) return;
    // Only emits for runs this client instrumented (markTaskRunStart in the
    // send path); also dedupes idle events from multiple workspace syncs.
    const runStartedAt = takeTaskRunStart(props.sessionID);
    if (runStartedAt !== null) {
      captureAnalyticsEvent("task_run_completed", {
        duration_ms: Date.now() - runStartedAt,
      });
      trackTaskCompleted(props.sessionID, Date.now() - runStartedAt);
      notifyDesktopEvent({ type: "task.completed", sessionId: props.sessionID });
    }
    const activityStore = useSessionActivityStore.getState();
    const recordedFinishReason = activityStore.getFinishReason(workspaceId, props.sessionID);
    activityStore.setRunStatus(workspaceId, props.sessionID, idleStatus);
    // A run ending moves a goal back to idle (or onward to its next run) on the server.
    void queryClient.invalidateQueries({ queryKey: sessionGoalQueryKey(workspaceId, props.sessionID) });
    const tracked = isTrackedSession(entry, props.sessionID);
    if (tracked) {
      queryClient.setQueryData(statusKey(workspaceId, props.sessionID), idleStatus);
      const todos = queryClient.getQueryData<Todo[]>(todoKey(workspaceId, props.sessionID)) ?? [];
      queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, props.sessionID), (current = []) => {
        const result = reconcileRunCompletionDiagnostic(current, todos, { finishReason: recordedFinishReason });
        activityStore.setCompletionDiagnostic(
          workspaceId,
          props.sessionID!,
          Boolean(result.diagnostic),
          result.diagnostic?.finishReason ?? recordedFinishReason,
        );
        return result.messages;
      });
    }
    for (const listener of entry.sessionStatusListeners) listener({ sessionId: props.sessionID, status: idleStatus });
    if (input && tracked) {
      void queryClient.invalidateQueries({ queryKey: snapshotKey(workspaceId, props.sessionID) });
      releaseRetainedSessionSoon(input, entry, props.sessionID);
    }
  }
}

function scheduleDeltaFlush(entry: SyncEntry, workspaceId: string) {
  if (entry.disposed || entry.deltaFlushScheduled) return;
  entry.deltaFlushScheduled = true;
  const run = () => {
    entry.deltaFlushScheduled = false;
    entry.cancelDeltaFlush = null;
    if (entry.disposed) return;
    if (entry.deltaFlushBuffer.length === 0) return;
    flushDeltas(entry, workspaceId);
  };
  if (
    typeof window !== "undefined" &&
    typeof window.requestAnimationFrame === "function" &&
    (typeof document === "undefined" || document.visibilityState === "visible")
  ) {
    const handle = window.requestAnimationFrame(run);
    entry.cancelDeltaFlush = () => window.cancelAnimationFrame?.(handle);
  } else if (typeof window !== "undefined") {
    const handle = window.setTimeout(run, 50);
    entry.cancelDeltaFlush = () => window.clearTimeout(handle);
  } else {
    queueMicrotask(run);
  }
}

function flushDeltas(entry: SyncEntry, workspaceId: string) {
  const queryClient = getReactQueryClient();
  const pending = coalescePendingDeltas(entry.deltaFlushBuffer);
  entry.deltaFlushBuffer = [];

  // Group by session id so each transcript cache is touched at most once
  // per flush.
  const bySession = new Map<string, PendingDelta[]>();
  for (const item of pending) {
    const bucket = bySession.get(item.sessionId);
    if (bucket) bucket.push(item);
    else bySession.set(item.sessionId, [item]);
  }

  for (const [sessionId, items] of bySession) {
    if (entry.disposed || !isTrackedSession(entry, sessionId)) continue;
    queryClient.setQueryData<UIMessage[]>(
      transcriptKey(workspaceId, sessionId),
      (current = []) => {
        let next = current;

        for (const item of items) {
          // Resolve the part kind from the transcript instead of trusting
          // the inbound delta event (opencode emits `field: "text"` for
          // both text and reasoning parts). If the part hasn't been
          // declared yet via `message.part.updated`, defer the delta into
          // `entry.pendingDeltas` so the part can be created with the
          // correct kind later. Without this, every delta lands as a text
          // part — and reasoning content leaks into the response markdown
          // until the next reload reconstructs the transcript from the
          // snapshot.
          // Stream output normally targets the newest message and part.
          const index = next.findLastIndex(message => message.id === item.messageId);
          const ownerMessage = next[index];
          const ownerPart = ownerMessage?.parts.findLast(part =>
            (part.type === "dynamic-tool" ? part.toolCallId : getPartMetadataId(part)) === item.partId,
          );

          if (!ownerMessage || !ownerPart) {
            // A delta can beat both message.updated and message.part.updated.
            // Buffer it without creating a role-guessed message shell. The
            // authoritative message event or typed part event will create the
            // message later, avoiding false user rows between assistant steps.
            // Suppressed continuation messages stay dead: never buffer
            // streaming state that could resurrect them.
            if (isSuppressedContinuationMessage(workspaceId, sessionId, item.messageId)) continue;
            const key = pendingDeltaKey(sessionId, item.messageId, item.partId);
            const existing = entry.pendingDeltas.get(key) ?? {
              sessionId,
              messageId: item.messageId,
              partId: item.partId,
              text: "",
              overflow: false,
            };
            if (!existing.overflow) {
              if (existing.text.length + item.delta.length > pendingDeltaTextLimit) {
                existing.text = "";
                existing.overflow = true;
              } else existing.text += item.delta;
            }
            if (!entry.pendingDeltas.has(key)) {
              const sessionKeys = [...entry.pendingDeltas].filter(([, value]) => value.sessionId === sessionId);
              if (sessionKeys.length >= pendingDeltaPartsPerSession) entry.pendingDeltas.delete(sessionKeys[0]![0]);
            }
            entry.pendingDeltas.set(key, existing);
            scheduleMissingPartRecovery(entry, sessionId);
            continue;
          }

          // A snapshot may have supplied the kind without resolving overlap or
          // overflow. Keep that marker until a declaration or fresh read resolves it.
          const reasoning = ownerPart.type === "reasoning";
          if (next === current) next = current.slice();
          next[index] = appendDelta(ownerMessage, item.partId, item.delta, reasoning);
        }
        return next;
      },
    );
    clearResolvedPartRecovery(entry, sessionId);
  }
}

function startSync(input: SyncOptions & { transport?: "legacy-sdk" }) {
  const controller = new AbortController();
  const entry = syncs.get(syncKey(input));
  let disposed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let activeConnectionController: AbortController | null = null;
  let livenessTimer: ReturnType<typeof setInterval> | null = null;
  // Bytes are tracked per connection so a late frame from an aborted
  // transport cannot keep a replacement connection looking healthy.
  let liveConnectionController: AbortController | null = null;
  let lastFrameAt = Date.now();
  const reconciledStalls = new Map<string, number>();
  const recoveringStalls = new Map<string, number>();
  let retryDelayMs = 1_000;

  const reconcileTrackedInteractions = async () => {
    if (!entry || !input.interactionClient) return;
    const sessionIds = new Set([
      ...entry.trackedSessionRefs.keys(),
      ...entry.retainedSessionTimers.keys(),
    ]);
    await reconcileWorkspaceInteractionRoots(input.interactionClient, input.workspaceId, sessionIds);
  };

  const reconcileTrackedSessions = () => {
    if (!entry) return;
    const queryClient = getReactQueryClient();
    const sessionIds = new Set([
      ...entry.trackedSessionRefs.keys(),
      ...entry.retainedSessionTimers.keys(),
    ]);
    for (const sessionId of sessionIds) {
      void queryClient.invalidateQueries({ queryKey: snapshotKey(input.workspaceId, sessionId) });
    }
    void queryClient.invalidateQueries({ queryKey: ["session-active-runs", input.workspaceId] });
  };

  const reconcileNewStalls = () => {
    const records = useSessionActivityStore.getState().recordsByWorkspaceId[input.workspaceId] ?? {};
    const queryClient = getReactQueryClient();
    for (const [sessionId, record] of Object.entries(records)) {
      if (record.stalledAt === null || reconciledStalls.get(sessionId) === record.stalledAt) continue;
      reconciledStalls.set(sessionId, record.stalledAt);
      void queryClient.invalidateQueries({ queryKey: snapshotKey(input.workspaceId, sessionId) });
      void queryClient.invalidateQueries({ queryKey: ["session-active-runs", input.workspaceId] });
    }
  };

  const recoverConfirmedDelegatedTaskStalls = async () => {
    if (isFileWindowRuntime()) return;
    if (!entry || !input.interactionClient) return;
    const activityStore = useSessionActivityStore.getState();
    const records = activityStore.recordsByWorkspaceId[input.workspaceId] ?? {};
    const queryClient = getReactQueryClient();
    for (const [sessionId, record] of Object.entries(records)) {
      const messages = queryClient.getQueryData<UIMessage[]>(transcriptKey(input.workspaceId, sessionId)) ?? [];
      const plan = planDelegatedTaskStallRecovery({
        record,
        messages,
        recordsBySessionId: records,
        now: Date.now(),
      });

      if (plan.activeChildProgressAt !== null) {
        // Child activity is meaningful parent activity while the task tool is
        // awaiting that child. This clears the false parent-stalled state
        // without fabricating progress beyond the child's observed timestamp.
        activityStore.markProgress(input.workspaceId, sessionId, plan.activeChildProgressAt);
      }

      for (const childSessionId of plan.stalledChildSessionIds) {
        const child = records[childSessionId];
        if (!child?.stalledAt) continue;
        const recoveryKey = `${sessionId}\0${childSessionId}`;
        if (recoveringStalls.get(recoveryKey) === child.stalledAt) continue;
        recoveringStalls.set(recoveryKey, child.stalledAt);
        try {
          // Never abort the root because its model is correctly waiting for a
          // delegated task. Target only the child whose own liveness window has
          // expired; OpenCode will return that cancellation to the task tool so
          // the parent can continue with partial results.
          await input.interactionClient.abortDelegatedSession(
            input.workspaceId,
            sessionId,
            childSessionId,
            { abortCommandCorrelationId: `stalled-child-task-${crypto.randomUUID()}` },
          );
        } catch {
          // Keep the suspect state visible and retry after a later watchdog tick.
          recoveringStalls.delete(recoveryKey);
          continue;
        }
        void queryClient.invalidateQueries({ queryKey: snapshotKey(input.workspaceId, childSessionId) });
        void queryClient.invalidateQueries({ queryKey: snapshotKey(input.workspaceId, sessionId) });
      }
    }
  };

  const scheduleRetry = () => {
    if (disposed || controller.signal.aborted || retryTimer) return;
    activeConnectionController = null;
    const delayMs = sessionSyncRetryDelayMs(retryDelayMs);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delayMs);
    retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
  };

  const connect = async () => {
    if (disposed || controller.signal.aborted) return;
    if (activeConnectionController && !activeConnectionController.signal.aborted) return;
    const connectionController = new AbortController();
    activeConnectionController = connectionController;
    // A request that never returns headers is as stuck as a body that stops
    // delivering bytes, so the silence window starts with the request.
    liveConnectionController = connectionController;
    lastFrameAt = Date.now();
    try {
      const client = createClient(input.baseUrl, undefined, { token: input.juggleworkToken, mode: "jugglework" }, {
        onEventActivity: () => {
          if (liveConnectionController === connectionController) lastFrameAt = Date.now();
        },
        // subscribe() is lazy, and the SDK can reconnect internally without
        // returning from its iterator. Calibrate only after a real HTTP success.
        onEventConnected: () => {
          if (!disposed && !connectionController.signal.aborted) {
            retryDelayMs = 1_000;
            reconcileTrackedSessions();
            // Goal state changes on the server without renderer events (run
            // endings, coordinator continuations). Events missed while the
            // stream was down are recovered from the authoritative goal.
            void getReactQueryClient().invalidateQueries({ queryKey: sessionGoalWorkspaceKey(input.workspaceId) });
            // Also close the initial list/subscription establishment gap.
            for (const listener of entry?.reconnectListeners ?? []) listener();
            void reconcileTrackedInteractions();
          }
        },
      });
      const sub = await client.event.subscribe(undefined, { signal: connectionController.signal });
      for await (const raw of sub.stream) {
        if (controller.signal.aborted || connectionController.signal.aborted) return;
        const event = normalizeEvent(raw);
        if (!event) continue;
        if (!entry) continue;
        applyEvent(entry, input.workspaceId, event);
      }
      if (!controller.signal.aborted && activeConnectionController === connectionController) scheduleRetry();
    } catch (error) {
      const activityStore = useSessionActivityStore.getState();
      const liveSessionIds = Object.entries(activityStore.recordsByWorkspaceId[input.workspaceId] ?? {})
        .flatMap(([sessionId, record]) => record.runActive ? [sessionId] : []);
      if (
        !controller.signal.aborted &&
        (connectionController.signal.aborted || shouldRetrySyncSubscribe(error))
      ) {
        if (liveSessionIds.length > 0 && !connectionController.signal.aborted) {
          activityStore.markProviderDisconnected(input.workspaceId);
          const queryClient = getReactQueryClient();
          for (const sessionId of liveSessionIds) {
            const todos = queryClient.getQueryData<Todo[]>(todoKey(input.workspaceId, sessionId)) ?? [];
            queryClient.setQueryData<UIMessage[]>(transcriptKey(input.workspaceId, sessionId), (current = []) => {
              const result = reconcileRunCompletionDiagnostic(current, todos, { finishReason: "provider_disconnected" });
              activityStore.setCompletionDiagnostic(
                input.workspaceId,
                sessionId,
                Boolean(result.diagnostic),
                result.diagnostic?.finishReason ?? "provider_disconnected",
              );
              return result.messages;
            });
          }
        }
        scheduleRetry();
      }
    } finally {
      if (activeConnectionController === connectionController) activeConnectionController = null;
    }
  };

  void connect();
  // OpenCode heartbeats every quiet stream, so total silence means the
  // transport is half-open: the iterator neither yields nor throws and would
  // otherwise never reach reconnect reconciliation. A quiet workspace keeps
  // its connection because heartbeats count as activity.
  livenessTimer = setInterval(() => {
    if (disposed || controller.signal.aborted || retryTimer) return;
    const active = activeConnectionController;
    if (!active || active.signal.aborted || liveConnectionController !== active) return;
    const now = Date.now();
    if (!sessionEventStreamSilent(lastFrameAt, now, input.streamLiveness?.silenceMs)) return;
    if (typeof window !== "undefined") {
      recordInspectorEvent("session_sync.stream_silent", { workspaceId: input.workspaceId, silentForMs: now - lastFrameAt });
    }
    liveConnectionController = null;
    active.abort();
    // The successful replacement reconciles tracked sessions and active runs.
    scheduleRetry();
  }, input.streamLiveness?.checkMs ?? SESSION_EVENT_STREAM_LIVENESS_CHECK_MS);
  watchdogTimer = setInterval(() => {
    useSessionActivityStore.getState().refreshStalledStatuses();
    reconcileNewStalls();
    void recoverConfirmedDelegatedTaskStalls();
  }, 10_000);

  return () => {
    disposed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (watchdogTimer) clearInterval(watchdogTimer);
    if (livenessTimer) clearInterval(livenessTimer);
    activeConnectionController?.abort();
    controller.abort();
  };
}

export function ensureWorkspaceSessionSync(input: SyncOptions) {
  if (input.transport === "product-snapshot") {
    assertProductSnapshotBinding(input.workspaceId, input.productClient.baseUrl);
    if (input.hostSignal.aborted) return () => {};
  }
  const key = syncKey(input);
  const existing = syncs.get(key);
  // Both transports write the same UI caches. A host must quiesce all old
  // workspace consumers before changing the binding, never run both writers.
  for (const candidate of syncs.values()) {
    if (candidate.input.workspaceId === input.workspaceId && candidate !== existing &&
        (candidate.input.transport === "product-snapshot" || input.transport === "product-snapshot")) {
      throw new Error("Conflicting session sync transports for workspace");
    }
  }
  if (existing) {
    if (!findWorkspaceSync(input)) throw new Error("Conflicting product snapshot host binding");
    if (existing.disposeTimer) {
      clearTimeout(existing.disposeTimer);
      existing.disposeTimer = null;
    }
    if (input.onSessionCreated) existing.sessionCreatedListeners.add(input.onSessionCreated);
    if (input.onSessionUpdated) existing.sessionUpdatedListeners.add(input.onSessionUpdated);
    if (input.onSessionDeleted) existing.sessionDeletedListeners.add(input.onSessionDeleted);
    if (input.onSessionStatus) existing.sessionStatusListeners.add(input.onSessionStatus);
    if (input.onReconnect) existing.reconnectListeners.add(input.onReconnect);
    if (input.interactionClient) existing.input.interactionClient = input.interactionClient;
    if (input.promptSuggestionsEndpoint) existing.input.promptSuggestionsEndpoint = input.promptSuggestionsEndpoint;
    existing.refs += 1;
    return workspaceSyncRelease(input, existing);
  }

  syncs.set(key, {
    input,
    refs: 1,
    dispose: () => {},
    disposeTimer: null,
    trackedSessionRefs: new Map(),
    retainedSessionTimers: new Map(),
    sessionCreatedListeners: new Set(input.onSessionCreated ? [input.onSessionCreated] : []),
    sessionUpdatedListeners: new Set(input.onSessionUpdated ? [input.onSessionUpdated] : []),
    sessionDeletedListeners: new Set(input.onSessionDeleted ? [input.onSessionDeleted] : []),
    sessionStatusListeners: new Set(input.onSessionStatus ? [input.onSessionStatus] : []),
    reconnectListeners: new Set(input.onReconnect ? [input.onReconnect] : []),
    pendingDeltas: new Map(),
    missingPartRecoveries: new Map(),
    cancelDeltaFlush: null,
    disposed: false,
    suppressedCompactionContinueMessages: new Map(),
    pendingCompactionModes: new Map(),
    deltaFlushBuffer: [],
    deltaFlushScheduled: false,
  });

  const created = syncs.get(key)!;
  if (input.transport === "product-snapshot") {
    const queryClient = getReactQueryClient();
    const publishedSessions = new Set<string>();
    const publishedRuns = new Set<string>();
    const snapshots = startProductSnapshotSync(input.workspaceId, input, (snapshot, signal) => {
      const sessionId = snapshot.session.id;
      publishedSessions.add(sessionId);
      // Only a successful product read can replace these caches. No SDK delta
      // replay or fabricated run status is needed to make the existing UI live.
      seedSessionState(input.workspaceId, snapshot, { productSnapshot: true });
      if (signal.aborted) return;
      queryClient.setQueryData(snapshotKey(input.workspaceId, sessionId), snapshot);
      for (const listener of created.sessionUpdatedListeners) {
        if (signal.aborted) return;
        listener({ sessionId, info: { ...snapshot.session } });
      }
      for (const listener of created.sessionStatusListeners) {
        if (signal.aborted) return;
        listener({ sessionId, status: snapshot.status });
      }
    }, () => {
      for (const listener of created.reconnectListeners) {
        if (input.hostSignal.aborted || created.disposed) return;
        listener();
      }
    }, (sessionId, evidence) => {
      const key = verifiedRunKey(input.workspaceId, sessionId);
      if (!evidence) queryClient.removeQueries({ queryKey: key, exact: true });
      else {
        publishedRuns.add(sessionId);
        queryClient.setQueryData(key, evidence);
      }
    });
    created.productSnapshots = snapshots;
    const invalidateBinding = () => {
      for (const sessionId of publishedSessions) {
        for (const key of [snapshotKey, transcriptKey, statusKey, todoKey, sessionHistoryKey]) {
          queryClient.removeQueries({ queryKey: key(input.workspaceId, sessionId) });
        }
        useSessionActivityStore.getState().removeSession(input.workspaceId, sessionId);
      }
      publishedSessions.clear();
      for (const sessionId of publishedRuns)
        queryClient.removeQueries({ queryKey: verifiedRunKey(input.workspaceId, sessionId), exact: true });
      publishedRuns.clear();
    };
    input.hostSignal.addEventListener("abort", invalidateBinding, { once: true });
    created.dispose = () => {
      snapshots.dispose();
      input.hostSignal.removeEventListener("abort", invalidateBinding);
      invalidateBinding();
    };
  } else {
    created.dispose = startSync(input);
  }

  return workspaceSyncRelease(input, created);
}

function workspaceSyncRelease(input: SyncOptions, entry: SyncEntry) {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseWorkspaceSessionSync(input, entry);
  };
}

function releaseWorkspaceSessionSync(input: SyncOptions, existing: SyncEntry) {
  const key = syncKey(input);
  if (syncs.get(key) !== existing) return;
  if (input.onSessionCreated) existing.sessionCreatedListeners.delete(input.onSessionCreated);
  if (input.onSessionUpdated) existing.sessionUpdatedListeners.delete(input.onSessionUpdated);
  if (input.onSessionDeleted) existing.sessionDeletedListeners.delete(input.onSessionDeleted);
  if (input.onSessionStatus) existing.sessionStatusListeners.delete(input.onSessionStatus);
  if (input.onReconnect) existing.reconnectListeners.delete(input.onReconnect);
  existing.refs -= 1;
  if (existing.refs > 0) return;
  if (existing.retainedSessionTimers.size === 0) {
    disposeWorkspaceSync(key, existing);
  }
}

/**
 * 将会话快照补入共享缓存，保留请求期间到达的实时事实。
 * @param workspaceId 项目服务端标识
 * @param snapshot 带原始请求版本的会话快照
 * @param options todo请求版本及是否跳过todo回填
 */
export function seedSessionState(
  workspaceId: string,
  snapshot: JuggleWorkSessionSnapshot,
  options?: { snapshotTodoRevision?: number; skipTodos?: boolean; productSnapshot?: boolean },
) {
  // Commit queued deltas before snapshot reconciliation; otherwise a pending
  // rAF could append bytes already included in the cumulative snapshot.
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId === workspaceId && entry.deltaFlushBuffer.length) flushDeltas(entry, workspaceId);
  }
  // TIPS: 延迟快照不能推翻请求期间到达的实时终态；同一对象从共享缓存重放时也不重新取得权限。
  const liveRevision = captureSessionSnapshotRevision(workspaceId, snapshot.session.id);
  const snapshotRevision = snapshotSessionRevisions.get(snapshot) ?? liveRevision;
  recordSessionSnapshotRevision(snapshot, snapshotRevision);
  const queryClient = getReactQueryClient();
  const key = transcriptKey(workspaceId, snapshot.session.id);
  const incomingSnapshotMessages = snapshotToUIMessages(snapshot);
  if (!isSessionSnapshotCurrent(workspaceId, snapshot)) {
    // TIPS: 首次读取期间可能只有助手增量；旧快照仍需补齐用户及历史，但不覆盖实时正文、终态、todo和回退。
    if (snapshotRevision >= (sessionHistoryRevision.get(todoRevisionKey(workspaceId, snapshot.session.id)) ?? 0)) {
      const history = filterSuppressedContinuationMessages(workspaceId, snapshot.session.id, applyRevertCursor(incomingSnapshotMessages, snapshot.session.revert?.messageID));
      queryClient.setQueryData<UIMessage[]>(key, (current = []) => mergeSnapshotAndLiveMessages(
        history, current, { appendLiveOnlyMessages: true, preserveLiveMessages: true },
      ));
      reconcilePendingSnapshotParts(workspaceId, snapshot.session.id, history, false);
    }
    return;
  }
  const completion = snapshot.status.type === "idle"
    ? reconcileRunCompletionDiagnostic(incomingSnapshotMessages, snapshot.todos)
    : { messages: incomingSnapshotMessages, diagnostic: null };
  const incoming = completion.messages;
  // A snapshot captured between a continuation message's creation and the
  // persistence of its synthetic marker contains only an empty user shell.
  // Live suppression tombstoned that id; a stale snapshot read completing
  // late must not resurrect the shell during reconciliation.
  const incomingVisible = filterSuppressedContinuationMessages(workspaceId, snapshot.session.id, incoming);
  const existing = queryClient.getQueryData<UIMessage[]>(key);

  const activityStore = useSessionActivityStore.getState();
  // TIPS: 先用权威快照解除旧诊断，再恢复运行状态；否则旧断线标记会屏蔽busy快照。
  activityStore.setCompletionDiagnostic(
    workspaceId,
    snapshot.session.id,
    Boolean(completion.diagnostic),
    completion.diagnostic?.finishReason ?? null,
  );
  activityStore.seedSessionRun(
    workspaceId,
    snapshot.session.id,
    snapshot.status,
    assistantOutputAfterLatestUser(incomingVisible),
  );
  const snapshotRetry = latestActiveSnapshotRetry(snapshot);
  if (snapshotRetry && snapshot.status.type !== "retry") {
    activityStore.setProviderRetry(workspaceId, snapshot.session.id, snapshotRetry);
  } else if (!snapshotRetry && snapshot.status.type !== "retry") {
    activityStore.clearProviderRetry(workspaceId, snapshot.session.id);
  }
  // The snapshot's revert cursor is authoritative: messages at/after it are
  // reverted server-side, so the cache must not keep them alive (a later
  // merge would resurrect them once the server deletes them on next prompt).
  queryClient.setQueryData(key, applyRevertCursor(
    options?.productSnapshot ? incomingVisible : reconcileTranscriptMessages({
      currentMessages: existing ?? [],
      snapshotMessages: incomingVisible,
      reason: "snapshot",
    }),
    snapshot.session.revert?.messageID ?? null,
  ));
  reconcilePendingSnapshotParts(workspaceId, snapshot.session.id, applyRevertCursor(incomingVisible, snapshot.session.revert?.messageID), true);

  queryClient.setQueryData(statusKey(workspaceId, snapshot.session.id), snapshot.status);
  const snapshotTodoRevision = options?.snapshotTodoRevision ?? todoRevision;
  const latestLiveTodoRevision = liveTodoRevision.get(todoRevisionKey(workspaceId, snapshot.session.id)) ?? 0;
  if (options?.productSnapshot || (!options?.skipTodos && !resetTodoSessions.has(todoRevisionKey(workspaceId, snapshot.session.id)) && latestLiveTodoRevision <= snapshotTodoRevision)) {
    queryClient.setQueryData(todoKey(workspaceId, snapshot.session.id), snapshot.todos);
  }
}

/**
 * Apply a server-confirmed revert to the local session caches.
 *
 * `session.revert` only reaches the renderer through the snapshot cache, so
 * after a successful `session.revert` call this stamps the returned revert
 * cursor into the cached snapshot, truncates the live transcript cache, and
 * refetches the snapshot to pick up the server's post-revert truth. Without
 * this the UI keeps rendering the old transcript until a full reload.
 */
export function applySessionRevert(workspaceId: string, session: Session) {
  const queryClient = getReactQueryClient();
  const revertMessageId = session.revert?.messageID ?? null;
  liveSessionRevision.set(todoRevisionKey(workspaceId, session.id), ++sessionRevision);
  sessionHistoryRevision.set(todoRevisionKey(workspaceId, session.id), sessionRevision);
  void queryClient.cancelQueries({ queryKey: sessionHistoryKey(workspaceId, session.id), exact: true });
  if (revertMessageId) {
    queryClient.setQueryData<SessionHistoryData>(
      sessionHistoryKey(workspaceId, session.id),
      (current) => applyRevertToSessionHistory(current, revertMessageId),
    );
  } else {
    queryClient.removeQueries({ queryKey: sessionHistoryKey(workspaceId, session.id), exact: true });
  }

  queryClient.setQueryData<JuggleWorkSessionSnapshot>(
    snapshotKey(workspaceId, session.id),
    (current) => (current ? inheritSessionSnapshotRevision(workspaceId, current, { ...current, session: { ...current.session, revert: session.revert } }) : current),
  );
  queryClient.setQueryData<UIMessage[]>(
    transcriptKey(workspaceId, session.id),
    (current = []) => applyRevertCursor(current, revertMessageId),
  );
  void queryClient.invalidateQueries({ queryKey: snapshotKey(workspaceId, session.id) });
}

export function trackWorkspaceSessionSync(input: SyncOptions, sessionId: string | null | undefined) {
  const normalizedSessionId = sessionId?.trim() ?? "";
  if (!normalizedSessionId) return () => {};

  const entry = findWorkspaceSync(input);
  if (!entry) return () => {};

  const retainedTimer = entry.retainedSessionTimers.get(normalizedSessionId);
  if (retainedTimer) {
    clearTimeout(retainedTimer);
    entry.retainedSessionTimers.delete(normalizedSessionId);
  }

  entry.trackedSessionRefs.set(
    normalizedSessionId,
    (entry.trackedSessionRefs.get(normalizedSessionId) ?? 0) + 1,
  );
  if (entry.trackedSessionRefs.get(normalizedSessionId) === 1) entry.productSnapshots?.track(normalizedSessionId);

  let released = false;
  return () => {
    if (released || entry.disposed) return;
    released = true;
    const current = entry.trackedSessionRefs.get(normalizedSessionId) ?? 0;
    if (current <= 1) {
      entry.trackedSessionRefs.delete(normalizedSessionId);
      if (entry.productSnapshots) entry.productSnapshots.untrack(normalizedSessionId);
      else if (!isFileWindowRuntime()) retainSession(input, entry, normalizedSessionId);
      return;
    }
    entry.trackedSessionRefs.set(normalizedSessionId, current - 1);
  };
}

export function trackWorkspaceSessionsSync(input: SyncOptions, sessionIds: Array<string | null | undefined>) {
  const seen = new Set<string>();
  const releases = sessionIds.flatMap((sessionId) => {
    const id = sessionId?.trim() ?? "";
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [trackWorkspaceSessionSync(input, id)];
  });
  return () => {
    for (const release of releases) release();
  };
}

export function __createWorkspaceSessionSyncForTest(input: SyncOptions) {
  const key = syncKey(input);
  syncs.set(key, {
    input,
    refs: 1,
    dispose: () => {},
    disposeTimer: null,
    trackedSessionRefs: new Map(),
    retainedSessionTimers: new Map(),
    sessionCreatedListeners: new Set(input.onSessionCreated ? [input.onSessionCreated] : []),
    sessionUpdatedListeners: new Set(input.onSessionUpdated ? [input.onSessionUpdated] : []),
    sessionDeletedListeners: new Set(input.onSessionDeleted ? [input.onSessionDeleted] : []),
    sessionStatusListeners: new Set(input.onSessionStatus ? [input.onSessionStatus] : []),
    reconnectListeners: new Set(input.onReconnect ? [input.onReconnect] : []),
    pendingDeltas: new Map(),
    missingPartRecoveries: new Map(),
    cancelDeltaFlush: null,
    disposed: false,
    suppressedCompactionContinueMessages: new Map(),
    pendingCompactionModes: new Map(),
    deltaFlushBuffer: [],
    deltaFlushScheduled: false,
  });
  return () => {
    const entry = syncs.get(key);
    if (entry) {
      clearSyncBuffers(entry);
      for (const timer of entry.retainedSessionTimers.values()) clearTimeout(timer);
    }
    syncs.delete(key);
  };
}

export function __hasWorkspaceSessionSyncForTest(input: SyncOptions) {
  return Boolean(findWorkspaceSync(input));
}

export function __disposeWorkspaceSessionSyncForTest(input: SyncOptions) {
  const key = syncKey(input);
  const entry = findWorkspaceSync(input);
  if (!entry) return;
  entry.refs = 0;
  disposeWorkspaceSync(key, entry);
}

export function __applySessionSyncEventForTest(input: SyncOptions, event: OpencodeEvent) {
  const entry = findWorkspaceSync(input);
  if (!entry || entry.input.transport === "product-snapshot") return;
  applyEvent(entry, input.workspaceId, event);
}
