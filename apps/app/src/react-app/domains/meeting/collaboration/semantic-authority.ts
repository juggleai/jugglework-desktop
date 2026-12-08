// Authority adapter for the Windows semantic overlay in collaborative mode.
//
// Locally drawn elements become operations; the server scene is authoritative.
// While an operation is in flight its effect is shown optimistically so the
// sharer never sees their own stroke vanish and reappear; once the server
// scene arrives, or the operation is rejected, the optimistic effect is dropped.
//
// Only the eraser, undo and clear differ from local mode: participants may only
// delete their own elements, undo targets the server's top-of-stack opId, and
// clear is owner-only.
import {
  MEETING_ANNOTATION_LIMITS, annotationScenePoints,
  type AnnotationElement as CollabElement, type AnnotationElementDraft, type AnnotationOperation,
} from "@jugglework/types/meeting-annotation";
import type { AnnotationElement } from "../../annotation/annotation-model";
import { toPresentedElements } from "./presentation";

export type SemanticCollabHistory = { canUndo: boolean; canClear: boolean };
export type SemanticCollabRejection = "submit-rejected" | "not-writable" | "scene-full" | "erase-others";

export type SemanticCollabAuthority = {
  /** Called with the server scene whenever the session reaches a new revision. */
  applyAuthority(input: { elements: readonly CollabElement[]; undoTargetOpId: string | null; writable: boolean }): void;
  commitStroke(element: AnnotationElement): void;
  erase(ids: readonly string[]): void;
  undo(): void;
  clear(): void;
  dispose(): void;
};

type Optimistic = { id: number; added?: AnnotationElement; hidden?: ReadonlySet<string> };

const draftOf = (element: AnnotationElement): AnnotationElementDraft => toPresentedElements([{
  ...element, authorUserId: "-", authorSessionId: "-", createdRevision: 1,
} as CollabElement])[0] as AnnotationElementDraft;

export function createSemanticCollabAuthority(options: {
  selfSessionId: string;
  isOwner: boolean;
  submit(operation: AnnotationOperation): Promise<"accepted" | "rejected">;
  onScene(elements: AnnotationElement[], history: SemanticCollabHistory): void;
  onRejected(reason: SemanticCollabRejection): void;
}): SemanticCollabAuthority {
  let authority: readonly CollabElement[] = [];
  let undoTarget: string | null = null;
  let writable = false;
  let disposed = false;
  let pending: Optimistic[] = [];
  let nextId = 0;

  const visible = (): AnnotationElement[] => {
    const hidden = new Set<string>();
    for (const entry of pending) entry.hidden?.forEach(id => hidden.add(id));
    const present = new Set(authority.map(e => e.id));
    const base = toPresentedElements(authority.filter(e => !hidden.has(e.id)));
    // An added element already present in the server scene is not drawn twice.
    const added = pending.flatMap(entry => entry.added && !present.has(entry.added.id) ? [entry.added] : []);
    return [...base, ...added];
  };
  const emit = () => {
    if (disposed) return;
    try {
      options.onScene(visible(), {
        canUndo: writable && undoTarget !== null,
        canClear: writable && options.isOwner && authority.length > 0,
      });
    } catch { /* observers cannot break the adapter */ }
  };
  const reject = (reason: SemanticCollabRejection) => {
    if (disposed) return;
    try { options.onRejected(reason); } catch { /* observer isolation */ }
  };
  const run = (operation: AnnotationOperation, effect: Omit<Optimistic, "id">) => {
    const entry: Optimistic = { id: ++nextId, ...effect };
    pending = [...pending, entry];
    emit();
    // emit and reject are no-ops after dispose, so late replies change nothing visible.
    const settle = (outcome: "accepted" | "rejected") => {
      pending = pending.filter(p => p.id !== entry.id);
      if (outcome === "rejected") reject("submit-rejected");
      emit();
    };
    void options.submit(operation).then(settle, () => settle("rejected"));
  };

  return {
    applyAuthority(input) {
      if (disposed) return;
      authority = input.elements;
      undoTarget = input.undoTargetOpId;
      writable = input.writable;
      emit();
    },
    commitStroke(element) {
      if (disposed) return;
      if (!writable) { reject("not-writable"); emit(); return; }
      const draft = draftOf(element);
      const projected = [...visible(), draft as AnnotationElement];
      if (projected.length > MEETING_ANNOTATION_LIMITS.elementsPerSource ||
          annotationScenePoints(projected as AnnotationElementDraft[]) > MEETING_ANNOTATION_LIMITS.scenePoints) {
        reject("scene-full"); emit(); return;
      }
      run({ type: "add", element: draft }, { added: draft as AnnotationElement });
    },
    erase(ids) {
      if (disposed) return;
      if (!writable) { reject("not-writable"); emit(); return; }
      const own = new Set(authority.filter(e => e.authorSessionId === options.selfSessionId).map(e => e.id));
      const mine = ids.filter(id => own.has(id));
      if (!mine.length) { reject("erase-others"); emit(); return; }
      run({ type: "delete", elementIds: mine }, { hidden: new Set(mine) });
    },
    undo() {
      if (disposed) return;
      if (!writable) { reject("not-writable"); emit(); return; }
      if (undoTarget === null) return;
      run({ type: "undo", targetOpId: undoTarget }, {});
    },
    clear() {
      if (disposed) return;
      if (!writable || !options.isOwner) { reject("not-writable"); emit(); return; }
      run({ type: "clear" }, { hidden: new Set(authority.map(e => e.id)) });
    },
    dispose() {
      disposed = true;
      pending = [];
    },
  };
}
