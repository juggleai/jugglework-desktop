import { expect, test } from "bun:test";
import type { AnnotationElement as CollabElement, AnnotationOperation, AnnotationSourceKey } from "@jugglework/types/meeting-annotation";
import type { MeetingAnnotationCollabEvent } from "@jugglework/types/desktop-ipc";
import { createCanvasCollabBinding } from "../src/react-app/domains/meeting/collaboration/canvas-binding";
import type { CollabState } from "../src/react-app/domains/meeting/collaboration/reducer";

const SELF = "sess-a";
const key: AnnotationSourceKey = { schemaVersion: 1, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1" };
const authored = (id: string, session = SELF): CollabElement => ({
  id, type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0.1, 0.1, 0.3, 0.3],
  authorUserId: "ua", authorSessionId: session, createdRevision: 1,
});
const collab = (revision: number, elements: CollabElement[], myUndo: string[] = []): CollabState => ({
  key, revision, status: "active", permissionVersion: 1, participantsAllowed: false, clearRevision: 0,
  elements, myUndo: myUndo.map((opId, i) => ({ opId, revision: i + 1, addedIds: [], deletedElements: [] })), selfSessionId: SELF,
});
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function harness() {
  const writes: Array<{ collabId: string; revision: number; ids: string[]; history: { canUndo: boolean; canClear: boolean };
    resolve(result: { ok: boolean; reason?: string }): void }> = [];
  const submitted: AnnotationOperation[] = [];
  const presented: number[] = [];
  const failures: string[] = [];
  const diagnostics: Array<Record<string, unknown>> = [];
  let listener: ((event: MeetingAnnotationCollabEvent) => void) | null = null;
  const binding = createCanvasCollabBinding({
    collabId: "c-1",
    key,
    selfSessionId: SELF,
    isOwner: true,
    write: input => new Promise(resolve => writes.push({ collabId: input.collabId, revision: input.revision,
      ids: input.scene.elements.map(e => e.id), history: input.history, resolve })),
    events: callback => { listener = callback; return () => { listener = null; }; },
    submit: async operation => { submitted.push(operation); return new Promise<"accepted" | "rejected">(() => {}); },
    onPresented: revision => presented.push(revision),
    onFailed: reason => failures.push(reason),
    diagnose: entry => diagnostics.push(entry),
  });
  const emit = (event: MeetingAnnotationCollabEvent) => listener?.(event);
  return { binding, writes, submitted, presented, failures, diagnostics, emit, listening: () => listener !== null };
}

test("authority scenes are written to the canvas with increasing revisions and reported once ACKed", async () => {
  const h = harness();
  h.binding.update({ collab: collab(4, [authored("a")]), writable: true });
  await flush();
  expect(h.writes.map(w => [w.collabId, w.revision, w.ids])).toEqual([["c-1", 1, ["a"]]]);
  expect(h.presented).toEqual([]);
  h.writes[0].resolve({ ok: true });
  await flush();
  expect(h.presented).toEqual([4]);
});

test("a pending local stroke is drawn but presented only names the server revision", async () => {
  const h = harness();
  h.binding.update({ collab: collab(4, []), writable: true });
  await flush();
  h.writes[0].resolve({ ok: true });
  await flush();
  h.emit({ collabId: "c-1", kind: "op", op: { kind: "stroke", element: { type: "stroke", id: "pen-1", color: "#ef4444", size: 4, highlight: false, points: [0.1, 0.1, 0.4, 0.4] } } });
  await flush();
  expect(h.submitted.map(op => op.type)).toEqual(["add"]);
  expect(h.writes.at(-1)!.ids).toEqual(["pen-1"]);
  h.writes.at(-1)!.resolve({ ok: true });
  await flush();
  expect(h.presented).toEqual([4]);                          // still the server revision, not a new one
});

test("canvas operations and toolbar actions map to server operations", async () => {
  const h = harness();
  // Undo targets the newest entry of the caller's stack.
  h.binding.update({ collab: collab(2, [authored("mine"), authored("theirs", "sess-b")], ["op-1", "op-2"]), writable: true });
  h.emit({ collabId: "c-1", kind: "op", op: { kind: "erase", ids: ["mine", "theirs"] } });
  h.emit({ collabId: "c-1", kind: "op", op: { kind: "undo" } });
  h.emit({ collabId: "c-1", kind: "op", op: { kind: "clear" } });
  await flush();
  expect(h.submitted).toEqual([
    { type: "delete", elementIds: ["mine"] },
    { type: "undo", targetOpId: "op-2" },
    { type: "clear" },
  ]);
});

