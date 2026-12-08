import { expect, test } from "bun:test";
import {
  parseAnnotationEvent, parseAnnotationSnapshot,
  type AnnotationEvent, type AnnotationSnapshot, type MeetingCollabNotice,
} from "@jugglework/types/meeting-annotation";
import type { MeetingAnnotationCollabEvent } from "@jugglework/types/desktop-ipc";
import { AnnotationTransportError, type AnnotationTransport } from "../src/react-app/domains/meeting/collaboration/transport";
import { OWNER_LEASE_INTERVAL_MS, openSharerSource } from "../src/react-app/domains/meeting/collaboration/sharer-source";

const SELF = "sess-a";
const base = { schemaVersion: 1 as const, meetingId: "m1", sourceId: "id-1", sourceEpoch: "ep1" };

function snapshot(revision: number, overrides: Record<string, unknown> = {}): AnnotationSnapshot {
  const parsed = parseAnnotationSnapshot({
    ...base, revision, permissionVersion: 1, participantsAllowed: false, status: "active", clearRevision: 0,
    presentedRevision: 0, ownerUserId: "ua", ownerSessionId: SELF, kind: "screen", width: 1920, height: 1080,
    elements: [], myUndo: [], myActorSeq: 0, ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}
const stroke = (id: string) => ({ type: "stroke", id, color: "#ef4444", size: 4, highlight: false, points: [0.1, 0.1, 0.2, 0.2] });
function addEvent(revision: number, id: string): AnnotationEvent {
  const parsed = parseAnnotationEvent({ ...base, revision, actorUserId: "ua", actorSessionId: SELF, opId: `op-${revision}`,
    payload: { type: "add", element: { ...stroke(id), authorUserId: "ua", authorSessionId: SELF, createdRevision: revision } } });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}
function closeEvent(revision: number): AnnotationEvent {
  const parsed = parseAnnotationEvent({ ...base, revision, actorUserId: "system", actorSessionId: "system", opId: `op-${revision}`,
    payload: { type: "close", reason: "lease-expired" } });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

function harness(options: { createFailures?: unknown[] } = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  let revision = 0;
  let pendingEvents: AnnotationEvent[] = [];
  const createFailures = [...(options.createFailures ?? [])];
  let disposed = false;
  let status: "active" | "paused" = "active";
  const transport: AnnotationTransport = {
    capabilities: async () => ({ enabled: true, leaseTtlMs: 15_000 }),
    async createSource(...args) {
      calls.push({ method: "createSource", args });
      const failure = createFailures.shift();
      if (failure) throw failure;
      return snapshot(0);
    },
    listSources: async () => [],
    async snapshot(...args) { calls.push({ method: "snapshot", args }); return snapshot(revision, { status }); },
    async events(_key, after) {
      calls.push({ method: "events", args: [after] });
      const events = pendingEvents.filter(e => e.revision > after);
      return { events, throughRevision: Math.max(after, ...events.map(e => e.revision)), hasMore: false };
    },
    async submit(_key, input) {
      calls.push({ method: "submit", args: [input] });
      const event = addEvent(++revision, (input.operation as { element: { id: string } }).element.id);
      pendingEvents.push(event);
      return { ...event, opId: input.opId };
    },
    async control(_key, input) {
      calls.push({ method: "control", args: [input] });
      if (input.action === "pause") { status = "paused"; revision++; pendingEvents.push(parseAnnotationEvent({ ...base, revision, actorUserId: "ua", actorSessionId: SELF, opId: `c-${revision}`, payload: { type: "pause", reason: input.reason } }).value as AnnotationEvent); }
      if (input.action === "resume") { status = "active"; revision++; pendingEvents.push(parseAnnotationEvent({ ...base, revision, actorUserId: "ua", actorSessionId: SELF, opId: `c-${revision}`, payload: { type: "resume" } }).value as AnnotationEvent); }
      return snapshot(revision, { status });
    },
    async renewLease(...args) { calls.push({ method: "renewLease", args }); },
    dispose: () => { disposed = true; },
  };
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let now = 0, nextId = 1;
  const clock = {
    setTimeout(fn: () => void, ms: number) { const id = nextId++; timers.push({ at: now + ms, fn, id }); return id; },
    clearTimeout(id: unknown) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
  };
  let noticeListener: ((notice: MeetingCollabNotice) => void) | null = null;
  const ended: string[] = [];
  let ids = 0;
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const open = () => openSharerSource({
    meetingId: "m1", selfSessionId: SELF, kind: "screen", width: 1920, height: 1080, transport, clock,
    newId: () => `id-${++ids}`,
    subscribeNotices: receive => { noticeListener = receive; return () => { noticeListener = null; }; },
    onEnded: reason => ended.push(reason),
  });
  // Canvas I/O fake: the test decides when each write is ACKed.
  const writes: Array<{ revision: number; ids: string[]; resolve(result: { ok: boolean; reason?: string }): void }> = [];
  let canvasListener: ((event: MeetingAnnotationCollabEvent) => void) | null = null;
  const canvas = {
    collabId: "c1",
    write: (input: { revision: number; scene: { elements: Array<{ id: string }> } }) =>
      new Promise<{ ok: boolean; reason?: string }>(resolve => writes.push({ revision: input.revision, ids: input.scene.elements.map(e => e.id), resolve })),
    events: (callback: (event: MeetingAnnotationCollabEvent) => void) => { canvasListener = callback; return () => { canvasListener = null; }; },
  };
  return {
    calls, open, ended, flush, canvas, writes, isDisposed: () => disposed,
    method: (name: string) => calls.filter(c => c.method === name),
    controls: () => calls.filter(c => c.method === "control").map(c => c.args[0] as { action: string; revision?: number; reason?: string }),
    notice: (notice: MeetingCollabNotice) => noticeListener?.(notice),
    hasNoticeListener: () => noticeListener !== null,
    canvasOp: (event: MeetingAnnotationCollabEvent) => canvasListener?.(event),
    hasCanvasListener: () => canvasListener !== null,
    serverEvent(event: AnnotationEvent) { revision = event.revision; pendingEvents.push(event); },
    // Moves time to each due timer in turn, so timers that reschedule themselves fire at their real times.
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > target) break;
        timers.shift();
        now = due.at;
        due.fn();
        await flush();
      }
      now = target;
      await flush();
    },
  };
}

