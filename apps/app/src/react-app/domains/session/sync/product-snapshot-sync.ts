import {
  isLoopbackJuggleWorkServerUrl,
  validateSessionSnapshot,
  type JuggleWorkServerClient,
  type JuggleWorkSessionSnapshot,
  type JuggleWorkVerifiedRunIdentity,
  type JuggleWorkVerifiedRunRead,
} from "@/app/lib/jugglework-server";
import { SESSION_HISTORY_PAGE_SIZE } from "./session-history";

/** Supplied by the main host before mounting a candidate workspace. Neither a
 * capability response nor a renderer preference is a runtime selection. */
export type ProductSnapshotSelection = {
  transport: "product-snapshot";
  productClient: Pick<JuggleWorkServerClient, "baseUrl" | "getSessionReadCapabilities" | "getSessionSnapshot"> &
    Partial<Pick<JuggleWorkServerClient, "getVerifiedSessionRun">>;
  /** Aborted when the host revokes or replaces this exact workspace binding. */
  hostSignal: AbortSignal;
  /** Test-only timing override. */
  snapshotPolling?: { activeMs: number; idleMs: number; retryMs: number };
};

export function assertProductSnapshotBinding(workspaceId: string, baseUrl: string) {
  const url = new URL(baseUrl);
  if (!/^[a-zA-Z0-9_-]+$/.test(workspaceId) || workspaceId.startsWith("rem_") ||
      url.origin !== baseUrl || !["http:", "https:"].includes(url.protocol) || !isLoopbackJuggleWorkServerUrl(baseUrl)) {
    throw new Error("Product snapshot sync requires a host-selected local workspace and server origin");
  }
}

/** All reads (including capability checks) run in one workspace flight. A
 * wake during I/O requests one follow-up pass; it never starts a second one. */
