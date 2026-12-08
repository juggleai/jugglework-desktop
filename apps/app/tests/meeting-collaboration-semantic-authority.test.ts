import { expect, test } from "bun:test";
import type { AnnotationElement as CollabElement, AnnotationOperation } from "@jugglework/types/meeting-annotation";
import type { AnnotationElement } from "../src/react-app/domains/annotation/annotation-model";
import { createSemanticCollabAuthority } from "../src/react-app/domains/meeting/collaboration/semantic-authority";

const SELF = "sess-a";
const authored = (id: string, session = SELF, points = [0.1, 0.1, 0.3, 0.3]): CollabElement => ({
  id, type: "stroke", color: "#ef4444", size: 4, highlight: false, points,
  authorUserId: session === SELF ? "ua" : "ub", authorSessionId: session, createdRevision: 1,
});
const local = (id: string, points = [0.1, 0.1, 0.3, 0.3]): AnnotationElement =>
  ({ id, type: "stroke", color: "#ef4444", size: 4, highlight: false, points });

type Pending = { operation: AnnotationOperation; resolve(outcome: "accepted" | "rejected"): void };

function harness(options: { undoTarget?: string | null } = {}) {
  const submitted: Pending[] = [];
  const scenes: Array<{ ids: string[]; canUndo: boolean; canClear: boolean }> = [];
  const failures: string[] = [];
  const authority = createSemanticCollabAuthority({
    selfSessionId: SELF,
    isOwner: true,
    submit: operation => new Promise(resolve => submitted.push({ operation, resolve })),
    onScene: (elements, history) => scenes.push({ ids: elements.map(e => e.id), ...history }),
    onRejected: reason => failures.push(reason),
  });
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const apply = (elements: CollabElement[], undoTarget = options.undoTarget ?? null) =>
    authority.applyAuthority({ elements, undoTargetOpId: undoTarget, writable: true });
  return { authority, submitted, scenes, failures, flush, apply, last: () => scenes.at(-1)! };
}

test("a finished stroke stays visible while its add is pending, then the authority copy replaces it", async () => {
  const h = harness();
  h.apply([authored("other", "sess-b")]);
  h.authority.commitStroke(local("pen-1"));
  expect(h.last().ids).toEqual(["other", "pen-1"]);
  expect(h.submitted[0].operation).toEqual({ type: "add", element: local("pen-1") });
  // The server accepts; the authority scene now contains it, and it is not shown twice.
  h.apply([authored("other", "sess-b"), authored("pen-1")]);
  h.submitted[0].resolve("accepted");
  await h.flush();
  expect(h.last().ids).toEqual(["other", "pen-1"]);
});

test("an add already in the server scene is not drawn twice while its reply is still pending", () => {
  const h = harness();
  h.apply([]);
  h.authority.commitStroke(local("pen-1"));
  // The notice-driven poll can deliver the event before the POST reply returns.
  h.apply([authored("pen-1")]);
  expect(h.last().ids).toEqual(["pen-1"]);
});

test("only the owner can clear", () => {
  const scenes: Array<{ canClear: boolean }> = [];
  const failures: string[] = [];
  const submitted: AnnotationOperation[] = [];
  const participant = createSemanticCollabAuthority({
    selfSessionId: SELF, isOwner: false,
    submit: async operation => { submitted.push(operation); return "accepted"; },
    onScene: (_e, history) => scenes.push(history),
    onRejected: reason => failures.push(reason),
  });
  participant.applyAuthority({ elements: [authored("a", "sess-b")], undoTargetOpId: null, writable: true });
  expect(scenes.at(-1)!.canClear).toBe(false);
  participant.clear();
  expect(submitted).toEqual([]);
  expect(failures).toEqual(["not-writable"]);
});

test("a rejected add disappears and the reason is reported", async () => {
  const h = harness();
  h.apply([]);
  h.authority.commitStroke(local("pen-1"));
  h.submitted[0].resolve("rejected");
  await h.flush();
  expect(h.last().ids).toEqual([]);
  expect(h.failures).toEqual(["submit-rejected"]);
});

