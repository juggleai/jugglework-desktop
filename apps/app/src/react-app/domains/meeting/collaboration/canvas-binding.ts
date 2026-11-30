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

export type CanvasDiagnostic =
  | { step: "feed"; serverRevision: number; elements: number; writable: boolean }
  | { step: "send"; canvasRevision: number; serverRevision: number; elements: number }
  | { step: "write"; canvasRevision: number; serverRevision: number; elements: number; ok: boolean; reason?: string };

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
  /** Counts and codes only: never element ids, points or error text. */
  diagnose?(entry: CanvasDiagnostic): void;
}): CanvasCollabBinding {
  let disposed = false;
  let serverRevision = 0;
  let reported = 0;
  let canvasRevision = 0;
  // Which server revision each canvas write was built from.
  const writeRevision = new Map<number, number>();
  let history: History = { canUndo: false, canClear: false };
  let fed = false;
  // The main process fails a write the canvas never answered ("ack-timeout"). That
  // is usually a canvas that was not ready yet, so the same scene is sent again a
  // few times before it counts as a presentation failure.
  const MAX_ACK_RESENDS = 3;
  let resends = 0;
  let latestScene: AnnotationElement[] | null = null;
  const diagnose = (entry: CanvasDiagnostic) => {
    try { options.diagnose?.(entry); } catch { /* diagnostics cannot break drawing */ }
  };

  const fail = (reason: string) => {
    if (disposed) return;
    try { options.onFailed(reason); } catch { /* observer isolation */ }
  };
  const target: PresentationTarget = {
    async write(_key, revision, scene) {
      const server = writeRevision.get(revision) ?? 0;
      writeRevision.delete(revision);
      let result: { ok: boolean; reason?: string };
      // Recorded before the canvas answers: a write that never returns leaves only this entry.
      diagnose({ step: "send", canvasRevision: revision, serverRevision: server, elements: scene.length });
      try {
        result = await options.write({ collabId: options.collabId, revision, history,
          scene: { size: { width: 1, height: 1 }, lasers: [], elements: scene as MeetingSemanticScene["elements"] } });
      } catch {
        // Error text can carry channel details; keep only that the write threw.
        diagnose({ step: "write", canvasRevision: revision, serverRevision: server, elements: scene.length, ok: false, reason: "write-threw" });
        throw new Error("native-write-failed");
      }
      diagnose(result.ok
        ? { step: "write", canvasRevision: revision, serverRevision: server, elements: scene.length, ok: true }
        : { step: "write", canvasRevision: revision, serverRevision: server, elements: scene.length, ok: false, reason: String(result.reason ?? "unknown").slice(0, 40) });
      // Report each server revision once; a later write of the same server
      // revision (e.g. adding a pending stroke) is not a new presentation.
      if (result.ok && !disposed && server > reported) {
        reported = server;
        try { options.onPresented(server); } catch { /* observer isolation */ }
      }
      if (!result.ok && result.reason === "ack-timeout" && !disposed && resends < MAX_ACK_RESENDS && latestScene) {
        resends++;
        // Sent again as a new canvas write of the same scene; a newer scene already queued wins.
        resend();
        return { ok: true };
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
      latestScene = elements;
      resends = 0;
      send(elements);
    },
    onRejected: reason => { if (!disposed) options.onRejected?.(reason); },
  });

  function send(elements: AnnotationElement[]) {
    const revision = ++canvasRevision;
    writeRevision.set(revision, serverRevision);
    void presentation.apply(options.key, revision, elements.map(element => ({
      ...element, authorUserId: "-", authorSessionId: "-", createdRevision: 1,
    })) as never);
  }
  function resend() {
    if (latestScene) send(latestScene);
  }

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
      if (!fed) { fed = true; diagnose({ step: "feed", serverRevision: collab.revision, elements: collab.elements.length, writable }); }
      serverRevision = collab.revision;
      authority.applyAuthority({ elements: collab.elements, undoTargetOpId: collab.myUndo.at(-1)?.opId ?? null, writable });
    },
    dispose: stop,
  };
}
