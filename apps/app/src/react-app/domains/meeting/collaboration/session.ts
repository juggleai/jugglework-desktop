// Recovery state machine for one annotation source epoch.
//
// The server is authoritative and HTTP is the reliable path. IM notices only
// say "a newer revision exists"; losing one only delays the next 2-second poll.
//
// Invariants:
// - Events are applied strictly in revision order through the reducer. A gap,
//   or a reply that cannot be reconciled, discards local state and refetches the
//   snapshot instead of guessing.
// - Submissions are serialized, so actorSeq stays contiguous. A request whose
//   outcome is unknown is retried byte-for-byte with the same opId and actorSeq;
//   it is never re-issued as a new operation.
// - After close(), nothing the network returns can change state.
import type {
  AnnotationEvent, AnnotationOperation, AnnotationSnapshot, AnnotationSourceKey, MeetingCollabNotice,
} from "@jugglework/types/meeting-annotation";
import { applyCollabEvent, createCollabState, type CollabState } from "./reducer";
import { AnnotationTransportError, type AnnotationSubmitInput, type AnnotationTransport } from "./transport";

export const ANNOTATION_POLL_INTERVAL_MS = 2_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 15_000;

/**
 * - syncing: no consistent state yet, or recovering; input disabled.
 * - ready: consistent and active; input allowed.
 * - paused: consistent but the source is paused; input disabled, still syncing.
 * - stopped: authentication or participant session failed; nothing continues.
 * - closed: the source epoch ended or close() was called.
 */
export type AnnotationSessionStatus = "syncing" | "ready" | "paused" | "stopped" | "closed";
export type AnnotationSessionState = { status: AnnotationSessionStatus; collab: CollabState | null; reason?: string; presentedRevision?: number };
export type SubmitOutcome = "accepted" | "rejected";
/** `revision` is the one the server gave an accepted operation. */
export type SubmitResult = { outcome: SubmitOutcome; revision?: number };

export type AnnotationClock = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};
const systemClock: AnnotationClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type AnnotationSession = {
  open(): Promise<void>;
  receiveNotice(notice: MeetingCollabNotice): void;
  /** Fetch now (one pass), e.g. when discovery no longer lists this source. */
  refresh(): void;
  submit(operation: AnnotationOperation): Promise<SubmitOutcome>;
  /** Like submit, and also returns the revision the server assigned. */
  submitDetailed(operation: AnnotationOperation): Promise<SubmitResult>;
  /**
   * Re-reads only `presentedRevision` (a sharer's report is not an event, so the event feed never
   * carries it). Best effort: a failed read changes nothing, and the value never moves backwards.
   */
  refreshPresented(): Promise<void>;
  close(): void;
};

const STOP_CODES = new Set(["unauthorized", "meeting_session_invalid", "scope_changed"]);
const RESYNC_CODES = new Set(["permission_changed", "sequence_gap", "snapshot_required", "meeting_changed"]);

function classify(error: unknown) {
  if (!(error instanceof AnnotationTransportError)) return { kind: "retry" as const, retryAfterMs: undefined };
  const { status, code, retryAfterMs } = error;
  if (code === "disposed") return { kind: "disposed" as const };
  if (status === 401 || STOP_CODES.has(code)) return { kind: "stop" as const, code };
  if (status === 404 || status === 410) return { kind: "closed" as const, code };
  if (status === 409 && RESYNC_CODES.has(code)) return { kind: "resync" as const, code };
  if (status === 429) return { kind: "retry" as const, retryAfterMs };
  if (status === 0 || status >= 500) return { kind: "retry" as const, retryAfterMs };
  // 400, 403 forbidden, 409 idempotency_conflict, 413: this operation can never succeed.
  return { kind: "reject" as const, code };
}

