// Sync state machine for one collaborative whiteboard.
//
// HTTP is authoritative and IM notices only say "fetch now". The read watermark
// advances only after a full page scan reaches throughRevision; a write receipt's
// revision never advances it, because it may include edits made by other clients.
import type { MeetingCollabNotice } from "@jugglework/types/meeting-annotation";
import {
  WHITEBOARD_LIMITS,
  type WhiteboardStatus,
  type WhiteboardView as BoardView,
} from "@jugglework/types/meeting-whiteboard";
import { applyPage, flushDeferred, remoteWins, type WireElement } from "./elements";
import { createOutbox, type OutboxLimits } from "./outbox";
import { WhiteboardTransportError, type WhiteboardTransport } from "./transport";

export const WHITEBOARD_POLL_INTERVAL_MS = 2_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 15_000;
// Leave envelope headroom under the server's 512 KiB write limit.
const WRITE_LIMITS: OutboxLimits = { elements: WHITEBOARD_LIMITS.elementsPerWrite, bytes: 480 * 1024 };

/**
 * - syncing: no consistent state yet, or recovering.
 * - ready: consistent, writable, polling.
 * - readonly: consistent but locked for this user.
 * - offline: a fetch or write failed; local editing continues, retries run.
 * - stopped: participant session failed; nothing continues.
 * - closed: the board or meeting ended.
 */
export type WhiteboardSyncStatus = "syncing" | "ready" | "readonly" | "offline" | "stopped" | "closed";
export type WhiteboardSyncState = {
  status: WhiteboardSyncStatus;
  board: BoardView | null;
  revision: number;
  reason?: string;
};

export type WhiteboardClock = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};
const systemClock: WhiteboardClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type WhiteboardSync = {
  /** Resolves after the first scan attempt; retries continue in the background. */
  open(options?: { createIfMissing?: boolean }): Promise<WhiteboardSyncState>;
  receiveNotice(notice: MeetingCollabNotice): void;
  /** Elements the user changed (already merged with the confirmed scene). */
  submit(elements: readonly WireElement[]): void;
  /** Elements currently being dragged or typed into; remote copies wait for the gesture. */
  setDraftIds(ids: ReadonlySet<string>): void;
  onScene(listener: (elements: readonly WireElement[]) => void): () => void;
  onState(listener: (state: WhiteboardSyncState) => void): () => void;
  state(): WhiteboardSyncState;
  close(): void;
};

type Classified =
  | { kind: "retry"; retryAfterMs?: number }
  | { kind: "reject"; code: string }
  | { kind: "readonly"; code: string }
  | { kind: "stop"; code: string }
  | { kind: "closed"; code: string }
  | { kind: "disposed" };

const STOP_CODES = new Set(["unauthorized", "meeting_session_invalid", "scope_changed"]);

function classify(error: unknown): Classified {
  if (!(error instanceof WhiteboardTransportError)) return { kind: "retry" };
  const { status, code, retryAfterMs } = error;
  if (code === "disposed") return { kind: "disposed" };
  if (status === 401 || STOP_CODES.has(code)) return { kind: "stop", code };
  if (status === 404 || status === 410) return { kind: "closed", code };
  if (status === 403 && code === "forbidden") return { kind: "readonly", code };
  if (status === 429 || status === 0 || status >= 500) return { kind: "retry", retryAfterMs };
  return { kind: "reject", code };
}

