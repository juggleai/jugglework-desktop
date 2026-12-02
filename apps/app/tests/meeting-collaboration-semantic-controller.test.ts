import { afterAll, expect, mock, test } from "bun:test";
import type { AnnotationElement as CollabElement, AnnotationOperation } from "@jugglework/types/meeting-annotation";

type Write = { generation: number; command: string; sceneRevision?: number; scene?: { elements: { id: string }[] } };
type WriteResult = { ok: boolean; reason?: string };
const writes: Write[] = [];
let nextResult: (input: Write) => Promise<WriteResult> = async () => ({ ok: true });
const realDesktop = await import("../src/app/lib/desktop?real");
mock.module("../src/app/lib/desktop", () => ({
  ...realDesktop,
  writeMeetingSemanticAnnotation: (input: Write) => { writes.push(input); return nextResult(input); },
}));
afterAll(() => mock.restore());

const { createMeetingSemanticAnnotationController } = await import("../src/react-app/domains/meeting/meeting-semantic-annotation-controller");
const { createSemanticCollabBinding } = await import("../src/react-app/domains/meeting/collaboration/semantic-binding");

const key = { captureId: "cap-1", annotationId: "ann-1", nativeSessionId: "semantic_session_123456", generation: 1 };
const SELF = "sess-a";
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const authored = (id: string, session = SELF): CollabElement => ({
  id, type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0.1, 0.1, 0.3, 0.3],
  authorUserId: "ua", authorSessionId: session, createdRevision: 1,
});
const collab = (revision: number, elements: CollabElement[], myUndo: { opId: string }[] = []) => ({
  key: { schemaVersion: 1 as const, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1" },
  revision, status: "active" as const, permissionVersion: 1, participantsAllowed: false, clearRevision: 0,
  elements, myUndo: myUndo.map((u, i) => ({ opId: u.opId, revision: i + 1, addedIds: [], deletedElements: [] })), selfSessionId: SELF,
});

function open(controller: ReturnType<typeof createMeetingSemanticAnnotationController>, generation = key.generation) {
  let seq = 0;
  const ev = (body: Record<string, unknown>) => controller.receive({ ...key, generation, seq: ++seq, ...body } as never);
  ev({ kind: "opened", size: { width: 800, height: 600 }, capabilities: {} });
  const pointer = (phase: string, points: { x: number; y: number }[], inputSeq: number) =>
    ev({ kind: "pointer", batch: { sessionId: key.nativeSessionId, epoch: 1, inputSeq, phase, points } });
  return { ev, pointer };
}

function binding() {
  const submitted: AnnotationOperation[] = [];
  const presented: number[] = [];
  const rejected: string[] = [];
  const b = createSemanticCollabBinding({
    selfSessionId: SELF, isOwner: true,
    submit: async operation => { submitted.push(operation); return new Promise<"accepted" | "rejected">(() => {}); },
    onPresented: revision => presented.push(revision),
    onRejected: reason => rejected.push(reason),
  });
  return { b, submitted, presented, rejected };
}

function deferredAck() {
  let resolve!: (result: WriteResult) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<WriteResult>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

test("without a binding the controller keeps single-user behavior", async () => {
  writes.length = 0;
  const controller = createMeetingSemanticAnnotationController("cap-1");
  const { pointer } = open(controller);
  pointer("down", [{ x: .1, y: .2 }], 1); pointer("up", [{ x: .4, y: .5 }], 2);
  await flush();
  const scenes = writes.filter(w => w.command === "apply-scene");
  expect(scenes.length).toBe(1);
  expect(scenes[0].scene!.elements.length).toBe(1);
  controller.close();
});

test("with a binding, the authority scene and pending strokes are written as the committed layer", async () => {
  writes.length = 0;
  const { b, submitted, presented } = binding();
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  const { pointer } = open(controller);
  b.update({ collab: collab(5, [authored("other", "sess-b")]), writable: true });
  await flush();
  // The authority scene is on screen: revision 5 is presented.
  expect(writes.filter(w => w.command === "apply-scene").at(-1)!.scene!.elements.map(e => e.id)).toEqual(["other"]);
  expect(presented).toEqual([5]);

  pointer("down", [{ x: .1, y: .2 }], 1); pointer("up", [{ x: .4, y: .5 }], 2);
  await flush();
  expect(submitted.map(op => op.type)).toEqual(["add"]);
  // The pending stroke is drawn too (decision A) ...
  const latest = writes.filter(w => w.command === "apply-scene").at(-1)!;
  expect(latest.scene!.elements.length).toBe(2);
  // ... but it is not claimed as a new presented revision.
  expect(presented).toEqual([5]);
  controller.close();
  b.dispose();
});

test("presented never runs ahead of the scene native actually confirmed", async () => {
  writes.length = 0;
  const gates: Array<(value: { ok: boolean }) => void> = [];
  nextResult = () => new Promise(resolve => { gates.push(resolve); });
  const { b, presented } = binding();
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  open(controller);
  b.update({ collab: collab(3, [authored("a")]), writable: true });
  await flush();
  b.update({ collab: collab(4, [authored("a"), authored("b")]), writable: true });
  await flush();
  const scenes = () => writes.filter(w => w.command === "apply-scene").map(w => w.scene!.elements.map(e => e.id).join(","));
  // The initial (empty, revision 0) scene is in flight; 3 and 4 wait behind it.
  expect(scenes()).toEqual([""]);
  expect(presented).toEqual([]);
  gates.shift()!({ ok: true });                  // ACK the initial scene: revision 0, nothing to report
  await flush();
  expect(presented).toEqual([]);
  // Revisions 3 and 4 were coalesced into one write of the newest scene.
  expect(scenes()).toEqual(["", "a,b"]);
  expect(presented).toEqual([]);                 // written but not yet ACKed
  gates.shift()!({ ok: true });
  await flush();
  expect(presented).toEqual([4]);
  nextResult = async () => ({ ok: true });
  controller.close();
  b.dispose();
});

test("a failed native write does not report presented", async () => {
  writes.length = 0;
  nextResult = async () => ({ ok: false, reason: "native-write-failed" });
  const { b, presented } = binding();
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  open(controller);
  b.update({ collab: collab(2, [authored("a")]), writable: true });
  await flush();
  expect(presented).toEqual([]);
  nextResult = async () => ({ ok: true });
  controller.close();
  b.dispose();
});

test("toolbar undo and clear go through the binding", async () => {
  writes.length = 0;
  const { b, submitted } = binding();
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  const { ev } = open(controller);
  b.update({ collab: collab(2, [authored("a")], [{ opId: "op-2" }]), writable: true });
  await flush();
  ev({ kind: "toolbar", command: { type: "undo" } });
  ev({ kind: "toolbar", command: { type: "clear" } });
  await flush();
  expect(submitted).toEqual([{ type: "undo", targetOpId: "op-2" }, { type: "clear" }]);
  expect(writes.filter(w => w.command === "apply-scene").at(-1)!.scene!.elements.length).toBeLessThanOrEqual(1);
  controller.close();
  b.dispose();
});

test("undo targets the newest entry of the caller's undo stack", async () => {
  const { b, submitted } = binding();
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  const { ev } = open(controller);
  b.update({ collab: collab(3, [authored("a")], [{ opId: "op-old" }, { opId: "op-new" }]), writable: true });
  ev({ kind: "toolbar", command: { type: "undo" } });
  await flush();
  expect(submitted).toEqual([{ type: "undo", targetOpId: "op-new" }]);
  controller.close();
  b.dispose();
});

test("a native session opened after the scene arrived still draws it", async () => {
  writes.length = 0;
  const { b } = binding();
  // The source already has content when native opens (e.g. after a toolbar restart).
  b.update({ collab: collab(6, [authored("a"), authored("b", "sess-b")]), writable: true });
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  open(controller);
  await flush();
  expect(writes.filter(w => w.command === "apply-scene").at(-1)!.scene!.elements.map(e => e.id)).toEqual(["a", "b"]);
  controller.close();
  b.dispose();
});

test("reopening native does not leave the previous session subscribed", async () => {
  writes.length = 0;
  const { b } = binding();
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  open(controller);
  controller.close();
  await flush();
  open(controller);
  await flush();                                   // the reopened session publishes its initial scene
  const before = writes.filter(w => w.command === "apply-scene").length;
  b.update({ collab: collab(2, [authored("a")]), writable: true });
  await flush();
  // One scene per published change, from the live session only.
  expect(writes.filter(w => w.command === "apply-scene").length - before).toBe(1);
  controller.close();
  b.dispose();
});

test("a native ACK that arrives after close does not report presented", async () => {
  writes.length = 0;
  const gates: Array<(value: { ok: boolean }) => void> = [];
  nextResult = () => new Promise(resolve => { gates.push(resolve); });
  const { b, presented } = binding();
  b.update({ collab: collab(7, [authored("a")]), writable: true });
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  open(controller);
  await flush();
  expect(gates.length).toBeGreaterThan(0);          // the revision-7 scene is in flight
  controller.close();
  while (gates.length) { gates.shift()!({ ok: true }); await flush(); }
  expect(presented).toEqual([]);
  nextResult = async () => ({ ok: true });
  b.dispose();
});

test("an old scene ACK cannot present for a reopened session or release its in-flight scene", async () => {
  writes.length = 0;
  const oldAck = deferredAck(), newAck = deferredAck();
  nextResult = async ({ generation, command, sceneRevision }) => {
    if (command === "apply-scene" && sceneRevision === 1) return generation === 1 ? oldAck.promise : newAck.promise;
    return { ok: true };
  };
  const old = binding(), current = binding();
  old.b.update({ collab: collab(7, [authored("old")]), writable: true });
  current.b.update({ collab: collab(1, [authored("new")]), writable: true });
  let active = old.b;
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => active });
  const scenes = () => writes.filter(w => w.command === "apply-scene").map(w => [w.generation, w.sceneRevision]);
  try {
    open(controller);
    await flush();
    active = current.b;
    open(controller, 2);
    await flush();
    expect(scenes()).toEqual([[1, 1], [2, 1]]);

    oldAck.resolve({ ok: true });
    await flush();
    expect(old.presented).toEqual([]);
    expect(current.presented).toEqual([]);

    current.b.update({ collab: collab(2, [authored("newer")]), writable: true });
    await flush();
    current.b.update({ collab: collab(3, [authored("newest")]), writable: true });
    expect(scenes()).toEqual([[1, 1], [2, 1]]);
    newAck.resolve({ ok: true });
    await flush();
    expect(scenes()).toEqual([[1, 1], [2, 1], [2, 3]]);
    expect(current.presented).toEqual([1, 3]);
  } finally {
    controller.close();
    oldAck.resolve({ ok: true });
    newAck.resolve({ ok: true });
    nextResult = async () => ({ ok: true });
    old.b.dispose();
    current.b.dispose();
    await flush();
  }
});