export function createAnnotationSession(options: {
  key: AnnotationSourceKey;
  selfSessionId: string;
  transport: AnnotationTransport;
  onState(state: AnnotationSessionState): void;
  /** Called once per revision reached: the snapshot revision, then each applied event. */
  onApply?(revision: number): void;
  clock?: AnnotationClock;
  newOpId?: () => string;
}): AnnotationSession {
  const { key, selfSessionId, transport, onState } = options;
  const clock = options.clock ?? systemClock;
  const newOpId = options.newOpId ?? (() => crypto.randomUUID());

  let status: AnnotationSessionStatus = "syncing";
  let collab: CollabState | null = null;
  let reason: string | undefined;
  let ended = false;
  let actorSeq = 0;
  let pollTimer: unknown;
  let retryTimer: unknown;
  let retryAttempt = 0;
  let syncing: Promise<void> | null = null;
  // Highest revision a caller asked us to reach while a sync was already running.
  // A follow-up pass runs only if the finished pass stopped short of it.
  let wantedRevision = 0;
  let wantsSync = false;
  let needsSnapshot = true;
  let submitQueue: Promise<unknown> = Promise.resolve();
  const timers = new Set<unknown>();
  let resolveOpen: (() => void) | null = null;

  const emit = () => onState({ status, collab, ...(reason ? { reason } : {}), ...(collab ? { presentedRevision: collab.presentedRevision } : {}) });
  const statusFor = (state: CollabState): AnnotationSessionStatus =>
    state.status === "closed" ? "closed" : state.status === "paused" ? "paused" : "ready";

  function later(fn: () => void, ms: number) {
    const handle = clock.setTimeout(() => { timers.delete(handle); if (!ended) fn(); }, ms);
    timers.add(handle);
    return handle;
  }
  function cancel(handle: unknown) {
    if (handle === undefined) return;
    clock.clearTimeout(handle);
    timers.delete(handle);
  }
  function clearAllTimers() {
    for (const handle of timers) clock.clearTimeout(handle);
    timers.clear();
    pollTimer = retryTimer = undefined;
  }
  function finish(next: "stopped" | "closed", why?: string) {
    if (ended) return;
    ended = true;
    status = next;
    reason = why;
    clearAllTimers();
    transport.dispose();
    resolveOpen?.();
    resolveOpen = null;
    emit();
  }
  function schedulePoll() {
    cancel(pollTimer);
    pollTimer = later(() => requestSync(), ANNOTATION_POLL_INTERVAL_MS);
  }
  // Retry-After is the server's minimum; exponential backoff still applies, so
  // a server that always answers "Retry-After: 1" cannot pin us to 1 retry/s.
  function backoffMs(retryAfterMs?: number) {
    const exponential = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retryAttempt);
    retryAttempt++;
    return Math.max(exponential, retryAfterMs ?? 0);
  }

  function useSnapshot(snapshot: AnnotationSnapshot) {
    collab = createCollabState(snapshot, selfSessionId);
    needsSnapshot = false;
    // The server's accepted sequence is authoritative; this also lets a reloaded
    // client continue where its previous instance stopped.
    actorSeq = snapshot.myActorSeq;
    options.onApply?.(collab.revision);
  }

  /** Applies events in order; returns false when local state must be rebuilt. */
  function applyAll(events: readonly AnnotationEvent[]) {
    for (const event of events) {
      if (!collab) return false;
      const result = applyCollabEvent(collab, event);
      if (result.kind === "gap" || result.kind === "wrong-source") return false;
      if (result.kind === "applied") options.onApply?.(event.revision);
      collab = result.state;
      if (collab.status === "closed") return true;
    }
    return true;
  }

  // Publish progress as soon as consistent state advances, so a slow follow-up
  // fetch never hides strokes that already arrived.
  function publishProgress() {
    if (!collab || ended) return;
    const next = statusFor(collab);
    if (next === "closed") return;
    status = next;
    reason = undefined;
    emit();
  }

  async function syncOnce() {
    // Bounded: each pass either reaches the latest revision or rebuilds from a
    // fresh snapshot; a server that keeps contradicting itself surfaces as an error.
    for (let rebuilds = 0; rebuilds < 3; rebuilds++) {
      if (needsSnapshot || !collab) { useSnapshot(await transport.snapshot(key)); publishProgress(); }
      let consistent = true;
      while (consistent) {
        if (ended || !collab || collab.status === "closed") return;
        let page;
        try {
          page = await transport.events(key, collab.revision);
        } catch (error) {
          if (classify(error).kind !== "resync") throw error;
          needsSnapshot = true;
          consistent = false;
          break;
        }
        if (ended) return;
        const before = collab.revision;
        if (!applyAll(page.events)) { needsSnapshot = true; consistent = false; break; }
        if (collab.revision !== before) publishProgress();
        if (!page.hasMore) return;
      }
    }
    throw new AnnotationTransportError(0, "unknown_outcome");
  }

  /**
   * @param target revision a notice reported; omitted for polls, retries and
   * submit reconciliation, which always need one more pass.
   */
  function requestSync(target?: number) {
    if (ended) return;
    if (syncing) {
      if (target === undefined) wantsSync = true;
      else wantedRevision = Math.max(wantedRevision, target);
      return;
    }
    cancel(pollTimer);
    syncing = (async () => {
      try {
        do {
          wantsSync = false;
          await syncOnce();
        } while (!ended && (wantsSync || (collab !== null && wantedRevision > collab.revision)));
        wantedRevision = 0;
        if (ended) return;
        retryAttempt = 0;
        // A closed source is reported once, by finish, with the close event's reason.
        if (collab?.status === "closed") { finish("closed", collab.closeReason ?? "source-closed"); return; }
        status = collab ? statusFor(collab) : "syncing";
        reason = undefined;
        emit();
        resolveOpen?.();
        resolveOpen = null;
        schedulePoll();
      } catch (error) {
        if (ended) return;
        const action = classify(error);
        if (action.kind === "disposed") return;
        if (action.kind === "stop") { finish("stopped", action.code); return; }
        if (action.kind === "closed") { finish("closed", action.code); return; }
        needsSnapshot ||= action.kind === "resync";
        if (status !== "syncing") { status = "syncing"; emit(); }
        cancel(retryTimer);
        const delay = action.kind === "retry" ? backoffMs(action.retryAfterMs) : 0;
        retryTimer = later(() => requestSync(), delay);
      } finally {
        syncing = null;
      }
    })();
  }

  async function submitOne(operation: AnnotationOperation): Promise<SubmitResult> {
    const rejected: SubmitResult = { outcome: "rejected" };
    if (ended || status !== "ready" || !collab) return rejected;
    const input: AnnotationSubmitInput = {
      opId: newOpId(), actorSeq: actorSeq + 1, permissionVersion: collab.permissionVersion, operation,
    };
    for (let attempt = 0; ; attempt++) {
      if (ended) return rejected;
      try {
        const event = await transport.submit(key, input);
        if (ended) return rejected;
        actorSeq = input.actorSeq;
        reconcile(event);
        return { outcome: "accepted", revision: event.revision };
      } catch (error) {
        if (ended) return rejected;
        const action = classify(error);
        if (action.kind === "disposed") return rejected;
        if (action.kind === "stop") { finish("stopped", action.code); return rejected; }
        if (action.kind === "closed") { finish("closed", action.code); return rejected; }
        if (action.kind === "reject") return rejected;
        if (action.kind === "resync") {
          // The refreshed snapshot carries the server's permission version and myActorSeq.
          needsSnapshot = true;
          await resyncNow();
          return rejected;
        }
        // Unknown outcome, 5xx or rate limit: retry the identical request.
        await new Promise<void>(resolve => { later(resolve, backoffMs(action.retryAfterMs)); });
        if (ended) return rejected;
      }
    }
  }

  /** Brings local state up to the accepted event without ever applying out of order. */
  function reconcile(event: AnnotationEvent) {
    if (!collab) return;
    if (event.revision === collab.revision + 1) {
      if (!applyAll([event])) needsSnapshot = true;
      else { status = statusFor(collab); emit(); }
      if (collab.status === "closed") { finish("closed", collab.closeReason ?? "source-closed"); return; }
      if (!needsSnapshot) return;
    }
    // Ahead of (or inconsistent with) local state: let the normal catch-up path fetch it.
    if (event.revision > collab.revision) requestSync();
  }

  function resyncNow() {
    requestSync();
    return syncing ?? Promise.resolve();
  }

  return {
    open() {
      if (ended) return Promise.resolve();
      emit();
      const opened = new Promise<void>(resolve => { resolveOpen = resolve; });
      requestSync();
      return opened;
    },
    refresh() { requestSync(); },
    receiveNotice(notice) {
      if (ended || notice.kind !== "annotation") return;
      if (notice.meetingId !== key.meetingId || notice.resourceId !== key.sourceId || notice.epoch !== key.sourceEpoch) return;
      if (collab && notice.revision <= collab.revision) return;
      requestSync(notice.revision);
    },
    submit(operation) { return this.submitDetailed(operation).then(result => result.outcome); },
    submitDetailed(operation) {
      // Serialize so actorSeq is assigned and confirmed one operation at a time.
      const run = submitQueue.then(() => submitOne(operation));
      submitQueue = run.catch(() => undefined);
      return run;
    },
    async refreshPresented() {
      if (ended || !collab) return;
      let snapshot: AnnotationSnapshot;
      try { snapshot = await transport.snapshot(key); } catch { return; }
      if (ended || !collab || snapshot.presentedRevision <= collab.presentedRevision) return;
      collab = { ...collab, presentedRevision: snapshot.presentedRevision };
      emit();
    },
    close() {
      finish("closed", "closed-by-client");
    },
  };
}