export function createWhiteboardSync(options: {
  meetingId: string;
  sessionId: string;
  transport: WhiteboardTransport;
  board?: BoardView | null;
  clock?: WhiteboardClock;
  newRequestId?: () => string;
  pollIntervalMs?: number;
}): WhiteboardSync {
  const { meetingId, transport } = options;
  const clock = options.clock ?? systemClock;
  const newRequestId = options.newRequestId ?? (() => crypto.randomUUID());
  const pollMs = options.pollIntervalMs ?? WHITEBOARD_POLL_INTERVAL_MS;

  let board: BoardView | null = options.board ?? null;
  let status: WhiteboardSyncStatus = "syncing";
  let reason: string | undefined;
  let watermark = 0;
  let confirmed = new Map<string, WireElement>();
  let deferred = new Map<string, WireElement>();
  let draftIds: ReadonlySet<string> = new Set();
  let disposed = false;
  let opened = false;

  const outbox = createOutbox(newRequestId);
  const sceneListeners = new Set<(elements: readonly WireElement[]) => void>();
  const stateListeners = new Set<(state: WhiteboardSyncState) => void>();
  const timers = new Set<unknown>();
  let pollTimer: unknown;
  let retryTimer: unknown;
  let retryAttempt = 0;
  let fetching: Promise<void> | null = null;
  let pumping = false;

  const snapshot = (): WhiteboardSyncState =>
    ({ status, board, revision: watermark, ...(reason ? { reason } : {}) });
  const emitState = () => {
    const next = snapshot();
    for (const listener of stateListeners) listener(next);
  };
  const visibleScene = () => {
    // A scan may complete before the write does. Render pending edits without
    // treating them as confirmed or advancing the read watermark.
    const visible = new Map(confirmed);
    for (const element of outbox.pending()) {
      if (remoteWins(element, visible.get(element.id))) visible.set(element.id, element);
    }
    // Excalidraw mutates elements in place. Never hand its canvas a reference
    // to a confirmed element or to the payload of an outstanding write.
    return structuredClone([...visible.values()]);
  };
  const emitScene = () => {
    for (const listener of sceneListeners) listener(visibleScene());
  };
  const setStatus = (next: WhiteboardSyncStatus, why?: string) => {
    status = next;
    reason = why;
    emitState();
  };

  function later(fn: () => void, ms: number) {
    const handle = clock.setTimeout(() => { timers.delete(handle); if (!disposed) fn(); }, ms);
    timers.add(handle);
    return handle;
  }
  function cancel(handle: unknown) {
    if (handle === undefined) return;
    clock.clearTimeout(handle);
    timers.delete(handle);
  }
  function clearTimers() {
    for (const handle of timers) clock.clearTimeout(handle);
    timers.clear();
    pollTimer = retryTimer = undefined;
  }
  function teardown(next: "stopped" | "closed", why: string) {
    if (disposed) return;
    disposed = true;
    clearTimers();
    transport.dispose();
    outbox.clear();
    setStatus(next, why);
  }
  function schedulePoll() {
    cancel(pollTimer);
    pollTimer = later(() => { void fetchOnce(); }, pollMs);
  }
  // Retry-After is the server's minimum; exponential backoff still applies, so a
  // server that always answers "Retry-After: 1" cannot pin us to 1 retry/s.
  function backoffMs(retryAfterMs?: number) {
    const exponential = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retryAttempt);
    retryAttempt++;
    return Math.max(exponential, retryAfterMs ?? 0);
  }
  function scheduleRetry(retryAfterMs?: number) {
    cancel(retryTimer);
    retryTimer = later(() => {
      void fetchOnce();
      void pump();
    }, backoffMs(retryAfterMs));
  }

  function statusFor(value: WhiteboardStatus): WhiteboardSyncStatus {
    return value === "closed" ? "closed" : value === "locked" ? "readonly" : "ready";
  }

  async function scan() {
    let cursor: string | null = null;
    let through = watermark;
    let boardStatus: WhiteboardStatus = "active";
    for (;;) {
      const page = await transport.page(meetingId, board!.id, watermark, cursor);
      if (disposed) return;
      boardStatus = page.status;
      const result = applyPage(confirmed, page.elements as WireElement[], draftIds);
      confirmed = result.confirmed;
      for (const element of result.deferred) deferred.set(element.id, element);
      through = page.throughRevision;
      emitScene();
      if (!page.hasMore) break;
      cursor = page.nextCursor;
    }
    // Only a full scan may move the watermark; receipts and notices never do.
    watermark = through;
    retryAttempt = 0;
    const next = statusFor(boardStatus);
    if (next === "closed") { teardown("closed", "whiteboard_closed"); return; }
    setStatus(next);
    if (draftIds.size === 0) applyDeferred();
  }

  function applyDeferred() {
    if (deferred.size === 0) return;
    const result = flushDeferred(confirmed, deferred, draftIds);
    confirmed = result.confirmed;
    deferred = result.waiting;
    if (result.replaced.length > 0) emitScene();
  }

  async function fetchOnce() {
    if (disposed || !board) return;
    // A notice during a scan is redundant: each page request reads the current
    // revision, so the pass finishes at the newest through it saw.
    if (fetching) return;
    fetching = (async () => {
      try {
        await scan();
      } catch (error) {
        const outcome = classify(error);
        if (outcome.kind === "disposed") return;
        if (outcome.kind === "stop") { teardown("stopped", outcome.code); return; }
        if (outcome.kind === "closed") { teardown("closed", outcome.code); return; }
        if (outcome.kind === "readonly") { setStatus("readonly", outcome.code); return; }
        setStatus("offline", outcome.kind === "retry" ? "retry" : outcome.code);
        scheduleRetry(outcome.kind === "retry" ? outcome.retryAfterMs : undefined);
        return;
      } finally {
        fetching = null;
      }
      if (!disposed) schedulePoll();
    })();
    await fetching;
  }

  async function pump() {
    if (disposed || !board || pumping) return;
    pumping = true;
    try {
      for (;;) {
        const batch = outbox.next(confirmed, WRITE_LIMITS);
        if (!batch) return;
        let result;
        try {
          result = await transport.write(meetingId, board.id, {
            requestId: batch.requestId, baseRevision: watermark, elements: batch.elements,
          });
        } catch (error) {
          const outcome = classify(error);
          if (outcome.kind === "retry") { outbox.markUnknown(batch.requestId); scheduleRetry(outcome.retryAfterMs); return; }
          if (outcome.kind === "readonly") { outbox.settle(batch.requestId, [], batch.elements.map(e => e.id)); setStatus("readonly", outcome.code); return; }
          if (outcome.kind === "stop") { teardown("stopped", outcome.code); return; }
          if (outcome.kind === "closed") { teardown("closed", outcome.code); return; }
          if (outcome.kind === "disposed") return;
          // 409 idempotency_conflict / 413 / 400 mean this batch can never succeed.
          outbox.settle(batch.requestId, [], batch.elements.map(e => e.id));
          setStatus("offline", outcome.code);
          return;
        }
        if (disposed) return;
        const sent = new Map(batch.elements.map(element => [element.id, element]));
        for (const id of result.accepted) {
          const element = sent.get(id);
          if (element && remoteWins(element, confirmed.get(id))) confirmed.set(id, element);
        }
        outbox.settle(batch.requestId, result.accepted, result.rejected.map(entry => entry.id));
        if (result.rejected.length > 0) {
          // The server kept a newer version of these elements; the next page fetch brings it.
          retryAttempt = 0;
          schedulePoll();
          void fetchOnce();
        }
      }
    } finally {
      pumping = false;
    }
  }

  return {
    async open({ createIfMissing = true } = {}) {
      if (opened) return snapshot();
      opened = true;
      try {
        if (!board) {
          const boards = await transport.list(meetingId);
          board = boards.find(entry => entry.status !== "closed") ?? null;
          if (!board && !createIfMissing) return snapshot();
          board ??= await transport.create(meetingId, { requestId: newRequestId() });
        }
        emitState();
        await fetchOnce();
      } catch (error) {
        const outcome = classify(error);
        if (outcome.kind === "stop") teardown("stopped", outcome.code);
        else if (outcome.kind === "closed") teardown("closed", outcome.code);
        else if (outcome.kind !== "disposed") { setStatus("offline", "unknown_outcome"); scheduleRetry(); }
      }
      return snapshot();
    },
    receiveNotice(notice) {
      if (disposed || !board) return;
      if (notice.kind !== "whiteboard" || notice.meetingId !== meetingId || notice.resourceId !== board.id) return;
      void fetchOnce();
    },
    submit(elements) {
      if (disposed) return;
      // Take ownership before the editor can mutate the gesture's next frame.
      // The ack must confirm the version and geometry actually sent over HTTP.
      for (const element of elements) outbox.track(structuredClone(element));
      void pump();
    },
    setDraftIds(ids) {
      draftIds = ids;
      if (ids.size === 0) applyDeferred();
    },
    onScene(listener) {
      sceneListeners.add(listener);
      listener(visibleScene());
      return () => { sceneListeners.delete(listener); };
    },
    onState(listener) {
      stateListeners.add(listener);
      listener(snapshot());
      return () => { stateListeners.delete(listener); };
    },
    state: snapshot,
    close() {
      if (disposed) return;
      disposed = true;
      clearTimers();
      transport.dispose();
      outbox.clear();
    },
  };
}
