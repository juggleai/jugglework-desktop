import { afterEach, describe, expect, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import type { UIMessage } from "ai";

import { createJuggleWorkServerClient } from "../src/app/lib/jugglework-server";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import {
  SESSION_EVENT_STREAM_SILENCE_MS,
  __disposeWorkspaceSessionSyncForTest,
  captureSessionSnapshotRevision,
  ensureWorkspaceSessionSync,
  recordSessionSnapshotRevision,
  seedSessionState,
  sessionEventStreamSilent,
  snapshotKey,
  statusKey,
  trackWorkspaceSessionSync,
  transcriptKey,
} from "../src/react-app/domains/session/sync/session-sync";
import { shouldReconcileAfterCoordinatorEnded, shouldSettleStaleRunProjection } from "../src/react-app/domains/session/surface/session-run-recovery";

// Run with --isolate: sibling UI tests mock createClient and session-sync.
afterEach(() => getReactQueryClient().clear());

const encoder = new TextEncoder();
const liveness = { silenceMs: 150, checkMs: 25 };

function requestSignal(request: RequestInfo | URL, init?: RequestInit) {
  return init?.signal ?? (request instanceof Request ? request.signal : undefined);
}

function timeout(ms: number, message: string) {
  return new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), ms));
}

describe("event stream liveness", () => {
  test("silence bound exceeds several OpenCode heartbeat intervals", () => {
    // OpenCode emits server.heartbeat every 10 seconds on a quiet stream.
    expect(SESSION_EVENT_STREAM_SILENCE_MS).toBeGreaterThanOrEqual(30_000);
    expect(sessionEventStreamSilent(0, SESSION_EVENT_STREAM_SILENCE_MS - 1)).toBe(false);
    expect(sessionEventStreamSilent(0, SESSION_EVENT_STREAM_SILENCE_MS)).toBe(true);
  });

  test("SDK reconnect refreshes the product snapshot and settles missed terminal output by stable identity", async () => {
    const originalFetch = globalThis.fetch;
    const root = "http://fixture.invalid";
    const input = { workspaceId: "half-open", baseUrl: `${root}/workspace/half-open/opencode`, juggleworkToken: "fixture", streamLiveness: liveness };
    const sessionId = "session-running";
    const key = snapshotKey(input.workspaceId, sessionId);
    const client = createJuggleWorkServerClient({ baseUrl: root });
    let connections = 0;
    let firstAborted = false;
    let calibrations = 0;
    let settled!: () => void;
    const recovered = new Promise<void>((resolve) => { settled = resolve; });
    globalThis.fetch = (async (request, init) => {
      const url = new URL(request instanceof Request ? request.url : String(request));
      if (url.pathname === "/workspace/half-open/sessions/session-running/snapshot") {
        const complete = connections >= 2;
        return Response.json({ item: {
          session: { id: sessionId, directory: "/fixture" }, status: { type: complete ? "idle" : "busy" }, todos: [],
          messagePage: { hasOlder: false, olderCursor: null },
          messages: [{ info: { id: "reply", sessionID: sessionId, role: "assistant", time: { created: 1, ...(complete ? { completed: 2 } : {}) } },
            parts: [{ id: "text", messageID: "reply", sessionID: sessionId, type: "text", text: complete ? "partial answer recovered" : "partial answer" }] }],
        } });
      }
      expect(url.pathname).toBe("/workspace/half-open/opencode/event");
      const attempt = ++connections;
      const signal = requestSignal(request, init);
      return new Response(new ReadableStream({
        start(controller) {
          signal?.addEventListener("abort", () => {
            if (attempt === 1) firstAborted = true;
            controller.close();
          }, { once: true });
          // Connect once, then go silent without closing or erroring.
          controller.enqueue(encoder.encode('data: {"type":"server.connected"}\n\n'));
        },
      }), { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
    const queryClient = getReactQueryClient();
    const observer = new QueryObserver(queryClient, {
      queryKey: key,
      queryFn: async ({ signal }) => {
        const revision = captureSessionSnapshotRevision(input.workspaceId, sessionId);
        const { item } = await client.getSessionSnapshot(input.workspaceId, sessionId, { signal });
        recordSessionSnapshotRevision(item, revision);
        return item;
      },
      structuralSharing: false,
      retry: false,
    });
    const unsubscribe = observer.subscribe(({ data }) => {
      if (!data) return;
      seedSessionState(input.workspaceId, data);
      if (data.status.type === "idle") settled();
    });
    let releaseWorkspace: (() => void) | undefined;
    let releaseSession: (() => void) | undefined;
    try {
      const initial = await observer.refetch();
      expect(initial.data?.status).toEqual({ type: "busy" });
      expect(queryClient.getQueryData<UIMessage[]>(transcriptKey(input.workspaceId, sessionId))?.[0]?.parts[0])
        .toMatchObject({ text: "partial answer" });
      releaseWorkspace = ensureWorkspaceSessionSync({ ...input, onReconnect: () => { calibrations += 1; } });
      releaseSession = trackWorkspaceSessionSync(input, sessionId);
      await Promise.race([recovered, timeout(4_000, "Replacement connection did not recover the product snapshot")]);
      expect(firstAborted).toBe(true);
      expect(connections).toBe(2);
      expect(calibrations).toBe(2);
      expect(queryClient.getQueryData(statusKey(input.workspaceId, sessionId))).toEqual({ type: "idle" });
      const transcript = queryClient.getQueryData<UIMessage[]>(transcriptKey(input.workspaceId, sessionId));
      expect(transcript?.map(item => item.id)).toEqual(["reply"]);
      expect(transcript?.[0]?.parts).toEqual([expect.objectContaining({ text: "partial answer recovered", state: "done" })]);
    } finally {
      unsubscribe();
      releaseSession?.();
      releaseWorkspace?.();
      __disposeWorkspaceSessionSyncForTest(input);
      globalThis.fetch = originalFetch;
    }
  }, 6_000);

  test("SSE comment heartbeats keep a quiet transport open", async () => {
    const originalFetch = globalThis.fetch;
    const input = { workspaceId: "heartbeat-only", baseUrl: "http://fixture.invalid", juggleworkToken: "fixture", streamLiveness: liveness };
    let connections = 0;
    let aborted = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    globalThis.fetch = (async (request, init) => {
      connections += 1;
      const signal = requestSignal(request, init);
      return new Response(new ReadableStream({
        start(controller) {
          signal?.addEventListener("abort", () => {
            aborted = true;
            clearInterval(heartbeat);
            controller.close();
          }, { once: true });
          controller.enqueue(encoder.encode('data: {"type":"server.connected"}\n\n'));
          // Comment frames never surface as parsed events; only raw bytes prove liveness.
          heartbeat = setInterval(() => controller.enqueue(encoder.encode(": heartbeat\n\n")), 30);
        },
      }), { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
    const release = ensureWorkspaceSessionSync(input);
    try {
      await new Promise((resolve) => setTimeout(resolve, liveness.silenceMs * 4));
      expect(connections).toBe(1);
      expect(aborted).toBe(false);
    } finally {
      clearInterval(heartbeat);
      release();
      __disposeWorkspaceSessionSyncForTest(input);
      globalThis.fetch = originalFetch;
    }
  });
});

describe("coordinator-ended reconciliation", () => {
  const base = {
    activeRunsSucceeded: true,
    previousCoordinatorActive: true,
    coordinatorActive: false,
    liveStatus: "busy",
    activityRunActive: false,
  };

  test("reconciles when the server run list ends while the local status is still busy", () => {
    expect(shouldReconcileAfterCoordinatorEnded(base)).toBe(true);
    expect(shouldReconcileAfterCoordinatorEnded({ ...base, liveStatus: "retry" })).toBe(true);
    expect(shouldReconcileAfterCoordinatorEnded({ ...base, liveStatus: "idle", activityRunActive: true })).toBe(true);
  });

  test("does not reconcile without an observed run end or a stuck local projection", () => {
    expect(shouldReconcileAfterCoordinatorEnded({ ...base, previousCoordinatorActive: false })).toBe(false);
    expect(shouldReconcileAfterCoordinatorEnded({ ...base, coordinatorActive: true })).toBe(false);
    expect(shouldReconcileAfterCoordinatorEnded({ ...base, activeRunsSucceeded: false })).toBe(false);
    expect(shouldReconcileAfterCoordinatorEnded({ ...base, liveStatus: "idle" })).toBe(false);
  });
});

describe("stale run projection settlement", () => {
  const base = {
    activeRunsSucceeded: true,
    coordinatorActive: false,
    snapshotStatus: "idle",
    snapshotUpdatedAt: 200,
    activeRunsUpdatedAt: 100,
    sending: false,
    liveStatus: "busy",
    activityRunActive: true,
  };

  test("settles cached busy without requiring an observed coordinator transition", () => {
    expect(shouldSettleStaleRunProjection(base)).toBe(true);
    expect(shouldSettleStaleRunProjection({ ...base, liveStatus: "retry", activityRunActive: false })).toBe(true);
  });

  test("keeps a new or insufficiently confirmed run active", () => {
    expect(shouldSettleStaleRunProjection({ ...base, coordinatorActive: true })).toBe(false);
    expect(shouldSettleStaleRunProjection({ ...base, sending: true })).toBe(false);
    expect(shouldSettleStaleRunProjection({ ...base, snapshotStatus: "busy" })).toBe(false);
    expect(shouldSettleStaleRunProjection({ ...base, snapshotUpdatedAt: 99 })).toBe(false);
    expect(shouldSettleStaleRunProjection({ ...base, activeRunsSucceeded: false })).toBe(false);
  });
});
