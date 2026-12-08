// Ties the sharer's collaborative source to the annotation lifecycle.
//
//   toggle on:  prepare()  -> gate, create source, open session (before the
//               native/canvas annotation opens, so its first scene is the
//               server scene)
//               open annotation
//               attachCanvas()  for the whole-screen / macOS window canvas;
//               the Windows semantic controller pulls semanticBinding() itself
//   toggle off, annotation exits, share stops, leave: close(reason)
//
// Every step is fenced by a generation so a slow request from an earlier
// prepare can never attach to, or reopen, a later source.
import type { MeetingCollabNotice } from "@jugglework/types/meeting-annotation";
import type { MeetingAnnotationCollabEvent, MeetingAnnotationDrawingSpace, MeetingSemanticScene } from "@jugglework/types/desktop-ipc";
import { resolveCollabAnnotationGate } from "./gate";
import type { CanvasDiagnostic } from "./canvas-binding";
import type { SemanticCollabBinding } from "./semantic-binding";
import type { SemanticCollabRejection } from "./semantic-authority";
import { annotationEndText } from "./end-reason";
import { openSharerSource, type SharerCloseReason, type SharerPauseReason, type SharerSource } from "./sharer-source";
import type { AnnotationTransport } from "./transport";

export type SharerContext = { meetingId: string; sessionId: string; chatroomId: string };
type History = { canUndo: boolean; canClear: boolean };

export type SharerLifecycleDeps = {
  /** Current meeting membership, or null when not in a meeting. */
  context(): SharerContext | null;
  /** The published share being annotated. Its size comes from the presenter. */
  shareKind(): "screen" | "window" | null;
  localFlag(): Promise<boolean | undefined>;
  transport(sessionId: string): AnnotationTransport;
  subscribeNotices(chatroomId: string, meetingId: string, receive: (notice: MeetingCollabNotice) => void): () => void;
  canvas: {
    start(space?: MeetingAnnotationDrawingSpace): Promise<{ collabId: string }>;
    write(input: { collabId: string; revision: number; scene: MeetingSemanticScene; history: History }): Promise<{ ok: boolean; reason?: string }>;
    events(callback: (event: MeetingAnnotationCollabEvent) => void): () => void;
    /** Counts and codes only; see CanvasDiagnostic. */
    diagnose?(entry: CanvasDiagnostic): void;
  };
  /** User-facing notice; collaboration failures never stop sharing or local annotation. */
  notify(message: string): void;
  /** Records why prepare() fell back to local annotation. Never carries credentials or content. */
  diagnose(reason: PrepareFallbackReason): void;
};

/** Why a new share used local annotation instead of a collaborative source. */
export type PrepareFallbackReason =
  | "no-meeting" | "no-share-shape" | "local-disabled" | "server-disabled" | "capabilities-failed" | "create-failed";

// Off by configuration is the normal case; only faults are shown to the user.
const FALLBACK_NOTICE: Partial<Record<PrepareFallbackReason, string>> = {
  "no-meeting": "多人标注暂不可用（当前不在会议中），已使用本机标注。",
  "no-share-shape": "多人标注暂不可用（读不到共享画面的尺寸），已使用本机标注。",
  "capabilities-failed": "多人标注暂不可用（无法确认服务端是否开启），已使用本机标注。",
  "create-failed": "多人标注暂不可用（创建标注失败），已使用本机标注。",
};

export type SharerLifecycle = {
  /** Resolves true when a collaborative source is ready for the annotation about to open. */
  prepare(size: MeetingAnnotationDrawingSpace["size"] | null): Promise<boolean>;
  attachCanvas(space?: MeetingAnnotationDrawingSpace): Promise<void>;
  semanticBinding(): SemanticCollabBinding | null;
  pause(reason: SharerPauseReason): void;
  resume(): void;
  setParticipantsAllowed(allowed: boolean): Promise<boolean>;
  close(reason: SharerCloseReason): void;
  active(): boolean;
};

const REJECTION_TEXT: Record<SemanticCollabRejection, string> = {
  "submit-rejected": "这一笔没有被服务端接受，已撤回。",
  "not-writable": "标注同步中，请稍后再画。",
  "scene-full": "标注内容已达上限，请先清空或撤销部分笔迹。",
  "erase-others": "只能擦除自己画的笔迹。",
};

