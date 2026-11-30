import { expect, test } from "bun:test";
import {
  parseAnnotationEvent, parseAnnotationSnapshot,
  type AnnotationEvent, type AnnotationSnapshot, type AnnotationSourceSummary, type MeetingCollabNotice,
} from "@jugglework/types/meeting-annotation";
import type { AnnotationTransport } from "../src/react-app/domains/meeting/collaboration/transport";
import { createViewerSource, VIEWER_DISCOVERY_INTERVAL_MS, type ViewerState } from "../src/react-app/domains/meeting/collaboration/viewer-source";

const SELF = "sess-b";
const OWNER = { userId: "ua", sessionId: "sess-a" };
const summary = (epoch: string, overrides: Partial<AnnotationSourceSummary> = {}): AnnotationSourceSummary => ({
  schemaVersion: 1, meetingId: "m1", sourceId: "src1", sourceEpoch: epoch, revision: 0, permissionVersion: 1,
  participantsAllowed: true, status: "active", ownerUserId: OWNER.userId, ownerSessionId: OWNER.sessionId,
  kind: "screen", width: 1920, height: 1080, ...overrides,
});
function snapshot(epoch: string, revision: number, overrides: Record<string, unknown> = {}): AnnotationSnapshot {
  const parsed = parseAnnotationSnapshot({ ...summary(epoch), revision, clearRevision: 0, presentedRevision: 0, elements: [], myUndo: [], myActorSeq: 0, ...overrides });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}
const draft = { id: "s1", type: "stroke" as const, color: "#ef4444" as const, size: 4, highlight: false, points: [0.1, 0.1, 0.2, 0.2] };

function harness() {
  let sources: AnnotationSourceSummary[] = [];
  const snapshots = new Map<string, AnnotationSnapshot>();
  const events = new Map<string, AnnotationEvent[]>();
  const calls: string[] = [];
  const targets: string[] = [];
  const transports: Array<{ disposed: boolean }> = [];
  const makeTransport = (): AnnotationTransport => {
    const record = { disposed: false };
    transports.push(record);
    return {
      capabilities: async () => ({ enabled: true, leaseTtlMs: 15_000 }),
      createSource: () => Promise.reject(new Error("viewer must not create sources")),
      async listSources() { calls.push("list"); return sources; },
      async snapshot(key) { calls.push(`snapshot:${key.sourceEpoch}`); const s = snapshots.get(key.sourceEpoch); if (!s) throw new Error("no snapshot"); return s; },
      async events(key, after) { calls.push(`events:${key.sourceEpoch}`); const list = (events.get(key.sourceEpoch) ?? []).filter(e => e.revision > after); return { events: list, throughRevision: Math.max(after, ...list.map(e => e.revision)), hasMore: false }; },
      async submit(key, input) {
        calls.push(`submit:${key.sourceEpoch}`);
        if (input.operation.type === "undo") targets.push(input.operation.targetOpId);
        const parsed = parseAnnotationEvent({ ...key, revision: 1, actorUserId: "ub", actorSessionId: SELF, opId: input.opId,
          payload: { type: "add", element: { ...draft, authorUserId: "ub", authorSessionId: SELF, createdRevision: 1 } } });
        if (!parsed.ok) throw new Error(parsed.reason);
        return parsed.value;
      },
      control: () => Promise.reject(new Error("viewer must not send control")),
      renewLease: () => Promise.reject(new Error("viewer must not renew the lease")),
      dispose: () => { record.disposed = true; },
    };
  };
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let now = 0, nextId = 1;
  const clock = {
    setTimeout(fn: () => void, ms: number) { const id = nextId++; timers.push({ at: now + ms, fn, id }); return id; },
    clearTimeout(id: unknown) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
  };
  let noticeListener: ((notice: MeetingCollabNotice) => void) | null = null;
  const states: ViewerState[] = [];
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  let ids = 0;
  const viewer = createViewerSource({
    meetingId: "m1", selfSessionId: SELF, owner: OWNER, transport: makeTransport, clock, newId: () => `op-${++ids}`,
    subscribeNotices: receive => { noticeListener = receive; return () => { noticeListener = null; }; },
    onState: state => states.push(state),
  });
  return {
    viewer, calls, states, transports, flush, submittedTargets: () => [...targets],
    last: () => states.at(-1),
    setSources(next: AnnotationSourceSummary[]) { sources = next; },
    setSnapshot(s: AnnotationSnapshot) { snapshots.set(s.sourceEpoch, s); },
    pushEvent(epoch: string, e: AnnotationEvent) { events.set(epoch, [...(events.get(epoch) ?? []), e]); },
    notice: (n: MeetingCollabNotice) => noticeListener?.(n),
    hasNoticeListener: () => noticeListener !== null,
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > target) break;
        timers.shift(); now = due.at; due.fn(); await flush();
      }
      now = target; await flush();
    },
  };
}