test("a submit that throws is treated as rejected", async () => {
  const scenes: string[][] = [];
  const failures: string[] = [];
  const authority = createSemanticCollabAuthority({
    selfSessionId: SELF, isOwner: true,
    submit: () => Promise.reject(new Error("boom")),
    onScene: elements => scenes.push(elements.map(e => e.id)),
    onRejected: reason => failures.push(reason),
  });
  authority.applyAuthority({ elements: [], undoTargetOpId: null, writable: true });
  authority.commitStroke(local("pen-1"));
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(scenes.at(-1)).toEqual([]);
  expect(failures).toEqual(["submit-rejected"]);
});

test("coordinates are quantized before submit so the server stores what native will draw", () => {
  const h = harness();
  h.apply([]);
  h.authority.commitStroke(local("pen-1", [0.123456, 0.5, 0.98765, 1]));
  expect((h.submitted[0].operation as { element: { points: number[] } }).element.points).toEqual([0.1235, 0.5, 0.9877, 1]);
});

test("the eraser deletes only the caller's elements; others reappear", async () => {
  const h = harness();
  h.apply([authored("mine"), authored("theirs", "sess-b")]);
  h.authority.erase(["mine", "theirs"]);
  expect(h.submitted.map(p => p.operation)).toEqual([{ type: "delete", elementIds: ["mine"] }]);
  expect(h.last().ids).toEqual(["theirs"]);                  // mine hidden while pending, theirs kept
  h.submitted[0].resolve("rejected");
  await h.flush();
  expect(h.last().ids).toEqual(["mine", "theirs"]);          // rejected: mine comes back
});

test("erasing only other authors' elements submits nothing", () => {
  const h = harness();
  h.apply([authored("theirs", "sess-b")]);
  h.authority.erase(["theirs"]);
  expect(h.submitted).toEqual([]);
  expect(h.failures).toEqual(["erase-others"]);
});

test("undo targets the server's top-of-stack opId and is unavailable without one", () => {
  const withTarget = harness({ undoTarget: "op-7" });
  withTarget.apply([authored("mine")]);
  expect(withTarget.last().canUndo).toBe(true);
  withTarget.authority.undo();
  expect(withTarget.submitted.map(p => p.operation)).toEqual([{ type: "undo", targetOpId: "op-7" }]);

  const without = harness({ undoTarget: null });
  without.apply([authored("mine")]);
  expect(without.last().canUndo).toBe(false);
  without.authority.undo();
  expect(without.submitted).toEqual([]);
});

test("clear is owner-only and reflects the authority scene", () => {
  const h = harness();
  h.apply([authored("a", "sess-b")]);
  expect(h.last().canClear).toBe(true);
  h.authority.clear();
  expect(h.submitted.map(p => p.operation)).toEqual([{ type: "clear" }]);
});

test("input is refused while the source is not writable", () => {
  const h = harness();
  h.authority.applyAuthority({ elements: [], undoTargetOpId: "op-1", writable: false });
  h.authority.commitStroke(local("pen-1"));
  h.authority.undo();
  h.authority.clear();
  expect(h.submitted).toEqual([]);
  expect(h.last()).toEqual({ ids: [], canUndo: false, canClear: false });
  expect(h.failures).toEqual(["not-writable", "not-writable", "not-writable"]);
});

test("pending strokes beyond the scene budget are refused locally", () => {
  const h = harness();
  const many = Array.from({ length: 128 }, (_, i) => authored(`e${i}`, "sess-b", [0, 0, 1, 1]));
  h.apply(many);
  h.authority.commitStroke(local("pen-1"));
  expect(h.submitted).toEqual([]);
  expect(h.failures).toEqual(["scene-full"]);
});

test("dispose ignores late results and emits nothing further", async () => {
  for (const outcome of ["accepted", "rejected"] as const) {
    const h = harness();
    h.apply([]);
    h.authority.commitStroke(local("pen-1"));
    h.authority.commitStroke(local("pen-2"));
    const count = h.scenes.length;
    h.authority.dispose();
    h.submitted[0].resolve(outcome);
    await h.flush();
    h.apply([authored("x")]);
    expect(h.scenes.length).toBe(count);
    expect(h.failures).toEqual([]);
  }
});
