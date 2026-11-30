import { expect, test } from "bun:test";
import {
  parseAnnotationEvent, parseAnnotationSnapshot,
  type AnnotationEvent, type AnnotationEventsPage, type AnnotationPayload, type AnnotationSnapshot, type AnnotationSourceKey,
} from "@jugglework/types/meeting-annotation";
import { AnnotationTransportError, type AnnotationTransport } from "../src/react-app/domains/meeting/collaboration/transport";
import { createAnnotationSession, type AnnotationSessionState } from "../src/react-app/domains/meeting/collaboration/session";

const key: AnnotationSourceKey = { schemaVersion: 1, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1" };
const SELF = "sess-a";

function snapshot(revision: number, overrides: Record<string, unknown> = {}): AnnotationSnapshot {
  const parsed = parseAnnotationSnapshot({
    ...key, revision, permissionVersion: 1, participantsAllowed: true, status: "active", clearRevision: 0,
    presentedRevision: 0, ownerUserId: "ua", ownerSessionId: SELF, kind: "window", width: 800, height: 600,
    elements: [], myUndo: [], myActorSeq: 0, ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}
function event(revision: number, payload: AnnotationPayload = { type: "clear" }, session = "sess-b", opId = `op-${revision}`): AnnotationEvent {
  const parsed = parseAnnotationEvent({ ...key, revision, actorUserId: session === "system" ? "system" : "ub", actorSessionId: session, opId, payload });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}
const page = (events: AnnotationEvent[], throughRevision = events.at(-1)?.revision ?? 0, hasMore = false): AnnotationEventsPage =>
  ({ events, throughRevision, hasMore });
const notice = (revision: number, overrides: Record<string, unknown> = {}) =>
  ({ schemaVersion: 1 as const, kind: "annotation" as const, meetingId: key.meetingId, resourceId: key.sourceId, epoch: key.sourceEpoch, revision, ...overrides });

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Each transport call waits on a queued scripted reply, so the test controls ordering.
function harness() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const replies: Record<string, Array<() => Promise<unknown>>> = { snapshot: [], events: [], submit: [], control: [], renewLease: [] };
  const pending: Record<string, Array<Deferred<unknown>>> = { snapshot: [], events: [], submit: [], control: [], renewLease: [] };
  const call = (method: string) => (...args: unknown[]) => {
    calls.push({ method, args });
    const scripted = replies[method].shift();
    if (scripted) return scripted();
    const d = deferred<unknown>();
    pending[method].push(d);
    return d.promise;
  };
  let disposed = false;
  const transport: AnnotationTransport = {
    // The session never discovers or creates sources; the store does.
    capabilities: () => Promise.reject(new Error("session must not call capabilities")),
    createSource: () => Promise.reject(new Error("session must not call createSource")),
    listSources: () => Promise.reject(new Error("session must not call listSources")),
    snapshot: call("snapshot") as AnnotationTransport["snapshot"],
    events: call("events") as AnnotationTransport["events"],
    submit: call("submit") as AnnotationTransport["submit"],
    control: call("control") as AnnotationTransport["control"],
    renewLease: call("renewLease") as AnnotationTransport["renewLease"],
    dispose: () => { disposed = true; },
  };
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let now = 0, nextId = 1;
  const clock = {
    setTimeout(fn: () => void, ms: number) { const id = nextId++; timers.push({ at: now + ms, fn, id }); return id; },
    clearTimeout(id: unknown) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
  };
  const states: AnnotationSessionState[] = [];
  const applied: number[] = [];
  const session = createAnnotationSession({
    transport, clock, selfSessionId: SELF, key,
    onState: state => states.push(state),
    onApply: revision => applied.push(revision),
  });
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return {
    session, calls, states, transport, isDisposed: () => disposed,
    reply(method: string, value: unknown) { replies[method].push(() => Promise.resolve(value)); },
    fail(method: string, error: unknown) { replies[method].push(() => Promise.reject(error)); },
    pending, flush,
    last: () => states.at(-1)!,
    /** Every revision the session moved through, in order: the snapshot, then each applied event. */
    appliedRevisions: () => [...applied],
    async advance(ms: number) {
      now += ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > now) break;
        timers.shift();
        due.fn();
        await flush();
      }
      await flush();
    },
    timerCount: () => timers.length,
    count: (method: string) => calls.filter(c => c.method === method).length,
  };
}
const err = (status: number, code: string, retryAfterMs?: number) => new AnnotationTransportError(status, code, retryAfterMs);