test("without a source owned by the sharer there is nothing to draw on", async () => {
  const h = harness();
  h.setSources([summary("other", { ownerSessionId: "someone-else" })]);
  h.viewer.start();
  await h.flush();
  expect(h.last()).toEqual({ status: "none" });
  expect(h.calls.filter(c => c.startsWith("snapshot"))).toEqual([]);
});

test("attaches to the sharer's source; writable only while the owner allows participants", async () => {
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0));
  h.viewer.start();
  await h.flush();
  expect(h.last()).toMatchObject({ status: "ready", writable: true, key: { sourceEpoch: "ep1" }, size: { width: 1920, height: 1080 } });
  expect(await h.viewer.submit({ type: "add", element: draft })).toBe("accepted");
  expect(h.calls).toContain("submit:ep1");
  h.viewer.stop();

  const g = harness();
  g.setSources([summary("ep1", { participantsAllowed: false })]);
  g.setSnapshot(snapshot("ep1", 0, { participantsAllowed: false }));
  g.viewer.start();
  await g.flush();
  expect(g.last()).toMatchObject({ status: "ready", writable: false });
  expect(await g.viewer.submit({ type: "add", element: draft })).toBe("rejected");
  expect(g.calls.some(c => c.startsWith("submit"))).toBe(false);
  g.viewer.stop();
});

test("the state carries the sharer's presentedRevision and can refresh it on demand", async () => {
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0, { presentedRevision: 2 }));
  h.viewer.start();
  await h.flush();
  expect(h.last()).toMatchObject({ status: "ready", presentedRevision: 2 });
  h.setSnapshot(snapshot("ep1", 0, { presentedRevision: 6 }));
  await h.viewer.refreshPresented();
  expect(h.last()).toMatchObject({ status: "ready", presentedRevision: 6 });
  h.viewer.stop();
});

test("submitDetailed returns the accepted revision, and refuses while the sharer has not allowed participants", async () => {
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0));
  h.viewer.start();
  await h.flush();
  expect(await h.viewer.submitDetailed({ type: "add", element: draft })).toEqual({ outcome: "accepted", revision: 1 });
  h.viewer.stop();
  const g = harness();
  g.setSources([summary("ep1", { participantsAllowed: false })]);
  g.setSnapshot(snapshot("ep1", 0, { participantsAllowed: false }));
  g.viewer.start();
  await g.flush();
  expect(await g.viewer.submitDetailed({ type: "add", element: draft })).toEqual({ outcome: "rejected" });
  g.viewer.stop();
});

test("a new epoch replaces the old one (e.g. after a resize) and the old session is released", async () => {
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0));
  h.viewer.start();
  await h.flush();
  // The sharer closed ep1 and opened ep2.
  const closed = parseAnnotationEvent({ schemaVersion: 1, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1", revision: 1, actorUserId: "ua", actorSessionId: OWNER.sessionId, opId: "c1", payload: { type: "close", reason: "resized" } });
  if (!closed.ok) throw new Error(closed.reason);
  h.pushEvent("ep1", closed.value);
  h.setSources([summary("ep2", { width: 1280, height: 720 })]);
  h.setSnapshot(snapshot("ep2", 0, { width: 1280, height: 720 }));
  await h.advance(VIEWER_DISCOVERY_INTERVAL_MS);
  expect(h.last()).toMatchObject({ status: "ready", key: { sourceEpoch: "ep2" }, size: { width: 1280, height: 720 } });
  // transports: [discovery, ep1 session, ep2 session]
  expect(h.transports.map(t => t.disposed)).toEqual([false, true, false]);
  h.viewer.stop();
});

