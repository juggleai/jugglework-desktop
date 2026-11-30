// Collaborative view state for the whole-screen / macOS window canvas.
//
// The main window owns the authoritative scene and sends it with a revision.
// When the user finishes a stroke or an erase, the canvas reports it and holds
// the visual effect until the next scene arrives; that scene already includes
// the main window's decision (accepted, still pending, or rejected), so the
// hold is simply dropped. The canvas never keeps its own committed history.
import { MEETING_ANNOTATION_LIMITS } from "@jugglework/types/meeting-annotation";
import type { AnnotationElement } from "./annotation-model";

export const COLLAB_POINTS_PER_STROKE = MEETING_ANNOTATION_LIMITS.pointsPerStroke;

export type CollabCanvasView = {
  readonly revision: number;
  readonly scene: readonly AnnotationElement[];
  /** Finished strokes reported but not yet reflected in a received scene. */
  readonly heldStrokes: readonly AnnotationElement[];
  /** Erased ids reported but not yet reflected in a received scene. */
  readonly heldErase: ReadonlySet<string>;
};

export function createCollabCanvasView(): CollabCanvasView {
  return { revision: 0, scene: [], heldStrokes: [], heldErase: new Set() };
}

/** Older or repeated revisions are ignored; a newer scene replaces everything held. */
export function receiveCollabScene(view: CollabCanvasView, revision: number, scene: readonly AnnotationElement[]): CollabCanvasView {
  if (revision <= view.revision) return view;
  return { revision, scene, heldStrokes: [], heldErase: new Set() };
}

export function holdCollabStroke(view: CollabCanvasView, element: AnnotationElement): CollabCanvasView {
  return { ...view, heldStrokes: [...view.heldStrokes, element] };
}

export function holdCollabErase(view: CollabCanvasView, ids: readonly string[]): CollabCanvasView {
  return { ...view, heldErase: new Set([...view.heldErase, ...ids]) };
}

export function visibleCollabElements(view: CollabCanvasView): AnnotationElement[] {
  const present = new Set(view.scene.map(e => e.id));
  return [
    ...view.scene.filter(e => !view.heldErase.has(e.id)),
    ...view.heldStrokes.filter(e => !present.has(e.id)),
  ];
}

/** The contract caps a stroke at 256 points; further input is ignored. */
export function collabStrokeFull(element: AnnotationElement) {
  return element.type === "stroke" && element.points.length / 2 >= COLLAB_POINTS_PER_STROKE;
}