test("starts disabled-then-syncing and becomes ready only after replaying to the latest revision", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([event(11)], 11, true));
  h.reply("events", page([event(12)]));
  h.reply("events", page([], 12));
  await h.session.open();
  expect(h.states[0].status).toBe("syncing");
  expect(h.last().status).toBe("ready");
  expect(h.last().collab?.revision).toBe(12);
  expect(h.appliedRevisions()).toEqual([10, 11, 12]);
});

test("out-of-order notices trigger one catch-up and every revision is applied once", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  h.session.receiveNotice(notice(12));
  h.session.receiveNotice(notice(11));
  await h.flush();
  expect(h.count("events")).toBe(2);
  h.pending.events[0].resolve(page([event(11), event(12)]));
  await h.flush();
  expect(h.last().collab?.revision).toBe(12);
  expect(h.count("events")).toBe(2); // no extra fetch: revision 12 already covers both notices
  expect(h.appliedRevisions()).toEqual([10, 11, 12]);
});

test("a notice arriving during a fetch schedules exactly one follow-up fetch", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  h.session.receiveNotice(notice(11));
  await h.flush();
  h.session.receiveNotice(notice(12));
  h.session.receiveNotice(notice(13));
  await h.flush();
  expect(h.count("events")).toBe(2);
  h.pending.events[0].resolve(page([event(11)]));
  await h.flush();
  expect(h.count("events")).toBe(3);
  h.pending.events[1].resolve(page([event(12), event(13)]));
  await h.flush();
  expect(h.last().collab?.revision).toBe(13);
  expect(h.count("events")).toBe(3);
});

test("notices for another meeting, source or epoch are ignored", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  for (const changed of [{ meetingId: "m2" }, { resourceId: "src2" }, { epoch: "ep2" }, { kind: "whiteboard" }, { revision: 10 }])
    h.session.receiveNotice(notice(20, changed));
  await h.flush();
  expect(h.count("events")).toBe(1);
});

test("polls every 2 seconds while ready, as a fallback for lost notices", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  h.reply("events", page([event(11)]));
  await h.advance(1999);
  expect(h.count("events")).toBe(1);
  await h.advance(1);
  expect(h.count("events")).toBe(2);
  expect(h.last().collab?.revision).toBe(11);
});

test("a gap or snapshot_required during catch-up refetches the snapshot", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  h.reply("events", page([event(12)]));            // server skipped 11: local state can no longer be trusted
  h.reply("snapshot", snapshot(12));
  h.reply("events", page([], 12));
  h.session.receiveNotice(notice(12));
  await h.flush();
  expect(h.count("snapshot")).toBe(2);
  expect(h.last().status).toBe("ready");
  expect(h.last().collab?.revision).toBe(12);

  h.fail("events", err(409, "snapshot_required"));
  h.reply("snapshot", snapshot(20));
  h.reply("events", page([], 20));
  h.session.receiveNotice(notice(20));
  await h.flush();
  expect(h.count("snapshot")).toBe(3);
  expect(h.last().collab?.revision).toBe(20);
});

test("submit assigns consecutive actorSeq and applies the returned event in order", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  const first = h.session.submit({ type: "clear" });
  const second = h.session.submit({ type: "clear" });
  await h.flush();
  const submits = h.calls.filter(c => c.method === "submit").map(c => c.args[1] as { actorSeq: number; opId: string; permissionVersion: number });
  expect(submits.length).toBe(1); // submissions are serialized
  expect(submits[0]).toMatchObject({ actorSeq: 1, permissionVersion: 1 });
  h.pending.submit[0].resolve(event(11, { type: "clear" }, SELF, submits[0].opId));
  await h.flush();
  expect(await first).toBe("accepted");
  const next = h.calls.filter(c => c.method === "submit").map(c => c.args[1] as { actorSeq: number; opId: string });
  expect(next[1].actorSeq).toBe(2);
  expect(next[1].opId).not.toBe(next[0].opId);
  h.pending.submit[1].resolve(event(12, { type: "clear" }, SELF, next[1].opId));
  expect(await second).toBe("accepted");
  expect(h.last().collab?.revision).toBe(12);
});

