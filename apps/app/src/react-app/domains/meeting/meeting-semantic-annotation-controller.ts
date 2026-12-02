import type { MeetingSemanticKey, MeetingSemanticNativeEvent, MeetingSemanticScene } from "@jugglework/types/desktop-ipc";
import { writeMeetingSemanticAnnotation } from "@/app/lib/desktop";
import { createMeetingSemanticAnnotationSession, type SemanticPointerBatch } from "./meeting-semantic-annotation-session";
import type { WindowAnnotationScene } from "./window-annotation-events";
import type { SemanticCollabBinding } from "./collaboration/semantic-binding";

/**
 * `collab` returns the binding for the source being shared, or null for
 * single-user annotation. It is read when native opens, so a new native
 * session always binds to the current source.
 */
export function createMeetingSemanticAnnotationController(captureId: string, options: { collab?: () => SemanticCollabBinding | null } = {}) {
  let key: MeetingSemanticKey | null = null;
  let session: ReturnType<typeof createMeetingSemanticAnnotationSession> | null = null;
  let binding: SemanticCollabBinding | null = null;
  let input: ((batch: SemanticPointerBatch) => void) | null = null;
  let eventSeq = 0, sceneRevision = 0, previewRevision = 0, laserRevision = 0, sceneInFlight = false, previewInFlight = false, laserInFlight = false;
  // serverRevision: in collaborative mode, the server revision this scene was built from.
  let pendingScene: { revision: number; scene: WindowAnnotationScene; history: { canUndo: boolean; canClear: boolean }; serverRevision?: number } | null = null;
  let pendingPreview: { revision: number; epoch: number; hiddenElementIds: string[]; scene: WindowAnnotationScene } | null = null;
  let pendingLasers: { revision: number; epoch: number; scene: WindowAnnotationScene } | null = null;
  let protocolWrites = Promise.resolve<{ ok: boolean; reason?: string }>({ ok: true });
  const write = (input: Parameters<typeof writeMeetingSemanticAnnotation>[0]) => {
    protocolWrites = protocolWrites.then(() => writeMeetingSemanticAnnotation(input))
      .catch(() => ({ ok: false, reason: "native-write-failed" }));
    return protocolWrites;
  };
  const toScene = (value: WindowAnnotationScene): MeetingSemanticScene => ({ size: value.size, lasers: [], elements: value.elements.map(element => {
    if (element.type === "stroke") return { type: "stroke", id: element.id, color: element.color, size: element.size, highlight: element.highlight, points: element.points };
    return { type: "shape", id: element.id, kind: element.kind, color: element.color, size: element.size, x1: element.x1, y1: element.y1, x2: element.x2, y2: element.y2 };
  }) });
  // The controller does not own the binding; the store disposes it with the source.
  const close = () => { session?.dispose(); session = null; binding = null; key = null; input = null; pendingScene = null; pendingPreview = null; pendingLasers = null; sceneInFlight = false; previewInFlight = false; laserInFlight = false;
    protocolWrites = Promise.resolve({ ok: true }); eventSeq = 0; sceneRevision = 0; previewRevision = 0; laserRevision = 0; };
  const pumpScene = async (bound: MeetingSemanticKey) => {
    if (sceneInFlight) return;
    sceneInFlight = true;
    while (key === bound && pendingScene) {
      const next = pendingScene; pendingScene = null;
      const scene = toScene(next.scene);
      const result = await write({ ...bound, command: "apply-scene", sceneRevision: next.revision, scene, history: next.history });
      if (key !== bound) return;
      if (!result.ok) { close(); break; }
      if (next.serverRevision !== undefined) binding?.presented(next.serverRevision);
    }
    if (key === bound) sceneInFlight = false;
  };
  const pumpPreview = async (bound: MeetingSemanticKey) => {
    if (previewInFlight) return;
    previewInFlight = true;
    while (key === bound && pendingPreview) {
      const next = pendingPreview; pendingPreview = null;
      const result = await write({ ...bound, command: "apply-preview", previewRevision: next.revision,
        epoch: next.epoch, hiddenElementIds: next.hiddenElementIds, scene: toScene(next.scene) });
      if (key !== bound) return;
      if (!result.ok && result.reason !== "stale-preview") { close(); return; }
    }
    previewInFlight = false;
  };
  const pumpLasers = async (bound: MeetingSemanticKey) => {
    if (laserInFlight) return;
    laserInFlight = true;
    while (key === bound && pendingLasers) {
      const next = pendingLasers; pendingLasers = null;
      const result = await write({ ...bound, command: "apply-lasers", laserRevision: next.revision, epoch: next.epoch,
        lasers: next.scene.lasers.map(({ stroke, opacity }) => ({ stroke, opacity })) });
      if (key !== bound) return;
      if (!result.ok && result.reason !== "stale-laser") { close(); return; }
    }
    laserInFlight = false;
  };
  const receive = (event: MeetingSemanticNativeEvent) => {
    if (event.captureId !== captureId || !Number.isSafeInteger(event.seq) || event.seq <= 0) return;
    if (event.kind === "opened") {
      close();
      // A fresh key object identifies this opening for pending write callbacks.
      key = { captureId: event.captureId, annotationId: event.annotationId, nativeSessionId: event.nativeSessionId, generation: event.generation };
      eventSeq = event.seq;
      const bound = key;
      binding = options.collab?.() ?? null;
      session = createMeetingSemanticAnnotationSession({
        size: event.size,
        ...(binding ? { authority: binding } : {}),
        overlay: {
          sessionId: bound.nativeSessionId,
          onInput(callback) { input = callback; return () => { input = null; }; },
          setMode: (mode, style) => write(mode === "pointer" ? { ...bound, command: "mode", mode } : { ...bound, command: "mode", mode, style: style! }),
          abort: () => write({ ...bound, command: "abort" }),
        },
        onScene(scene, committed, preview, laserEpoch) {
          if (key !== bound || !session) return;
          if (laserEpoch !== undefined) { pendingLasers = { revision: ++laserRevision, epoch: laserEpoch, scene }; void pumpLasers(bound); }
          if (committed) {
            pendingPreview = null;
            pendingScene = { revision: ++sceneRevision, scene, history: session.getHistory(),
              ...(binding ? { serverRevision: binding.sceneRevision() } : {}) };
            void pumpScene(bound);
            return;
          }
          if (!preview) return;
          pendingPreview = { revision: ++previewRevision, epoch: preview?.epoch ?? -1, hiddenElementIds: preview?.hiddenElementIds ?? [], scene };
          void pumpPreview(bound);
        },
        onFailure() { if (key === bound) close(); },
      });
      // The authority replays its current scene while the session is being
      // constructed, before `session` is assigned above; publish it again now.
      if (binding) session.republish();
      return;
    }
    if (!key || event.annotationId !== key.annotationId || event.nativeSessionId !== key.nativeSessionId || event.generation !== key.generation || event.seq <= eventSeq) return;
    eventSeq = event.seq;
    if (event.kind === "pointer") input?.(event.batch);
    else if (event.kind === "toolbar") {
      const command = event.command as { type?: string; tool?: { tool?: string; color?: string; size?: number } };
      if (command.type === "tool" && command.tool?.tool === "pointer") void session?.setPointer();
       else if (command.type === "tool" && ["laser", "pen", "highlighter", "rectangle", "ellipse", "arrow", "eraser"].includes(command.tool?.tool ?? ""))
         void session?.setTool(command.tool as Parameters<NonNullable<typeof session>["setTool"]>[0]);
      else if (command.type === "undo") session?.undo();
      else if (command.type === "clear") session?.clear();
    } else if (event.kind === "state") session?.clearTransient(event.epoch);
    else if (event.kind === "closed") close();
  };
  return { receive, close };
}