export function createSharerLifecycle(deps: SharerLifecycleDeps): SharerLifecycle {
  let generation = 0;
  let source: SharerSource | null = null;

  const end = () => { generation++; const current = source; source = null; return current; };

  return {
    async prepare(size) {
      end()?.close("owner");
      const run = generation;
      const fallback = (reason: PrepareFallbackReason) => {
        if (run !== generation) return false;       // superseded by close() or a newer prepare(): not a fault
        try { deps.diagnose(reason); } catch { /* diagnostics cannot break annotation */ }
        const notice = FALLBACK_NOTICE[reason];
        if (notice) deps.notify(notice);
        return false;
      };
      const context = deps.context();
      const localFlag = await deps.localFlag();
      if (run !== generation) return false;
      if (!localFlag) return fallback("local-disabled");
      if (!context) return fallback("no-meeting");
      const kind = deps.shareKind();
      if (!kind || !size) return fallback("no-share-shape");
      const transport = deps.transport(context.sessionId);
      const gate = await resolveCollabAnnotationGate({ localFlag, capabilities: () => transport.capabilities(context.meetingId) });
      if (run !== generation || !gate.enabled) {
        transport.dispose();
        return gate.enabled ? false : fallback(gate.reason === "local-disabled" ? "local-disabled" : gate.reason === "server-disabled" ? "server-disabled" : "capabilities-failed");
      }
      try {
        const opened = await openSharerSource({
          meetingId: context.meetingId, selfSessionId: context.sessionId, kind, ...size, transport,
          subscribeNotices: receive => deps.subscribeNotices(context.chatroomId, context.meetingId, receive),
          onEnded: reason => {
            if (source !== opened) return;
            end();
            // A remote close ends annotation only; the share and its media continue.
            deps.notify(annotationEndText(reason, "sharer"));
          },
          onRejected: reason => { if (source === opened) deps.notify(REJECTION_TEXT[reason]); },
        });
        if (run !== generation) { opened.close("owner"); return false; }
        source = opened;
        return true;
      } catch {
        return fallback("create-failed");
      }
    },
    async attachCanvas(space) {
      const current = source;
      if (!current) return;
      let started;
      try { started = await deps.canvas.start(space); }
      catch { if (source === current) { end()?.close("owner"); deps.notify("多人标注暂不可用，已使用本机标注。"); } return; }
      if (source !== current) return;
      current.attachCanvas({ collabId: started.collabId, write: deps.canvas.write, events: deps.canvas.events, diagnose: deps.canvas.diagnose });
    },
    semanticBinding: () => source?.semanticBinding() ?? null,
    pause: reason => source?.pause(reason),
    resume: () => source?.resume(),
    setParticipantsAllowed: allowed => source ? source.setParticipantsAllowed(allowed) : Promise.resolve(false),
    close: reason => end()?.close(reason),
    active: () => source !== null,
  };
}

/**
 * The Canvas viewport is known only after the frameless window opens. The
 * semantic controller instead needs authority before its native opened event.
 */
export async function openAnnotationWithCollab(io: {
  lifecycle: Pick<SharerLifecycle, "prepare" | "attachCanvas" | "close">;
  open(expectedSpace?: MeetingAnnotationDrawingSpace): Promise<void>;
  readState(): Promise<{ active: boolean; selected?: boolean; drawingSpace?: MeetingAnnotationDrawingSpace }>;
  onCanvasOpened?(): void;
  signal?: AbortSignal;
}) {
  const before = await io.readState().catch(() => null);
  if (io.signal?.aborted || before?.active) return;
  if (before?.selected) {
    const space = before.drawingSpace;
    const collab = await io.lifecycle.prepare(space?.size ?? null);
    if (io.signal?.aborted) return;
    try { await io.open(space); }
    catch (error) { if (collab && !io.signal?.aborted) io.lifecycle.close("owner"); throw error; }
    return;
  }
  await io.open();
  if (io.signal?.aborted) return;
  const state = await io.readState().catch(() => null);
  if (io.signal?.aborted || !state?.active || state.selected) return;
  io.onCanvasOpened?.();
  const space = state.drawingSpace;
  const collab = await io.lifecycle.prepare(space?.size ?? null);
  if (collab && !io.signal?.aborted) await io.lifecycle.attachCanvas(space);
}

/** Close reason for a source whose annotation ended with `lastExitReason`. */
export const collabCloseReason = (lastExitReason: string | undefined): SharerCloseReason =>
  lastExitReason === "resized" ? "resized" : lastExitReason === "target-closed" ? "share-stopped" : "owner";
