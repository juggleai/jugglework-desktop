import { expect, test } from "bun:test";
import {
  parseAnnotationEvent, parseAnnotationSnapshot,
  type AnnotationElement, type AnnotationEvent, type AnnotationPayload, type AnnotationSnapshot,
} from "@jugglework/types/meeting-annotation";
import { applyCollabEvent, canUndo, createCollabState, type CollabState } from "../src/react-app/domains/meeting/collaboration/reducer";

const key = { schemaVersion: 1 as const, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1" };
const SELF = "sess-a", OTHER = "sess-b";
const userOf = (session: string) => (session === SELF ? "ua" : session === OTHER ? "ub" : "system");

// Fixtures are built only from data the real contract parser accepts.
function snapshot(overrides: Record<string, unknown> = {}): AnnotationSnapshot {
  const parsed = parseAnnotationSnapshot({
    ...key, revision: 0, permissionVersion: 1, participantsAllowed: false, status: "active",
    clearRevision: 0, presentedRevision: 0, ownerUserId: "ua", ownerSessionId: SELF,
    kind: "window", width: 1280, height: 720, elements: [], myUndo: [], myActorSeq: 0, ...overrides,
  });
  if (!parsed.ok) throw new Error(`invalid snapshot fixture: ${parsed.reason}`);
  return parsed.value;
}
function element(id: string, session: string, createdRevision: number): AnnotationElement {
  return { id, type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0.1, 0.1, 0.2, 0.2],
    authorUserId: userOf(session), authorSessionId: session, createdRevision } as AnnotationElement;
}
function event(revision: number, session: string, opId: string, payload: AnnotationPayload): AnnotationEvent {
  const parsed = parseAnnotationEvent({ ...key, revision, actorUserId: userOf(session), actorSessionId: session, opId, payload });
  if (!parsed.ok) throw new Error(`invalid event fixture: ${parsed.reason}`);
  return parsed.value;
}
const add = (revision: number, session: string, id: string) =>
  event(revision, session, `op-${revision}`, { type: "add", element: element(id, session, revision) });
const ids = (state: CollabState) => state.elements.map(e => e.id);
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
function run(state: CollabState, ...events: AnnotationEvent[]) {
  for (const e of events) {
    const result = applyCollabEvent(state, e);
    if (result.kind !== "applied") throw new Error(`event ${e.revision} not applied: ${result.kind}`);
    state = result.state;
  }
  return state;
}

test("an undo by A removes only A's element while B's remains", () => {
  let state = run(createCollabState(snapshot(), SELF), add(1, SELF, "a"), add(2, OTHER, "b"));
  state = run(state, event(3, SELF, "op-3", { type: "undo", targetOpId: "op-1", removeIds: ["a"], restoreElements: [] }));
  expect(ids(state)).toEqual(["b"]);
  expect(state.revision).toBe(3);
});

test("revision gaps and duplicates leave the state unchanged", () => {
  const state = run(createCollabState(snapshot(), SELF), add(1, SELF, "a"));
  const gap = applyCollabEvent(state, add(3, OTHER, "c"));
  expect(gap.kind).toBe("gap");
  expect(gap.state).toBe(state);
  const duplicate = applyCollabEvent(state, add(1, SELF, "a"));
  expect(duplicate.kind).toBe("duplicate");
  expect(duplicate.state).toBe(state);
});

test("events for another source, epoch or meeting are rejected", () => {
  const state = createCollabState(snapshot(), SELF);
  for (const changed of [{ sourceEpoch: "ep2" }, { sourceId: "src2" }, { meetingId: "m2" }]) {
    const result = applyCollabEvent(state, { ...add(1, SELF, "a"), ...changed });
    expect(result.kind).toBe("wrong-source");
    expect(result.state).toBe(state);
  }
});

test("delete followed by undo restores the original id and author at the end", () => {
  let state = run(createCollabState(snapshot(), SELF), add(1, SELF, "a"), add(2, OTHER, "b"));
  state = run(state, event(3, SELF, "op-3", { type: "delete", elementIds: ["a"], deletedElements: [element("a", SELF, 1)] }));
  expect(ids(state)).toEqual(["b"]);
  state = run(state, event(4, SELF, "op-4", { type: "undo", targetOpId: "op-3", removeIds: [], restoreElements: [element("a", SELF, 1)] }));
  expect(ids(state)).toEqual(["b", "a"]);
  expect(state.elements[1]).toEqual(element("a", SELF, 1));
});

test("clear removes every element and the undo stack and records the clear revision", () => {
  let state = run(createCollabState(snapshot(), SELF), add(1, SELF, "a"), add(2, OTHER, "b"));
  expect(canUndo(state)).toBe(true);
  state = run(state, event(3, SELF, "op-3", { type: "clear" }));
  expect(state.elements).toEqual([]);
  expect(state.myUndo).toEqual([]);
  expect(state.clearRevision).toBe(3);
  expect(canUndo(state)).toBe(false);
  state = run(state, add(4, OTHER, "c"));
  expect(ids(state)).toEqual(["c"]);
});

