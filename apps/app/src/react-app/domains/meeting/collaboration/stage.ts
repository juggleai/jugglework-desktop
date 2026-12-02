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
/** Local only: pending starts at submission and lasts through acceptance until removal. */
export type PreviewElement = { phase: "draft" | "pending"; element: AnnotationElementDraft };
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
  /**
   * The sharer reports it drew everything up to this server revision into the video. Accepted strokes
   * at or below it leave the preview: from then on the video carries them.
   */
  presentedUpTo(revision: number): void;
  /** Drops accepted strokes the sharer never presented, once PRESENT_FALLBACK_MS have passed. */
  expire(): void;
  /** True while a stroke waits to be presented, so the caller knows whether to keep polling. */
  hasPending(): boolean;
  dispose(): void;
};

const MAX_POINTS = MEETING_ANNOTATION_LIMITS.pointsPerStroke;
const round = (value: number) => Math.round(value * 10_000) / 10_000;
// Minimum drag, in picture pixels, for a shape (matches the local canvas rule).
const MIN_SHAPE_PX = 3;
const ERASER_TOLERANCE_PX = 6;
/**
 * How long an accepted stroke may stay in the preview without the sharer presenting it. A report is
 * not an event, so we poll for it; if the sharer never reports (it failed, or runs an older build)
 * the line must not stay in front of the picture for ever.
 */
export const PRESENT_FALLBACK_MS = 10_000;

export function createViewerStage(options: {
  submit(operation: AnnotationOperation): Promise<{ outcome: "accepted" | "rejected"; revision?: number }>;
  onPreview(elements: PreviewElement[]): void;
  /** A finished element was refused by the server. */
  onRejected?(): void;
  /** Needed for the eraser; without it the eraser deletes nothing. */
  selfSessionId?: string;
  newId?: () => string;
  /** Wall clock in ms; injectable for tests. */
  now?: () => number;
}): ViewerStage {
  const now = options.now ?? (() => Date.now());
  const newId = options.newId ?? (() => crypto.randomUUID().replace(/-/g, ""));
  let input: Input = { writable: false, rect: null, color: "#ef4444", size: 4, tool: "pen" };
  let scene: readonly AnnotationElement[] = [];
  let draft: AnnotationElementDraft | null = null;
  let erasing: Set<string> | null = null;
  // Submitted strokes. `revision` is what the server assigned on acceptance; `acceptedAt` starts the
  // fallback. Removed on rejection, once presented, or after the fallback.
  type Pending = { element: AnnotationElementDraft; accepted: boolean; revision?: number; acceptedAt?: number };
  let pending: Pending[] = [];
  // The highest presented revision reported so far; a stroke accepted later is checked against it.
  let presentedTo = 0;
  let disposed = false;

  const tool = () => input.tool ?? "pen";
  const emit = () => {
    if (disposed) return;
    const preview = pending.map<PreviewElement>(({ element }) => ({ phase: "pending", element }));
    if (draft) preview.push({ phase: "draft", element: draft });
    options.onPreview(preview);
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
  const meaningful = (element: AnnotationElementDraft) => {
    if (element.type === "stroke") return element.points.length >= 4;
    const { width, height } = pictureSize();
    const dx = Math.abs(element.x2 - element.x1) * width, dy = Math.abs(element.y2 - element.y1) * height;
    return element.kind === "arrow" ? Math.hypot(dx, dy) >= MIN_SHAPE_PX : dx >= MIN_SHAPE_PX && dy >= MIN_SHAPE_PX;
  };
  const send = (operation: AnnotationOperation, element?: AnnotationElementDraft) => {
    const entry: Pending | null = element ? { element, accepted: false } : null;
    if (entry) pending = [...pending, entry];
    emit();
    void options.submit(operation)
      .then(result => result, () => ({ outcome: "rejected" as const }))
      .then(result => {
        if (disposed) return;
        if (result.outcome === "rejected") {
          if (entry) pending = pending.filter(p => p !== entry);
          options.onRejected?.();
        } else if (entry) {
          entry.accepted = true;
          entry.acceptedAt = now();
          if (result.revision !== undefined) entry.revision = result.revision;
          // The sharer may already have reported a revision at or above this one.
          if (entry.revision !== undefined && entry.revision <= presentedTo) pending = pending.filter(p => p !== entry);
        }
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
    presentedUpTo(revision) {
      presentedTo = Math.max(presentedTo, revision);
      const next = pending.filter(p => !(p.accepted && p.revision !== undefined && p.revision <= presentedTo));
      if (next.length === pending.length) return;
      pending = next;
      emit();
    },
    expire() {
      const at = now();
      const next = pending.filter(p => !(p.accepted && p.acceptedAt !== undefined && at - p.acceptedAt >= PRESENT_FALLBACK_MS));
      if (next.length === pending.length) return;
      pending = next;
      emit();
    },
    hasPending() { return pending.length > 0; },
    dispose() {
      disposed = true;
      draft = null;
      erasing = null;
      pending = [];
    },
  };
}
