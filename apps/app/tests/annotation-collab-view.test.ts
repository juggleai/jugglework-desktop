import { expect, test } from "bun:test";
import { MEETING_ANNOTATION_LIMITS } from "@jugglework/types/meeting-annotation";
import type { AnnotationElement } from "../src/react-app/domains/annotation/annotation-model";
import {
  COLLAB_POINTS_PER_STROKE, collabStrokeFull, createCollabCanvasView, holdCollabErase, holdCollabStroke,
  receiveCollabScene, visibleCollabElements,
} from "../src/react-app/domains/annotation/annotation-collab-view";

const stroke = (id: string, points = [0.1, 0.1, 0.2, 0.2]): AnnotationElement =>
  ({ id, type: "stroke", color: "#ef4444", size: 4, highlight: false, points });
const ids = (elements: readonly AnnotationElement[]) => elements.map(e => e.id);

test("the canvas shows the received scene and ignores older or repeated revisions", () => {
  let view = createCollabCanvasView();
  expect(visibleCollabElements(view)).toEqual([]);
  view = receiveCollabScene(view, 2, [stroke("a"), stroke("b")]);
  expect(ids(visibleCollabElements(view))).toEqual(["a", "b"]);
  expect(receiveCollabScene(view, 2, [])).toBe(view);
  expect(receiveCollabScene(view, 1, [])).toBe(view);
  expect(view.revision).toBe(2);
});

test("a finished stroke stays visible until the next scene, which then decides", () => {
  let view = receiveCollabScene(createCollabCanvasView(), 1, [stroke("a")]);
  view = holdCollabStroke(view, stroke("pen-1"));
  expect(ids(visibleCollabElements(view))).toEqual(["a", "pen-1"]);
  // The next scene contains it (accepted or pending): shown once, not twice.
  const accepted = receiveCollabScene(view, 2, [stroke("a"), stroke("pen-1")]);
  expect(ids(visibleCollabElements(accepted))).toEqual(["a", "pen-1"]);
  // Or it does not (rejected): it disappears.
  const rejected = receiveCollabScene(view, 2, [stroke("a")]);
  expect(ids(visibleCollabElements(rejected))).toEqual(["a"]);
});

test("a held stroke is not drawn twice if the scene already has it", () => {
  let view = receiveCollabScene(createCollabCanvasView(), 1, [stroke("pen-1")]);
  view = holdCollabStroke(view, stroke("pen-1"));
  expect(ids(visibleCollabElements(view))).toEqual(["pen-1"]);
});

test("erased ids stay hidden until the next scene, which then decides", () => {
  let view = receiveCollabScene(createCollabCanvasView(), 1, [stroke("mine"), stroke("theirs")]);
  view = holdCollabErase(view, ["mine", "theirs"]);
  expect(ids(visibleCollabElements(view))).toEqual([]);
  // The main window only deletes the caller's own elements: "theirs" comes back.
  view = receiveCollabScene(view, 2, [stroke("theirs")]);
  expect(ids(visibleCollabElements(view))).toEqual(["theirs"]);
});

test("holding never mutates the previous view", () => {
  const base = receiveCollabScene(createCollabCanvasView(), 1, [stroke("a")]);
  const held = holdCollabErase(holdCollabStroke(base, stroke("b")), ["a"]);
  expect(ids(visibleCollabElements(base))).toEqual(["a"]);
  expect(ids(visibleCollabElements(held))).toEqual(["b"]);
});

test("strokes stop growing at the contract's per-stroke point limit", () => {
  expect(COLLAB_POINTS_PER_STROKE).toBe(MEETING_ANNOTATION_LIMITS.pointsPerStroke);
  const full = stroke("x", new Array(COLLAB_POINTS_PER_STROKE * 2).fill(0.5));
  expect(collabStrokeFull(full)).toBe(true);
  expect(collabStrokeFull(stroke("y", new Array(COLLAB_POINTS_PER_STROKE * 2 - 2).fill(0.5)))).toBe(false);
  expect(collabStrokeFull({ id: "s", type: "shape", kind: "arrow", color: "#ef4444", size: 4, x1: 0, y1: 0, x2: 1, y2: 1 })).toBe(false);
});