export function startProductSnapshotSync(
  workspaceId: string,
  selection: ProductSnapshotSelection,
  publish: (snapshot: JuggleWorkSessionSnapshot, signal: AbortSignal) => void,
  onReconnect: () => void,
  publishRun: (sessionId: string, run: JuggleWorkVerifiedRunRead | undefined) => void,
) {
  const { productClient, hostSignal } = selection;
  const { activeMs, idleMs, retryMs } = selection.snapshotPolling ?? { activeMs: 1_000, idleMs: 3_000, retryMs: 1_000 };
  const lifetime = new AbortController();
  const sessions = new Map<string, AbortController>();
  const confirmedSessions = new Set<string>();
  const runs = new Map<string, { identity: JuggleWorkVerifiedRunIdentity; last?: JuggleWorkVerifiedRunRead; finished?: boolean }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let wakePending = false;
  let verified = false;
  let recheck = false;
  let retryDelay = retryMs;

  function schedule(delay: number) {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (lifetime.signal.aborted || !sessions.size) return;
    timer = setTimeout(() => {
      timer = undefined;
      void poll();
    }, delay);
  }

  function wake() {
    if (running) wakePending = true;
    else schedule(0);
  }

  function reconnect() {
    recheck = true;
    wake();
  }

  async function poll() {
    if (running || lifetime.signal.aborted || !sessions.size) return;
    running = true;
    let delay = idleMs;
    try {
      const reconnecting = !verified || recheck;
      if (reconnecting) {
        recheck = false;
        verified = false;
        confirmedSessions.clear();
        const capability = await productClient.getSessionReadCapabilities(workspaceId, lifetime.signal);
        lifetime.signal.throwIfAborted();
        if (capability?.mode !== "product-snapshot") throw new Error("Product snapshot capability unavailable");
        verified = true;
      }

      let succeeded = false;
      let failed = false;
      // Don't start a new read before the previous one settles, even if it is
      // slow to honour cancellation. Recheck the target before dispatching.
      for (const [sessionId, session] of [...sessions]) {
        const signal = AbortSignal.any([lifetime.signal, session.signal]);
        if (signal.aborted) continue;
        try {
          const response = await productClient.getSessionSnapshot(workspaceId, sessionId, {
            limit: SESSION_HISTORY_PAGE_SIZE, signal, localSessionRead: true,
          });
          signal.throwIfAborted();
          const { item } = validateSessionSnapshot(response, sessionId);
          if (!item.messagePage) throw new Error("Missing product snapshot history page");
          publish(item, signal);
          signal.throwIfAborted();
          confirmedSessions.add(sessionId);
          succeeded = true;
          if (item.status.type !== "idle") delay = activeMs;
        } catch {
          if (!signal.aborted) {
            confirmedSessions.delete(sessionId);
            failed = true;
          }
        }
        const run = runs.get(sessionId);
        if (signal.aborted || !confirmedSessions.has(sessionId) || !run || run.finished || !productClient.getVerifiedSessionRun) continue;
        delay = Math.min(delay, activeMs);
        try {
          const evidence = await productClient.getVerifiedSessionRun(run.identity, signal);
          signal.throwIfAborted();
          if (runs.get(sessionId) !== run) continue;
          if (run.last && (evidence.messageId !== run.last.messageId || evidence.startedAt !== run.last.startedAt ||
              evidence.revision < run.last.revision || evidence.updatedAt < run.last.updatedAt ||
              (run.last.state === "delivered" && (evidence.state === "admitted" || evidence.state === "unconfirmed")))) continue;
          run.last = evidence;
          run.finished = evidence.state === "completed" || evidence.state === "failed" || evidence.state === "aborted";
          publishRun(sessionId, evidence);
        } catch {
          // A run read cannot settle from an idle snapshot or force a write.
          // Keep the last exact evidence and retry only through the same binding.
        }
      }
      if (lifetime.signal.aborted) return;
      if (failed) throw new Error("Product snapshot read failed");
      retryDelay = retryMs;
      if (reconnecting && succeeded && !recheck) onReconnect();
    } catch {
      // Keep last verified data. An error is neither idle nor permission to
      // connect a different transport. Recheck the same capability next time.
      verified = false;
      delay = retryDelay;
      retryDelay = Math.min(30_000, retryDelay * 2);
    } finally {
      running = false;
      const nextDelay = wakePending ? 0 : delay;
      wakePending = false;
      schedule(nextDelay);
    }
  }

  function dispose() {
    lifetime.abort();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    sessions.clear();
    confirmedSessions.clear();
    runs.clear();
    wakePending = false;
    hostSignal.removeEventListener("abort", dispose);
    if (typeof window !== "undefined") window.removeEventListener("online", reconnect);
  }

  if (hostSignal.aborted) dispose();
  else {
    hostSignal.addEventListener("abort", dispose, { once: true });
    if (typeof window !== "undefined") window.addEventListener("online", reconnect);
  }

  return {
    track(sessionId: string) {
      if (lifetime.signal.aborted) return;
      sessions.set(sessionId, new AbortController());
      wake();
    },
    untrack(sessionId: string) {
      sessions.get(sessionId)?.abort();
      sessions.delete(sessionId);
      confirmedSessions.delete(sessionId);
      if (!sessions.size && timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
    canSubmit(sessionId: string) {
      const run = runs.get(sessionId);
      return !lifetime.signal.aborted && verified && !recheck && confirmedSessions.has(sessionId) && (!run || run.finished === true);
    },
    watchRun(identity: JuggleWorkVerifiedRunIdentity) {
      if (lifetime.signal.aborted || !sessions.has(identity.sessionId) || identity.workspaceId !== workspaceId || !productClient.getVerifiedSessionRun) return;
      const previous = runs.get(identity.sessionId);
      if (previous && previous.identity.generation >= identity.generation) return;
      runs.set(identity.sessionId, { identity });
      publishRun(identity.sessionId, undefined);
      wake();
    },
    wake,
    dispose,
  };
}