test("events for another canvas session are ignored", async () => {
  const h = harness();
  h.binding.update({ collab: collab(2, [authored("mine")], ["op-2"]), writable: true });
  h.emit({ collabId: "c-old", kind: "op", op: { kind: "undo" } });
  h.emit({ collabId: "c-old", kind: "closed" });
  await flush();
  expect(h.submitted).toEqual([]);
  expect(h.failures).toEqual([]);
});

test("canvas closed reports the failure and stops writing", async () => {
  const h = harness();
  h.emit({ collabId: "c-1", kind: "closed" });
  expect(h.failures).toEqual(["canvas-closed"]);
  expect(h.listening()).toBe(false);
  h.binding.update({ collab: collab(3, [authored("a")]), writable: true });
  await flush();
  expect(h.writes).toEqual([]);
});

test("a canvas write failure is reported; superseded writes are not failures", async () => {
  const h = harness();
  h.binding.update({ collab: collab(2, [authored("a")]), writable: true });
  await flush();
  h.writes[0].resolve({ ok: false, reason: "superseded" });
  await flush();
  expect(h.failures).toEqual([]);
  h.binding.update({ collab: collab(3, [authored("a"), authored("b")]), writable: true });
  await flush();
  h.writes.at(-1)!.resolve({ ok: false, reason: "stale-session" });
  await flush();
  expect(h.failures).toEqual(["stale-session"]);
  expect(h.presented).toEqual([]);
});

test("toolbar history follows the authority: undo needs a target, clear needs owner and content", async () => {
  const h = harness();
  h.binding.update({ collab: collab(2, [authored("a")], []), writable: true });
  await flush();
  expect(h.writes.at(-1)!.history).toEqual({ canUndo: false, canClear: true });
  h.writes.at(-1)!.resolve({ ok: true });
  await flush();
  h.binding.update({ collab: collab(3, [authored("a")], ["op-3"]), writable: true });
  await flush();
  expect(h.writes.at(-1)!.history).toEqual({ canUndo: true, canClear: true });
});

test("dispose unsubscribes and ignores late ACKs", async () => {
  const h = harness();
  h.binding.update({ collab: collab(2, [authored("a")]), writable: true });
  await flush();
  h.binding.dispose();
  expect(h.listening()).toBe(false);
  h.writes[0].resolve({ ok: true });
  await flush();
  expect(h.presented).toEqual([]);
});

test("each canvas write is recorded with its server revision and result, never the scene content", async () => {
  const h = harness();
  h.binding.update({ collab: collab(4, [authored("secret-id")]), writable: true });
  await flush();
  h.writes[0].resolve({ ok: true });
  await flush();
  h.binding.update({ collab: collab(5, [authored("secret-id"), authored("b")]), writable: true });
  await flush();
  h.writes[1].resolve({ ok: false, reason: "invalid-scene" });
  await flush();
  expect(h.diagnostics.filter(d => d.step === "write")).toEqual([
    { step: "write", canvasRevision: 1, serverRevision: 4, elements: 1, ok: true },
    { step: "write", canvasRevision: 2, serverRevision: 5, elements: 2, ok: false, reason: "invalid-scene" },
  ]);
  expect(JSON.stringify(h.diagnostics)).not.toContain("secret-id");
});

test("a write that throws is recorded as a failure with a bounded reason", async () => {
  const diagnostics: Array<Record<string, unknown>> = [];
  const failures: string[] = [];
  const binding = createCanvasCollabBinding({
    collabId: "c-1", key, selfSessionId: SELF, isOwner: true,
    write: async () => { throw new Error("ipc channel closed: token=abc123"); },
    events: () => () => {}, submit: async () => "accepted", onPresented() {}, onFailed: reason => failures.push(reason),
    diagnose: entry => diagnostics.push(entry),
  });
  binding.update({ collab: collab(3, []), writable: true });
  await flush();
  expect(diagnostics.filter(d => d.step === "write")).toEqual([{ step: "write", canvasRevision: 1, serverRevision: 3, elements: 0, ok: false, reason: "write-threw" }]);
  expect(JSON.stringify(diagnostics)).not.toContain("abc123");
  expect(failures).toEqual(["native-write-failed"]);
});

test("the first state fed to a binding is recorded once, so a missing feed is visible", async () => {
  const h = harness();
  h.binding.update({ collab: collab(0, []), writable: false });
  h.binding.update({ collab: collab(0, []), writable: true });
  h.binding.update({ collab: collab(2, []), writable: true });
  await flush();
  const feeds = h.diagnostics.filter(d => d.step === "feed");
  expect(feeds).toEqual([{ step: "feed", serverRevision: 0, elements: 0, writable: false }]);
});