test("submitDetailed reports the revision the server gave the accepted operation", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  const result = h.session.submitDetailed({ type: "clear" });
  await h.flush();
  const sent = h.calls.find(c => c.method === "submit")!.args[1] as { opId: string };
  h.pending.submit[0].resolve(event(11, { type: "clear" }, SELF, sent.opId));
  expect(await result).toEqual({ outcome: "accepted", revision: 11 });
  const rejected = h.session.submitDetailed({ type: "clear" });
  await h.flush();
  h.pending.submit[1].reject(err(403, "forbidden"));
  expect(await rejected).toEqual({ outcome: "rejected" });
});

test("the snapshot's presentedRevision is kept, and refreshPresented reads it again without replaying events", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10, { presentedRevision: 4 }));
  h.reply("events", page([], 10));
  await h.session.open();
  expect(h.last().presentedRevision).toBe(4);
  const events = h.count("events");
  h.reply("snapshot", snapshot(10, { presentedRevision: 9 }));
  await h.session.refreshPresented();
  expect(h.last().presentedRevision).toBe(9);
  expect(h.count("snapshot")).toBe(2);
  expect(h.count("events")).toBe(events);                 // a presented report is not an event
});

test("refreshPresented never moves presentedRevision backwards and ignores a failed read", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10, { presentedRevision: 9 }));
  h.reply("events", page([], 10));
  await h.session.open();
  h.reply("snapshot", snapshot(10, { presentedRevision: 3 }));   // an older read arriving late
  await h.session.refreshPresented();
  expect(h.last().presentedRevision).toBe(9);
  h.fail("snapshot", err(0, "unknown_outcome"));
  await h.session.refreshPresented();                    // a transient failure is not an error state
  expect(h.last().presentedRevision).toBe(9);
  expect(h.last().status).toBe("ready");
});

test("a submit result ahead of local state is applied after catching up, never out of order", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  const result = h.session.submit({ type: "clear" });
  await h.flush();
  const opId = (h.calls.find(c => c.method === "submit")!.args[1] as { opId: string }).opId;
  h.reply("events", page([event(11), event(12, { type: "clear" }, SELF, opId)]));
  h.pending.submit[0].resolve(event(12, { type: "clear" }, SELF, opId));
  expect(await result).toBe("accepted");
  expect(h.last().collab?.revision).toBe(12);
  expect(h.appliedRevisions()).toEqual([10, 11, 12]);
});

test("an unknown outcome retries the identical request with the same opId and actorSeq", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  h.fail("submit", err(0, "unknown_outcome"));
  h.fail("submit", err(503, "internal"));
  const result = h.session.submit({ type: "clear" });
  await h.flush();
  await h.advance(1000);
  await h.advance(2000);
  const attempts = h.calls.filter(c => c.method === "submit").map(c => c.args[1]);
  expect(attempts.length).toBe(3);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[2]).toEqual(attempts[0]);
  h.pending.submit[0].resolve(event(11, { type: "clear" }, SELF, (attempts[0] as { opId: string }).opId));
  expect(await result).toBe("accepted");
});

