// Three sessions against one in-memory authoritative server: A shares and
// presents, B and C draw concurrently. Every session must converge to the same
// canonical scene and only A may present it. This uses test doubles only; it
// is not video or real-server evidence (see Task 3/8).
import { expect, test } from "bun:test";
import type { MeetingAnnotationCollabEvent } from "@jugglework/types/desktop-ipc";
import { openSharerSource } from "../src/react-app/domains/meeting/collaboration/sharer-source";
import { createViewerSource, type ViewerState } from "../src/react-app/domains/meeting/collaboration/viewer-source";
import { createViewerStage } from "../src/react-app/domains/meeting/collaboration/stage";
import { createFakeAnnotationServer } from "./helpers/fake-annotation-server";

const A = { userId: "ua", sessionId: "sess-a" };
const B = { userId: "ub", sessionId: "sess-b" };
const C = { userId: "uc", sessionId: "sess-c" };
const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
const sorted = (ids: readonly string[]) => [...ids].sort();

async function setup() {
  // C is the meeting host in these tests.
  const server = createFakeAnnotationServer("m1", { hostSessionId: C.sessionId });
  let ids = 0;
  const newId = () => `id${++ids}`;
  // Canvas fake that ACKs every write right away and records what A drew.
  const drawn: string[][] = [];
  let canvasListener: ((event: MeetingAnnotationCollabEvent) => void) | null = null;
  const ended: string[] = [];
  const sharer = await openSharerSource({
    meetingId: "m1", selfSessionId: A.sessionId, kind: "screen", width: 1920, height: 1080,
    transport: server.transportFor(A), subscribeNotices: server.subscribe, onEnded: reason => ended.push(reason), newId,
  });
  sharer.attachCanvas({
    collabId: "c1",
    write: async input => { drawn.push(input.scene.elements.map(e => e.id)); return { ok: true }; },
    events: callback => { canvasListener = callback; return () => { canvasListener = null; }; },
  });
  const viewer = (who: typeof B) => {
    const states: ViewerState[] = [];
    const source = createViewerSource({
      meetingId: "m1", selfSessionId: who.sessionId, owner: A, newId,
      transport: () => server.transportFor(who), subscribeNotices: server.subscribe, onState: s => states.push(s),
    });
    const stage = createViewerStage({ submit: op => source.submit(op), onPreview: () => {}, newId });
    source.start();
    return { source, stage, states, last: () => states.at(-1)! };
  };
  return { server, sharer, drawn, viewer, canvasOp: (e: MeetingAnnotationCollabEvent) => canvasListener?.(e), sharerEnded: () => [...ended] };
}

const sceneIds = (state: ViewerState) => state.status === "none" || !state.collab ? [] : state.collab.elements.map(e => e.id);

test("A shares, B and C draw concurrently: one canonical scene, presented only by A", async () => {
  const h = await setup();
  await flush();
  const b = h.viewer(B), c = h.viewer(C);
  await flush();
  // Participants cannot draw until A allows it.
  expect(b.last()).toMatchObject({ status: "ready", writable: false });
  expect(await h.sharer.setParticipantsAllowed(true)).toBe(true);
  await flush();
  expect(b.last()).toMatchObject({ writable: true });
  expect(c.last()).toMatchObject({ writable: true });

  const rect = { x: 0, y: 0, width: 1000, height: 500 };
  for (const v of [b, c]) v.stage.setInput({ writable: true, rect, color: "#ef4444", size: 4 });
  // Both draw at the same time.
  b.stage.down({ x: 100, y: 100 }); c.stage.down({ x: 600, y: 100 });
  b.stage.move({ x: 200, y: 200 }); c.stage.move({ x: 700, y: 200 });
  b.stage.up({ x: 300, y: 300 });   c.stage.up({ x: 800, y: 300 });
  // A draws too, through its canvas.
  h.canvasOp({ collabId: "c1", kind: "op", op: { kind: "stroke", element: { type: "stroke", id: "a1", color: "#3b82f6", size: 4, highlight: false, points: [0.5, 0.5, 0.6, 0.6] } } });
  await flush();

  const canonical = sorted(h.server.scene());
  expect(canonical).toHaveLength(3);
  expect(sorted(sceneIds(b.last()))).toEqual(canonical);
  expect(sorted(sceneIds(c.last()))).toEqual(canonical);
  expect(sorted(h.drawn.at(-1)!)).toEqual(canonical);
  // Only the sharer's session ever reports presentation.
  expect(h.server.presentedCalls.length).toBeGreaterThan(0);
  expect(new Set(h.server.presentedCalls.map(p => p.sessionId))).toEqual(new Set([A.sessionId]));

  // B undoes its own stroke; everyone converges again.
  const bStroke = canonical.find(id => h.server.scene().includes(id) && sceneIds(b.last()).includes(id) &&
    (b.last() as Extract<ViewerState, { collab: unknown }>).collab!.elements.find(e => e.id === id)!.authorSessionId === B.sessionId)!;
  const undoTarget = (b.last() as Extract<ViewerState, { collab: unknown }>).collab!.myUndo.at(-1)!.opId;
  expect(await b.source.submit({ type: "undo", targetOpId: undoTarget })).toBe("accepted");
  await flush();
  const after = sorted(h.server.scene());
  expect(after).not.toContain(bStroke);
  expect(after).toHaveLength(2);
  expect(sorted(sceneIds(b.last()))).toEqual(after);
  expect(sorted(sceneIds(c.last()))).toEqual(after);
  expect(sorted(h.drawn.at(-1)!)).toEqual(after);

  // Revoking permission stops participants writing.
  expect(await h.sharer.setParticipantsAllowed(false)).toBe(true);
  await flush();
  expect(c.last()).toMatchObject({ writable: false });
  expect(await c.source.submit({ type: "add", element: { id: "late", type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0, 0, 1, 1] } })).toBe("rejected");
  expect(h.server.scene()).not.toContain("late");

  // Closing the source ends it for everyone.
  h.sharer.close("share-stopped");
  await flush();
  expect(b.last()).toEqual({ status: "none", endedReason: "share-stopped" });
  expect(c.last()).toEqual({ status: "none", endedReason: "share-stopped" });
  b.source.stop(); c.source.stop();
});