test("creation retries an unknown outcome with the same sourceId and requestId", async () => {
  const h = harness({ createFailures: [new AnnotationTransportError(0, "unknown_outcome"), new AnnotationTransportError(503, "unavailable")] });
  const source = await h.open();
  const requests = h.method("createSource").map(c => c.args[1]);
  expect(requests).toHaveLength(3);
  expect(new Set(requests.map(r => JSON.stringify(r))).size).toBe(1);
  expect(requests[0]).toMatchObject({ kind: "screen", width: 1920, height: 1080 });
  expect(source.key).toEqual(base);
  source.close("owner");
});

test("a definite creation failure is not retried and releases the transport", async () => {
  const h = harness({ createFailures: [new AnnotationTransportError(409, "meeting_changed")] });
  await expect(h.open()).rejects.toThrow();
  expect(h.method("createSource")).toHaveLength(1);
  expect(h.isDisposed()).toBe(true);
});

test("the owner lease is renewed every 5 seconds until close", async () => {
  const h = harness();
  const source = await h.open();
  await h.advance(OWNER_LEASE_INTERVAL_MS * 3);
  expect(h.method("renewLease")).toHaveLength(3);
  source.close("owner");
  await h.flush();
  await h.advance(OWNER_LEASE_INTERVAL_MS * 3);
  expect(h.method("renewLease")).toHaveLength(3);
});

test("the canvas diagnostics hook reaches the canvas binding", async () => {
  const h = harness();
  const source = await h.open();
  const entries: Array<Record<string, unknown>> = [];
  source.attachCanvas({ ...h.canvas, diagnose: entry => entries.push(entry) });
  await h.flush();
  // The source feeds its state to the new canvas binding at once; the first scene is sent and waits for the canvas.
  expect(entries.map(e => e.step)).toEqual(["feed", "send"]);
});

test("close sends close with its reason, then stops everything without reporting an end", async () => {
  const h = harness();
  const source = await h.open();
  source.attachCanvas(h.canvas);
  expect(h.hasNoticeListener()).toBe(true);
  source.close("resized");
  await h.flush();
  expect(h.controls().at(-1)).toMatchObject({ action: "close", reason: "resized" });
  expect(h.hasNoticeListener()).toBe(false);
  expect(h.hasCanvasListener()).toBe(false);
  expect(h.isDisposed()).toBe(true);
  expect(h.ended).toEqual([]);
  const polls = h.method("events").length;
  await h.advance(10_000);
  expect(h.method("events")).toHaveLength(polls);
});