test.each([
  ["apply-scene", "failed ACK"],
  ["apply-scene", "rejected IPC"],
  ["apply-preview", "failed ACK"],
  ["apply-lasers", "failed ACK"],
  ["mode", "failed ACK"],
  ["abort", "failed ACK"],
])(
  "an old %s %s cannot close a reopened session", async (command, outcome) => {
    writes.length = 0;
    const ack = deferredAck();
    nextResult = async input => input.generation === 1 && input.command === command ? ack.promise : { ok: true };
    const old = binding(), current = binding();
    old.b.update({ collab: collab(7, [authored("old")]), writable: true });
    current.b.update({ collab: collab(1, [authored("new")]), writable: true });
    let active = old.b;
    const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => active });
    try {
      const { ev, pointer } = open(controller);
      await flush();
      if (command === "abort") controller.close();
      if (command === "mode" || command === "apply-preview" || command === "apply-lasers") {
        const tool = command === "apply-preview" ? "eraser" : "laser";
        ev({ kind: "toolbar", command: { type: "tool", tool: { tool, color: "#ef4444", size: 4 } } });
        await flush();
        if (command !== "mode") pointer("down", [{ x: .1, y: .1 }], 1);
      }
      await flush();
      expect(writes.at(-1)).toMatchObject({ generation: 1, command });
      active = current.b;
      open(controller, 2);
      await flush();
      expect(current.presented).toEqual([1]);

      if (outcome === "rejected IPC") ack.reject(new Error("native IPC rejected"));
      else ack.resolve({ ok: false, reason: "native-write-failed" });
      await flush();
      current.b.update({ collab: collab(2, [authored("newer")]), writable: true });
      await flush();
      expect(current.presented).toEqual([1, 2]);
    } finally {
      controller.close();
      ack.resolve({ ok: true });
      nextResult = async () => ({ ok: true });
      old.b.dispose();
      current.b.dispose();
      await flush();
    }
  },
);

test("the binding stops delivering to a listener after it unsubscribes", () => {
  const { b } = binding();
  const seen: number[] = [];
  const stop = b.subscribe(elements => seen.push(elements.length));
  b.update({ collab: collab(1, [authored("a")]), writable: true });
  stop();
  b.update({ collab: collab(2, [authored("a"), authored("b")]), writable: true });
  expect(seen).toEqual([1]);
  b.dispose();
});

test("closing the controller unsubscribes, so later authority scenes are not written", async () => {
  writes.length = 0;
  const { b } = binding();
  const controller = createMeetingSemanticAnnotationController("cap-1", { collab: () => b });
  open(controller);
  b.update({ collab: collab(2, [authored("a")]), writable: true });
  await flush();
  controller.close();
  await flush();                                   // let dispose's own native abort finish
  const scenes = () => writes.filter(w => w.command === "apply-scene").length;
  const count = scenes();
  b.update({ collab: collab(3, [authored("a"), authored("b")]), writable: true });
  await flush();
  expect(scenes()).toBe(count);
  b.dispose();
});