test("a participant cannot erase another author's stroke, and an old permission version is refused", async () => {
  const h = await setup();
  await flush();
  const b = h.viewer(B), c = h.viewer(C);
  await flush();
  await h.sharer.setParticipantsAllowed(true);
  await flush();
  const stroke = (id: string) => ({ type: "add" as const, element: { id, type: "stroke" as const, color: "#ef4444" as const, size: 4, highlight: false, points: [0.1, 0.1, 0.2, 0.2] } });
  expect(await b.source.submit(stroke("b1"))).toBe("accepted");
  await flush();
  // C tries to delete B's stroke: the server refuses, B's stroke stays everywhere.
  expect(await c.source.submit({ type: "delete", elementIds: ["b1"] })).toBe("rejected");
  await flush();
  expect(h.server.scene()).toEqual(["b1"]);
  expect(sceneIds(c.last())).toEqual(["b1"]);

  // Permission revoked then restored while C misses the notices (and polls): C still holds
  // the old permission version. Its request is refused, it resyncs, and the next succeeds.
  h.server.dropNotices(true);
  await h.sharer.setParticipantsAllowed(false);
  await h.sharer.setParticipantsAllowed(true);
  h.server.dropNotices(false);
  expect(await c.source.submit(stroke("c-stale"))).toBe("rejected");
  await flush();
  expect(h.server.scene()).not.toContain("c-stale");
  expect(await c.source.submit(stroke("c1"))).toBe("accepted");
  await flush();
  expect(sorted(h.server.scene())).toEqual(["b1", "c1"]);
  b.source.stop(); c.source.stop(); h.sharer.close("owner");
});

test("a host close ends annotation for everyone; the sharer is told once and media is not its concern", async () => {
  const h = await setup();
  await flush();
  const b = h.viewer(B);
  await flush();
  expect(b.last()).toMatchObject({ status: "ready" });
  h.server.hostClose();
  await flush();
  // The sharer learns of the close on its next poll; viewers too.
  await new Promise(resolve => setTimeout(resolve, 2_100));
  await flush();
  expect(b.last()).toEqual({ status: "none", endedReason: "host" });
  expect(h.sharerEnded()).toEqual(["host"]);
  b.source.stop();
}, 10_000);

test("the host can end another participant's annotation through its viewer; the share is unaffected", async () => {
  const h = await setup();
  await flush();
  const host = h.viewer(C);
  await flush();
  expect(host.last()).toMatchObject({ status: "ready" });
  expect(await host.source.hostClose()).toBe(true);
  await flush();
  await new Promise(resolve => setTimeout(resolve, 2_100));
  await flush();
  expect(host.last()).toEqual({ status: "none", endedReason: "host" });
  expect(h.sharerEnded()).toEqual(["host"]);
  host.source.stop();
}, 10_000);

test("hostClose is refused without an attached source", async () => {
  const h = await setup();
  const v = h.viewer(C);
  v.source.stop();
  expect(await v.source.hostClose()).toBe(false);
  h.sharer.close("owner");
});

test("a participant who is not the host cannot end the source", async () => {
  const h = await setup();
  await flush();
  const b = h.viewer(B);
  await flush();
  expect(await b.source.hostClose()).toBe(false);
  await flush();
  expect(b.last()).toMatchObject({ status: "ready" });
  expect(h.sharerEnded()).toEqual([]);
  b.source.stop(); h.sharer.close("owner");
});