test("a notice for an unknown epoch of the sharer's source triggers discovery right away", async () => {
  const h = harness();
  h.setSources([]);
  h.viewer.start();
  await h.flush();
  expect(h.last()).toEqual({ status: "none" });
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0));
  const lists = h.calls.filter(c => c === "list").length;
  h.notice({ schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId: "src1", epoch: "ep1", revision: 0 });
  await h.flush();
  expect(h.calls.filter(c => c === "list").length).toBe(lists + 1);
  expect(h.last()).toMatchObject({ status: "ready", key: { sourceEpoch: "ep1" } });
  h.viewer.stop();
});

test("stop releases everything and late replies change nothing", async () => {
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0));
  h.viewer.start();
  await h.flush();
  const count = h.states.length;
  h.viewer.stop();
  await h.advance(VIEWER_DISCOVERY_INTERVAL_MS * 3);
  expect(h.states.length).toBe(count + 1);
  expect(h.last()).toEqual({ status: "none" });
  expect(h.transports.every(t => t.disposed)).toBe(true);
  expect(h.hasNoticeListener()).toBe(false);
  expect(await h.viewer.submit({ type: "add", element: draft })).toBe("rejected");
});

test("discovery keeps polling and a rediscovered epoch is not reopened", async () => {
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0));
  h.viewer.start();
  await h.flush();
  const lists = () => h.calls.filter(c => c === "list").length;
  const before = lists();
  await h.advance(VIEWER_DISCOVERY_INTERVAL_MS * 3);
  expect(lists()).toBe(before + 3);
  // Same epoch every time: one session, never reopened.
  expect(h.calls.filter(c => c === "snapshot:ep1")).toHaveLength(1);
  expect(h.transports).toHaveLength(2);
  h.viewer.stop();
});

test("a closed epoch's session is released when it disappears from the list", async () => {
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0));
  h.viewer.start();
  await h.flush();
  h.setSources([summary("ep2")]);                       // ep1 replaced while its session still looks open
  h.setSnapshot(snapshot("ep2", 0));
  await h.advance(VIEWER_DISCOVERY_INTERVAL_MS);
  expect(h.transports.map(t => t.disposed)).toEqual([false, true, false]);
  h.viewer.stop();
});

test("undo submits the caller's newest undo entry and is unavailable without one", async () => {
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0, { myUndo: [
    { opId: "op-old", revision: 1, addedIds: ["s0"], deletedElements: [] },
    { opId: "op-mine", revision: 2, addedIds: ["s1"], deletedElements: [] },
  ], myActorSeq: 2 }));
  h.viewer.start();
  await h.flush();
  expect(h.last()).toMatchObject({ canUndo: true });
  void h.viewer.undo();
  await h.flush();
  expect(h.calls).toContain("submit:ep1");
  // The newest entry is the target.
  expect(h.submittedTargets()).toEqual(["op-mine"]);
  h.viewer.stop();

  const g = harness();
  g.setSources([summary("ep1")]);
  g.setSnapshot(snapshot("ep1", 0));
  g.viewer.start();
  await g.flush();
  expect(g.last()).toMatchObject({ canUndo: false });
  expect(await g.viewer.undo()).toBe("rejected");
  expect(g.calls.some(c => c.startsWith("submit"))).toBe(false);
  g.viewer.stop();
});

test("a source that vanishes from the list still reports its close reason", async () => {
  // The real server drops a closed source from the list at once. If discovery
  // runs before the session polls, the end reason must not be lost.
  const h = harness();
  h.setSources([summary("ep1")]);
  h.setSnapshot(snapshot("ep1", 0));
  h.viewer.start();
  await h.flush();
  const closed = parseAnnotationEvent({ schemaVersion: 1, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1", revision: 1,
    actorUserId: "ua", actorSessionId: OWNER.sessionId, opId: "c1", payload: { type: "close", reason: "share-stopped" } });
  if (!closed.ok) throw new Error(closed.reason);
  h.pushEvent("ep1", closed.value);
  h.setSources([]);
  // Discovery fires (3 s) before the session's own 2 s poll would have seen it only if
  // the poll is late; force discovery first through a notice for an unknown epoch.
  h.notice({ schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId: "src1", epoch: "other", revision: 0 });
  await h.flush();
  await h.advance(VIEWER_DISCOVERY_INTERVAL_MS);
  expect(h.last()).toEqual({ status: "none", endedReason: "share-stopped" });
  h.viewer.stop();
});