test("a diagnostics observer that throws cannot break drawing", async () => {
  const writes: number[] = [];
  const binding = createCanvasCollabBinding({
    collabId: "c-1", key, selfSessionId: SELF, isOwner: true,
    write: async input => { writes.push(input.revision); return { ok: true }; },
    events: () => () => {}, submit: async () => "accepted", onPresented() {}, onFailed() {},
    diagnose: () => { throw new Error("observer"); },
  });
  binding.update({ collab: collab(1, [authored("a")]), writable: true });
  await flush();
  expect(writes).toEqual([1]);
});

test("a write is recorded as sent before the canvas answers, so a write that never returns is visible", async () => {
  const h = harness();
  h.binding.update({ collab: collab(4, [authored("a")]), writable: true });
  await flush();
  // The canvas has not answered: only the send is on record.
  expect(h.diagnostics.filter(d => d.step !== "feed")).toEqual([
    { step: "send", canvasRevision: 1, serverRevision: 4, elements: 1 },
  ]);
  h.writes[0].resolve({ ok: true });
  await flush();
  expect(h.diagnostics.filter(d => d.step !== "feed").map(d => d.step)).toEqual(["send", "write"]);
});

test("while one write is unanswered, newer scenes wait behind it and are not sent", async () => {
  const h = harness();
  h.binding.update({ collab: collab(1, []), writable: true });
  await flush();
  h.binding.update({ collab: collab(5, [authored("a")]), writable: true });
  h.binding.update({ collab: collab(6, [authored("a"), authored("b")]), writable: true });
  await flush();
  expect(h.diagnostics.filter(d => d.step === "send")).toEqual([
    { step: "send", canvasRevision: 1, serverRevision: 1, elements: 0 },
  ]);
  expect(h.writes).toHaveLength(1);
});

test("a canvas that never answered is not a presentation failure: the scene is sent again and the source is not paused", async () => {
  const h = harness();
  h.binding.update({ collab: collab(4, [authored("a")]), writable: true });
  await flush();
  h.writes[0].resolve({ ok: false, reason: "ack-timeout" });
  await flush();
  expect(h.failures).toEqual([]);                           // no pause
  expect(h.writes.map(w => [w.revision, w.ids])).toEqual([[1, ["a"]], [2, ["a"]]]);   // the same scene, sent again
  expect(h.presented).toEqual([]);                          // not claimed as presented until the canvas confirms
  h.writes[1].resolve({ ok: true });
  await flush();
  expect(h.presented).toEqual([4]);
});

test("resending after a timeout stops after a few attempts, then reports a failure", async () => {
  const h = harness();
  h.binding.update({ collab: collab(4, [authored("a")]), writable: true });
  await flush();
  for (let attempt = 0; attempt < 3; attempt++) { h.writes.at(-1)!.resolve({ ok: false, reason: "ack-timeout" }); await flush(); }
  expect(h.writes).toHaveLength(4);                         // the first send plus three resends
  expect(h.failures).toEqual([]);
  h.writes.at(-1)!.resolve({ ok: false, reason: "ack-timeout" });
  await flush();
  expect(h.writes).toHaveLength(4);                         // no further resend
  expect(h.failures).toEqual(["ack-timeout"]);              // now it is a real failure
});

test("a different failure reason is still reported at once and never resent", async () => {
  const h = harness();
  h.binding.update({ collab: collab(4, [authored("a")]), writable: true });
  await flush();
  h.writes[0].resolve({ ok: false, reason: "invalid-scene" });
  await flush();
  expect(h.failures).toEqual(["invalid-scene"]);
  expect(h.writes).toHaveLength(1);
});

test("a new scene starts with a fresh resend budget", async () => {
  const h = harness();
  h.binding.update({ collab: collab(4, [authored("a")]), writable: true });
  await flush();
  for (let attempt = 0; attempt < 3; attempt++) { h.writes.at(-1)!.resolve({ ok: false, reason: "ack-timeout" }); await flush(); }
  // The budget is spent. A different scene arrives while the last resend is still unanswered.
  h.binding.update({ collab: collab(5, [authored("a"), authored("b")]), writable: true });
  await flush();
  h.writes.at(-1)!.resolve({ ok: false, reason: "ack-timeout" });
  await flush();
  expect(h.failures).toEqual([]);                           // it is resent again instead of failing at once
  expect(h.writes.at(-1)!.ids).toEqual(["a", "b"]);
});