test("permission and sequence conflicts resync and reject the operation", async () => {
  for (const code of ["permission_changed", "sequence_gap"]) {
    const h = harness();
    h.reply("snapshot", snapshot(10));
    h.reply("events", page([], 10));
    await h.session.open();
    h.fail("submit", err(409, code));
    // The server's view: permission bumped, and it has already accepted 4 operations from us.
    h.reply("snapshot", snapshot(11, { permissionVersion: 2, myActorSeq: 4 }));
    h.reply("events", page([], 11));
    expect(await h.session.submit({ type: "clear" })).toBe("rejected");
    expect(h.count("snapshot")).toBe(2);
    expect(h.last().status).toBe("ready");
    // The next operation uses the refreshed permission version and continues the server's sequence.
    h.reply("submit", event(12, { type: "clear" }, SELF, "x"));
    void h.session.submit({ type: "clear" });
    await h.flush();
    const sent = h.calls.filter(c => c.method === "submit").at(-1)!.args[1] as { permissionVersion: number; actorSeq: number };
    expect(sent.permissionVersion).toBe(2);
    expect(sent.actorSeq).toBe(5);
  }
});

test("a reopened session continues the actorSeq the server already accepted", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10, { myActorSeq: 7 }));
  h.reply("events", page([], 10));
  await h.session.open();
  void h.session.submit({ type: "clear" });
  await h.flush();
  expect((h.calls.find(c => c.method === "submit")!.args[1] as { actorSeq: number }).actorSeq).toBe(8);
});

test("an event from another source or epoch in a page rebuilds from a snapshot", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  const foreign = parseAnnotationEvent({ ...key, sourceEpoch: "ep2", revision: 11, actorUserId: "ub", actorSessionId: "sess-b", opId: "op-11", payload: { type: "clear" } });
  if (!foreign.ok) throw new Error(foreign.reason);
  h.reply("events", page([foreign.value]));
  h.reply("snapshot", snapshot(11));
  h.reply("events", page([], 11));
  h.session.receiveNotice(notice(11));
  await h.flush();
  expect(h.count("snapshot")).toBe(2);
  expect(h.appliedRevisions()).toEqual([10, 11]);
});

test("closing while a submit is in flight ignores its late result", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  const result = h.session.submit({ type: "clear" });
  await h.flush();
  const statesBefore = h.states.length;
  h.session.close();
  const opId = (h.calls.find(c => c.method === "submit")!.args[1] as { opId: string }).opId;
  h.pending.submit[0].resolve(event(11, { type: "clear" }, SELF, opId));
  expect(await result).toBe("rejected");
  expect(h.appliedRevisions()).toEqual([10]);
  expect(h.states.slice(statesBefore).every(s => s.status === "closed")).toBe(true);
});

test("forbidden and oversized operations are rejected without resync", async () => {
  for (const [status, code] of [[403, "forbidden"], [413, "meeting_collab_too_large"], [400, "invalid_request"]] as const) {
    const h = harness();
    h.reply("snapshot", snapshot(10));
    h.reply("events", page([], 10));
    await h.session.open();
    h.fail("submit", err(status, code));
    expect(await h.session.submit({ type: "clear" })).toBe("rejected");
    expect(h.count("snapshot")).toBe(1);
    expect(h.last().status).toBe("ready");
  }
});

test("rate limiting backs off by Retry-After and then retries the same request", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  h.fail("submit", err(429, "meeting_collab_rate_limited", 3000));
  const result = h.session.submit({ type: "clear" });
  await h.flush();
  await h.advance(2999);
  expect(h.count("submit")).toBe(1);
  await h.advance(1);
  expect(h.count("submit")).toBe(2);
  h.pending.submit[0].resolve(event(11, { type: "clear" }, SELF, (h.calls.find(c => c.method === "submit")!.args[1] as { opId: string }).opId));
  expect(await result).toBe("accepted");
});

test("Retry-After is a lower bound: repeated rate limits keep lengthening the wait", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  // The server always says "Retry-After: 1"; exponential backoff must still grow past it.
  for (let i = 0; i < 4; i++) h.fail("submit", err(429, "meeting_collab_rate_limited", 1000));
  void h.session.submit({ type: "clear" });
  await h.flush();
  const at: number[] = [];
  let elapsed = 0;
  while (h.count("submit") < 5 && elapsed < 60_000) {
    const before = h.count("submit");
    await h.advance(500);
    elapsed += 500;
    if (h.count("submit") > before) at.push(elapsed);
  }
  const gaps = at.map((t, i) => t - (i === 0 ? 0 : at[i - 1]));
  expect(gaps).toEqual([1000, 2000, 4000, 8000]);
});

