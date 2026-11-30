// Participant input over a remote share tile (no React, so it can be unit tested).
//
// Tools: pen, highlighter, rectangle, ellipse, arrow and eraser. Points are
// normalized against the video's real picture rect; input never starts on the
// black bars. Finished elements go to the viewer source; the local preview
// shows the live draft and each submitted element until the server rejects it
// or the sharer reports a scene containing it. Formal ink always comes from
// the video. The eraser deletes only the caller's own elements; the server
// enforces the same rule.
import {
  MEETING_ANNOTATION_LIMITS, type AnnotationElement, type AnnotationElementDraft, type AnnotationOperation,
} from "@jugglework/types/meeting-annotation";
import { annotationElementHitTest } from "../../annotation/annotation-model";
import { normalizeVideoPoint, type Rect } from "./geometry";

type Color = "#ef4444" | "#facc15" | "#22c55e" | "#3b82f6" | "#a855f7";
export type ViewerTool = "pen" | "highlighter" | "rectangle" | "ellipse" | "arrow" | "eraser";
export type PreviewElement = AnnotationElementDraft;
type Point = { x: number; y: number };
type Input = { writable: boolean; rect: Rect | null; color: Color; size: number; tool?: ViewerTool };

export type ViewerStage = {
  setInput(input: Input): void;
  /** The current canonical scene, used by the eraser to find the caller's elements. */
  setScene(elements: readonly AnnotationElement[]): void;
  down(point: Point): void;
  move(point: Point): void;
  up(point: Point): void;
  cancel(): void;
  /** Element ids present in a scene the sharer has presented. */
  presented(ids: ReadonlySet<string>): void;
  dispose(): void;
};

const MAX_POINTS = MEETING_ANNOTATION_LIMITS.pointsPerStroke;
const round = (value: number) => Math.round(value * 10_000) / 10_000;
// Minimum drag, in picture pixels, for a shape (matches the local canvas rule).
const MIN_SHAPE_PX = 3;
const ERASER_TOLERANCE_PX = 6;

export function createViewerStage(options: {
  submit(operation: AnnotationOperation): Promise<"accepted" | "rejected">;
  onPreview(elements: PreviewElement[]): void;
  /** A finished element was refused by the server. */
  onRejected?(): void;
  /** Needed for the eraser; without it the eraser deletes nothing. */
  selfSessionId?: string;
  newId?: () => string;
}): ViewerStage {
  const newId = options.newId ?? (() => crypto.randomUUID().replace(/-/g, ""));
  let input: Input = { writable: false, rect: null, color: "#ef4444", size: 4, tool: "pen" };
  let scene: readonly AnnotationElement[] = [];
  let draft: PreviewElement | null = null;
  let erasing: Set<string> | null = null;
  // Submitted, not yet confirmed: removed on rejection or once presented.
  let pending: Array<{ element: PreviewElement; accepted: boolean }> = [];
  let disposed = false;

  const tool = () => input.tool ?? "pen";
  const emit = () => {
    if (disposed) return;
    options.onPreview([...pending.map(p => p.element), ...(draft ? [draft] : [])]);
  };
  const point = (raw: Point) => input.rect ? normalizeVideoPoint(raw, input.rect) : null;
  const pictureSize = () => ({ width: input.rect?.width ?? 0, height: input.rect?.height ?? 0 });

  const extend = (p: Point) => {
    if (!draft) return;
    const x = round(p.x), y = round(p.y);
    if (draft.type === "shape") { draft = { ...draft, x2: x, y2: y }; return; }
    if (draft.points.length >= MAX_POINTS * 2) return;
    const n = draft.points.length;
    if (n >= 2 && draft.points[n - 2] === x && draft.points[n - 1] === y) return;
    draft = { ...draft, points: [...draft.points, x, y] };
  };
  const eraseAt = (p: Point) => {
    if (!erasing || !options.selfSessionId) return;
    for (const element of scene) {
      if (element.authorSessionId !== options.selfSessionId || erasing.has(element.id)) continue;
      if (annotationElementHitTest(element, p, pictureSize(), ERASER_TOLERANCE_PX)) erasing.add(element.id);
    }
  };
  const meaningful = (element: PreviewElement) => {
    if (element.type === "stroke") return element.points.length >= 4;
    const { width, height } = pictureSize();
    const dx = Math.abs(element.x2 - element.x1) * width, dy = Math.abs(element.y2 - element.y1) * height;
    return element.kind === "arrow" ? Math.hypot(dx, dy) >= MIN_SHAPE_PX : dx >= MIN_SHAPE_PX && dy >= MIN_SHAPE_PX;
  };
  const send = (operation: AnnotationOperation, element?: PreviewElement) => {
    const entry = element ? { element, accepted: false } : null;
    if (entry) pending = [...pending, entry];
    emit();
    void options.submit(operation)
      .then(outcome => outcome, () => "rejected" as const)
      .then(outcome => {
        if (disposed) return;
        if (outcome === "rejected") {
          if (entry) pending = pending.filter(p => p !== entry);
          options.onRejected?.();
        } else if (entry) entry.accepted = true;
        emit();
      });
  };
  const finish = () => {
    if (erasing) {
      const ids = [...erasing].slice(0, MEETING_ANNOTATION_LIMITS.idsPerDelete);
      erasing = null;
      if (ids.length) send({ type: "delete", elementIds: ids });
      return;
    }
    const element = draft;
    draft = null;
    if (!element || !meaningful(element)) { emit(); return; }
    send({ type: "add", element }, element);
  };

  return {
    setInput(next) {
      const layoutChanged = next.rect?.x !== input.rect?.x || next.rect?.y !== input.rect?.y ||
        next.rect?.width !== input.rect?.width || next.rect?.height !== input.rect?.height;
      const toolChanged = (next.tool ?? "pen") !== tool();
      input = next;
      if ((draft || erasing) && (layoutChanged || toolChanged || !next.writable)) { draft = null; erasing = null; emit(); }
    },
    setScene(elements) { scene = elements; },
    down(raw) {
      if (disposed || !input.writable) return;
      const p = point(raw);
      if (!p) return;
      const current = tool();
      if (current === "eraser") { erasing = new Set(); eraseAt(p); return; }
      const x = round(p.x), y = round(p.y);
      draft = current === "pen" || current === "highlighter"
        ? { id: newId(), type: "stroke", color: input.color, size: input.size, highlight: current === "highlighter", points: [x, y] }
        : { id: newId(), type: "shape", kind: current, color: input.color, size: input.size, x1: x, y1: y, x2: x, y2: y };
      emit();
    },
    move(raw) {
      if (!draft && !erasing) return;
      const p = point(raw);
      if (!p) return;
      if (erasing) { eraseAt(p); return; }
      extend(p);
      emit();
    },
    up(raw) {
      if (!draft && !erasing) return;
      const p = point(raw);
      if (p) { if (erasing) eraseAt(p); else extend(p); }
      finish();
    },
    cancel() {
      if (!draft && !erasing) return;
      draft = null;
      erasing = null;
      emit();
    },
    presented(ids) {
      const next = pending.filter(p => !(p.accepted && ids.has(p.element.id)));
      if (next.length === pending.length) return;
      pending = next;
      emit();
    },
    dispose() {
      disposed = true;
      draft = null;
      erasing = null;
      pending = [];
    },
  };
}