test("a server-side close ends the source and is reported once", async () => {
  const h = harness();
  const source = await h.open();
  source.attachCanvas(h.canvas);
  h.serverEvent(closeEvent(1));
  await h.advance(2_000);
  expect(h.ended).toHaveLength(1);
  expect(h.hasCanvasListener()).toBe(false);
  await h.advance(OWNER_LEASE_INTERVAL_MS * 2);
  expect(h.method("renewLease").length).toBeLessThanOrEqual(1);
  source.close("owner");                                  // late close after the end is harmless
  expect(h.controls().some(c => c.action === "close")).toBe(false);
});

test("presented reports the server revision of each confirmed canvas write once, in order", async () => {
  const h = harness();
  const source = await h.open();
  source.attachCanvas(h.canvas);
  await h.flush();
  h.writes.shift()!.resolve({ ok: true });                // initial empty scene at server revision 0
  await h.flush();
  h.canvasOp({ collabId: "c1", kind: "op", op: { kind: "stroke", element: stroke("s1") as never } });
  await h.flush();
  // The optimistic write (still revision 0) and the accepted one (revision 1) are both queued/coalesced.
  while (h.writes.length) { h.writes.shift()!.resolve({ ok: true }); await h.flush(); }
  const presented = h.controls().filter(c => c.action === "presented").map(c => c.revision);
  expect(presented).toEqual([1]);
  source.close("owner");
});

test("a reattached canvas never reports an already presented revision again", async () => {
  const h = harness();
  const source = await h.open();
  source.attachCanvas(h.canvas);
  await h.flush();
  h.canvasOp({ collabId: "c1", kind: "op", op: { kind: "stroke", element: stroke("s1") as never } });
  await h.flush();
  while (h.writes.length) { h.writes.shift()!.resolve({ ok: true }); await h.flush(); }
  source.attachCanvas({ ...h.canvas, collabId: "c2" });   // e.g. the canvas reopened
  await h.flush();
  while (h.writes.length) { h.writes.shift()!.resolve({ ok: true }); await h.flush(); }
  expect(h.controls().filter(c => c.action === "presented").map(c => c.revision)).toEqual([1]);
  source.close("owner");
});

test("pause blocks input immediately and resume restores it", async () => {
  const h = harness();
  const source = await h.open();
  source.attachCanvas(h.canvas);
  await h.flush();
  source.pause("minimized");
  h.canvasOp({ collabId: "c1", kind: "op", op: { kind: "stroke", element: stroke("blocked") as never } });
  await h.flush();
  expect(h.method("submit")).toHaveLength(0);
  expect(h.controls().map(c => c.action)).toContain("pause");
  source.resume();
  await h.advance(2_000);
  h.canvasOp({ collabId: "c1", kind: "op", op: { kind: "stroke", element: stroke("ok") as never } });
  await h.flush();
  expect(h.method("submit")).toHaveLength(1);
  source.close("owner");
});

test("a failed canvas write pauses the source; the canvas closing does not", async () => {
  const h = harness();
  const source = await h.open();
  source.attachCanvas(h.canvas);
  await h.flush();
  h.writes.shift()!.resolve({ ok: false, reason: "invalid-scene" });
  await h.flush();
  expect(h.controls().filter(c => c.action === "pause")).toEqual([expect.objectContaining({ reason: "presentation-failed" })]);
  source.close("owner");

  const g = harness();
  const other = await g.open();
  other.attachCanvas(g.canvas);
  await g.flush();
  g.canvasOp({ collabId: "c1", kind: "closed" });
  await g.flush();
  expect(g.controls().some(c => c.action === "pause")).toBe(false);
  other.close("owner");
});

test("notices for this source wake the session; nothing is processed after close", async () => {
  const h = harness();
  const source = await h.open();
  const before = h.method("events").length;
  h.serverEvent(addEvent(1, "remote"));
  h.notice({ schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId: "id-1", epoch: "ep1", revision: 1 });
  await h.flush();
  expect(h.method("events").length).toBe(before + 1);
  source.close("owner");
  await h.flush();
  expect(h.hasNoticeListener()).toBe(false);
});

test("setParticipantsAllowed sends a permissions control and reports the outcome", async () => {
  const h = harness();
  const source = await h.open();
  expect(await source.setParticipantsAllowed(true)).toBe(true);
  expect(h.controls().at(-1)).toMatchObject({ action: "permissions", participantsAllowed: true });
  source.close("owner");
  expect(await source.setParticipantsAllowed(false)).toBe(false);
  expect(h.controls().filter(c => c.action === "permissions")).toHaveLength(1);
});