test("authentication and session failures stop the session and cancel pending work", async () => {
  // Any 401 stops, whatever its code; meeting_session_invalid stops whatever its status.
  for (const [status, code] of [[401, "unauthorized"], [401, "token_expired"], [403, "meeting_session_invalid"]] as const) {
    const h = harness();
    h.reply("snapshot", snapshot(10));
    h.reply("events", page([], 10));
    await h.session.open();
    h.fail("events", err(status, code));
    h.session.receiveNotice(notice(11));
    await h.flush();
    expect(h.last().status).toBe("stopped");
    expect(h.last().reason).toBe(code);
    expect(h.timerCount()).toBe(0);
    expect(await h.session.submit({ type: "clear" })).toBe("rejected");
  }
});

test("a gone source or a system close event closes the session", async () => {
  const gone = harness();
  gone.reply("snapshot", snapshot(10));
  gone.reply("events", page([], 10));
  await gone.session.open();
  gone.fail("events", err(410, "meeting_closed"));
  gone.session.receiveNotice(notice(11));
  await gone.flush();
  expect(gone.last().status).toBe("closed");

  const system = harness();
  system.reply("snapshot", snapshot(10));
  system.reply("events", page([], 10));
  await system.session.open();
  system.reply("events", page([event(11, { type: "close", reason: "lease-expired" }, "system", "sys-11")]));
  system.session.receiveNotice(notice(11));
  await system.flush();
  expect(system.last().status).toBe("closed");
  // The close event's reason is reported so the UI can explain why annotation ended.
  expect(system.last().reason).toBe("lease-expired");
  expect(system.timerCount()).toBe(0);
  expect(await system.session.submit({ type: "clear" })).toBe("rejected");
});

test("paused sources reject input but keep syncing", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  h.reply("events", page([event(11, { type: "pause", reason: "minimized" })]));
  h.session.receiveNotice(notice(11));
  await h.flush();
  expect(h.last().status).toBe("paused");
  expect(await h.session.submit({ type: "clear" })).toBe("rejected");
  expect(h.count("submit")).toBe(0);
  h.reply("events", page([event(12, { type: "resume" })]));
  await h.advance(2000);
  expect(h.last().status).toBe("ready");
});

test("close disposes the transport, clears timers and ignores late replies", async () => {
  const h = harness();
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  await h.session.open();
  h.session.receiveNotice(notice(11));
  await h.flush();
  const before = h.states.length;
  h.session.close();
  expect(h.isDisposed()).toBe(true);
  expect(h.timerCount()).toBe(0);
  h.pending.events[0].resolve(page([event(11)]));
  await h.flush();
  expect(h.states.length).toBe(before + 1); // only the close notification
  expect(h.last().status).toBe("closed");
  await h.advance(10_000);
  expect(h.count("events")).toBe(2);
});

test("retry backoff doubles from 1s and is capped at 15s", async () => {
  const h = harness();
  const delays: number[] = [];
  let elapsed = 0;
  for (let i = 0; i < 6; i++) {
    h.fail("snapshot", err(503, "unavailable"));
  }
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  void h.session.open();
  await h.flush();
  // Step 1ms at a time and record when each retry fires.
  while (h.count("snapshot") < 7 && elapsed < 60_000) {
    const before = h.count("snapshot");
    await h.advance(1000);
    elapsed += 1000;
    if (h.count("snapshot") > before) delays.push(elapsed);
  }
  const gaps = delays.map((at, i) => at - (i === 0 ? 0 : delays[i - 1]));
  expect(gaps).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
});

test("a failed initial snapshot retries with backoff and stays syncing", async () => {
  const h = harness();
  h.fail("snapshot", err(0, "unknown_outcome"));
  h.reply("snapshot", snapshot(10));
  h.reply("events", page([], 10));
  const opened = h.session.open();
  await h.flush();
  expect(h.last().status).toBe("syncing");
  await h.advance(1000);
  await opened;
  expect(h.last().status).toBe("ready");
  expect(h.count("snapshot")).toBe(2);
});
