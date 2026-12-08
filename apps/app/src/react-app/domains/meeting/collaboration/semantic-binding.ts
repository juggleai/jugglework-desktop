// Binds one collaborative annotation source to the Windows semantic overlay.
//
// The semantic session keeps input local and hands committed changes to the
// authority adapter, which submits them to the collaboration session. Native
// draws the server scene plus this sharer's not-yet-confirmed strokes
// (decision A: the sharer's own ink never blinks out during the round trip).
//
// `presented` reports only the server revision a confirmed native write was
// built from; optimistic strokes are never claimed as presented. The
// controller reads `sceneRevision()` when it queues a committed scene and
// passes that number back once native ACKs the write.
import type { AnnotationOperation } from "@jugglework/types/meeting-annotation";
import type { AnnotationElement } from "../../annotation/annotation-model";
import type { SemanticAnnotationAuthority } from "../meeting-semantic-annotation-session";
import type { CollabState } from "./reducer";
import { createSemanticCollabAuthority, type SemanticCollabRejection } from "./semantic-authority";

type History = { canUndo: boolean; canClear: boolean };

export type SemanticCollabBinding = SemanticAnnotationAuthority & {
  /** Feed every collaboration session state change here. */
  update(state: { collab: CollabState | null; writable: boolean }): void;
  /** The server revision the most recently published scene was built from. */
  sceneRevision(): number;
  /** Native confirmed drawing a scene built from `revision`. */
  presented(revision: number): void;
  dispose(): void;
};

export function createSemanticCollabBinding(options: {
  selfSessionId: string;
  isOwner: boolean;
  submit(operation: AnnotationOperation): Promise<"accepted" | "rejected">;
  /** The highest server revision native has drawn; called once per new revision. */
  onPresented(revision: number): void;
  onRejected(reason: SemanticCollabRejection): void;
}): SemanticCollabBinding {
  let listener: ((elements: AnnotationElement[], history: History) => void) | null = null;
  let disposed = false;
  let revision = 0;
  let reported = 0;
  let latest: { elements: AnnotationElement[]; history: History } | null = null;

  const authority = createSemanticCollabAuthority({
    selfSessionId: options.selfSessionId,
    isOwner: options.isOwner,
    submit: options.submit,
    onScene(elements, history) {
      latest = { elements, history };
      if (!disposed) listener?.(elements, history);
    },
    onRejected: options.onRejected,
  });

  return {
    commitStroke: element => authority.commitStroke(element),
    erase: ids => authority.erase(ids),
    undo: () => authority.undo(),
    clear: () => authority.clear(),
    subscribe(next) {
      listener = next;
      if (latest && !disposed) next(latest.elements, latest.history);
      return () => { if (listener === next) listener = null; };
    },
    update({ collab, writable }) {
      if (disposed || !collab) return;
      revision = collab.revision;
      authority.applyAuthority({ elements: collab.elements, undoTargetOpId: collab.myUndo.at(-1)?.opId ?? null, writable });
    },
    sceneRevision: () => revision,
    presented(at) {
      if (disposed || at <= reported) return;
      reported = at;
      try { options.onPresented(at); } catch { /* observer isolation */ }
    },
    dispose() {
      disposed = true;
      listener = null;
      authority.dispose();
    },
  };
}
