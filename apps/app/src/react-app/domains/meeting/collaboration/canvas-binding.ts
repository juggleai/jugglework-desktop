// Binds one collaborative annotation source to the whole-screen / macOS window
// canvas. The counterpart of semantic-binding.ts for the legacy canvas.
//
// - The authority adapter (semantic-authority.ts) turns canvas operations into
//   server operations and keeps this sharer's pending strokes visible.
// - presentation.ts serializes and coalesces scene writes to the canvas.
// - `presented` names only the server revision a confirmed write was built
//   from; pending strokes are never claimed as presented.
import type { AnnotationOperation, AnnotationSourceKey } from "@jugglework/types/meeting-annotation";
import type { MeetingAnnotationCollabEvent, MeetingSemanticScene } from "@jugglework/types/desktop-ipc";
import type { AnnotationElement } from "../../annotation/annotation-model";
import { createAnnotationPresentation, type PresentationTarget } from "./presentation";
import type { CollabState } from "./reducer";
import { createSemanticCollabAuthority, type SemanticCollabRejection } from "./semantic-authority";

type History = { canUndo: boolean; canClear: boolean };
type CanvasWrite = (input: { collabId: string; revision: number; scene: MeetingSemanticScene; history: History }) => Promise<{ ok: boolean; reason?: string }>;

export type CanvasCollabBinding = {
  update(state: { collab: CollabState | null; writable: boolean }): void;
  dispose(): void;
};

export function createCanvasCollabBinding(options: {
  collabId: string;
  key: AnnotationSourceKey;
  selfSessionId: string;
  isOwner: boolean;
  /** writeMeetingAnnotationCollabScene in production. */
  write: CanvasWrite;
  /** Subscribes to `jugglework:meeting:annotation-collab` events. */
  events(callback: (event: MeetingAnnotationCollabEvent) => void): () => void;
  submit(operation: AnnotationOperation): Promise<"accepted" | "rejected">;
  onPresented(revision: number): void;
  /** The canvas is gone or rejected a write; the caller pauses the source. */
  onFailed(reason: string): void;
  onRejected?(reason: SemanticCollabRejection): void;
}): CanvasCollabBinding {
  let disposed = false;
  let serverRevision = 0;
  let reported = 0;
  let canvasRevision = 0;
  // Which server revision each canvas write was built from.
  const writeRevision = new Map<number, number>();
  let history: History = { canUndo: false, canClear: false };

  const fail = (reason: string) => {
    if (disposed) return;
    try { options.onFailed(reason); } catch { /* observer isolation */ }
  };
  const target: PresentationTarget = {
    async write(_key, revision, scene) {
      const server = writeRevision.get(revision) ?? 0;
      writeRevision.delete(revision);
      const result = await options.write({ collabId: options.collabId, revision, history,
        scene: { size: { width: 1, height: 1 }, lasers: [], elements: scene as MeetingSemanticScene["elements"] } });
      // Report each server revision once; a later write of the same server
      // revision (e.g. adding a pending stroke) is not a new presentation.
      if (result.ok && !disposed && server > reported) {
        reported = server;
        try { options.onPresented(server); } catch { /* observer isolation */ }
      }
      // A newer write replacing this one is normal coalescing, not a failure.
      return result.ok || result.reason === "superseded" ? { ok: true } : result;
    },
    async clear() {},
    dispose() {},
  };
  // onPresented above reports the server revision; the presentation's own
  // revision is the canvas write counter.
  const presentation = createAnnotationPresentation({ target, onPresented: () => {}, onFailed: (_key, reason) => fail(reason) });

  const authority = createSemanticCollabAuthority({
    selfSessionId: options.selfSessionId,
    isOwner: options.isOwner,
    submit: options.submit,
    onScene(elements: AnnotationElement[], next) {
      if (disposed) return;
      history = next;
      const revision = ++canvasRevision;
      writeRevision.set(revision, serverRevision);
      void presentation.apply(options.key, revision, elements.map(element => ({
        ...element, authorUserId: "-", authorSessionId: "-", createdRevision: 1,
      })) as never);
    },
    onRejected: reason => { if (!disposed) options.onRejected?.(reason); },
  });

  const unsubscribe = options.events(event => {
    if (disposed || event.collabId !== options.collabId) return;
    if (event.kind === "closed") { fail("canvas-closed"); stop(); return; }
    const op = event.op;
    if (op.kind === "stroke") authority.commitStroke(op.element as AnnotationElement);
    else if (op.kind === "erase") authority.erase(op.ids);
    else if (op.kind === "undo") authority.undo();
    else authority.clear();
  });

  function stop() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    authority.dispose();
    presentation.dispose();
    writeRevision.clear();
  }

  return {
    update({ collab, writable }) {
      if (disposed || !collab) return;
      serverRevision = collab.revision;
      authority.applyAuthority({ elements: collab.elements, undoTargetOpId: collab.myUndo.at(-1)?.opId ?? null, writable });
    },
    dispose: stop,
  };
}