test("only the local session's add and delete events build its undo stack", () => {
  let state = run(createCollabState(snapshot(), SELF), add(1, SELF, "a"), add(2, OTHER, "b"));
  expect(state.myUndo).toEqual([{ opId: "op-1", revision: 1, addedIds: ["a"], deletedElements: [] }]);
  state = run(state, event(3, SELF, "op-3", { type: "delete", elementIds: ["a"], deletedElements: [element("a", SELF, 1)] }));
  expect(state.myUndo.map(entry => entry.opId)).toEqual(["op-1", "op-3"]);
  expect(state.myUndo[1]).toEqual({ opId: "op-3", revision: 3, addedIds: [], deletedElements: [element("a", SELF, 1)] });
  state = run(state, event(4, SELF, "op-4", { type: "undo", targetOpId: "op-3", removeIds: [], restoreElements: [element("a", SELF, 1)] }));
  expect(state.myUndo.map(entry => entry.opId)).toEqual(["op-1"]);
  state = run(state, event(5, OTHER, "op-5", { type: "undo", targetOpId: "op-2", removeIds: ["b"], restoreElements: [] }));
  expect(state.myUndo.map(entry => entry.opId)).toEqual(["op-1"]);
});

test("the local undo stack keeps only the newest 80 entries", () => {
  let state = createCollabState(snapshot(), SELF);
  for (let revision = 1; revision <= 81; revision++) state = run(state, add(revision, SELF, `e${revision}`));
  expect(state.myUndo.length).toBe(80);
  expect(state.myUndo[0].opId).toBe("op-2");
  expect(state.myUndo[79].opId).toBe("op-81");
});

test("a snapshot's own undo stack seeds the state", () => {
  const seeded = snapshot({
    revision: 2, elements: [element("a", SELF, 1), element("b", OTHER, 2)],
    myUndo: [{ opId: "op-1", revision: 1, addedIds: ["a"], deletedElements: [] }],
  });
  const state = createCollabState(seeded, SELF);
  expect(state.revision).toBe(2);
  expect(ids(state)).toEqual(["a", "b"]);
  expect(canUndo(state)).toBe(true);
});

test("permissions, pause, resume and close update source state; closed rejects further events", () => {
  let state = run(createCollabState(snapshot(), SELF),
    event(1, SELF, "op-1", { type: "permissions", permissionVersion: 2, participantsAllowed: true }));
  expect(state.permissionVersion).toBe(2);
  expect(state.participantsAllowed).toBe(true);
  state = run(state, event(2, SELF, "op-2", { type: "pause", reason: "minimized" }));
  expect(state.status).toBe("paused");
  state = run(state, event(3, SELF, "op-3", { type: "resume" }));
  expect(state.status).toBe("active");
  state = run(state, event(4, "system", "sys-4", { type: "close", reason: "lease-expired" }));
  expect(state.status).toBe("closed");
  const after = applyCollabEvent(state, add(5, OTHER, "late"));
  expect(after.kind).toBe("closed");
  expect(after.state).toBe(state);
});

test("a payload referencing unknown elements is a gap, not silently ignored", () => {
  const state = run(createCollabState(snapshot(), SELF), add(1, SELF, "a"));
  for (const payload of [
    { type: "delete", elementIds: ["missing"], deletedElements: [element("missing", SELF, 1)] },
    { type: "undo", targetOpId: "op-1", removeIds: ["missing"], restoreElements: [] },
    { type: "undo", targetOpId: "op-1", removeIds: [], restoreElements: [element("a", SELF, 1)] },
  ] as AnnotationPayload[]) {
    const result = applyCollabEvent(state, event(2, SELF, "op-2", payload));
    expect(result.kind).toBe("gap");
    expect(result.state).toBe(state);
  }
  const duplicateAdd = applyCollabEvent(state, add(2, OTHER, "a"));
  expect(duplicateAdd.kind).toBe("gap");
});

test("inputs are never mutated", () => {
  const base = run(createCollabState(snapshot(), SELF), add(1, SELF, "a"), add(2, OTHER, "b"));
  const frozenState = deepFreeze(base);
  for (const e of [
    add(3, SELF, "c"),
    event(3, SELF, "op-3", { type: "delete", elementIds: ["a"], deletedElements: [element("a", SELF, 1)] }),
    event(3, SELF, "op-3", { type: "undo", targetOpId: "op-1", removeIds: ["a"], restoreElements: [] }),
    event(3, SELF, "op-3", { type: "clear" }),
  ]) {
    const frozenEvent = deepFreeze(e);
    expect(() => applyCollabEvent(frozenState, frozenEvent)).not.toThrow();
  }
  expect(ids(frozenState)).toEqual(["a", "b"]);
  expect(frozenState.myUndo.length).toBe(1);
  const frozenSnapshot = deepFreeze(snapshot({ revision: 1, elements: [element("a", SELF, 1)] }));
  expect(() => run(createCollabState(frozenSnapshot, SELF), add(2, SELF, "b"))).not.toThrow();
});

test("an add ordered after a clear is kept; the clear only removes what came before it", () => {
  let state = createCollabState(snapshot(), SELF);
  state = run(state, add(1, OTHER, "early"), event(2, SELF, "op-2", { type: "clear" }), add(3, OTHER, "late"));
  expect(ids(state)).toEqual(["late"]);
  expect(state.clearRevision).toBe(2);
});
