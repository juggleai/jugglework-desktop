import { ensureMeetingMediaPermissions } from "./media-permission";
import { withMeetingDeviceDeadline } from "./device-operation";
import { meetingDiagnostic, meetingDiagnosticError, meetingDiagnosticStep } from "./diagnostics";
import { acceptDeviceState, type MeetingShareKind, type MemberDeviceState } from "./device-state";
import { readMeetingDesktopConfig, readMeetingShareCaptureId, readMeetingWindowShareTarget, releaseMeetingShareCapture, setMeetingWindowShareReady } from "@/app/lib/desktop";
import { createWindowShareCompositor } from "./window-share-compositor";
import { createWindowAnnotationReceiver } from "./window-annotation-events";
import { attachMeetingSemanticAnnotation } from "./meeting-semantic-annotation-events";
import { create } from "zustand";
import { meetingAPI, meetingScope } from "./api";
import { meetingClosed, type Meeting, type MeetingJoin } from "./types";
import { installDocShare, receiveShareDocs, reconcileDocShare, uninstallDocShare } from "./doc-share-controller";
import { MeetingMedia, type MediaTile } from "./zego-adapter";
import { joinMeetingChatroom } from "./im-adapter";
import { acquireMediaSession, releaseMediaSession } from "./media-session";
import type { ChatMessage } from "../jugglechat/types";
import { meetingAnnotationCollab, setMeetingAnnotationCollabHost } from "./collaboration/meeting-annotation-collab";
import { subscribeMeetingCollabNotices } from "./collaboration/notices";
import { createWhiteboardTransport, meetingWhiteboardHttp, WhiteboardTransportError } from "./whiteboard-collab/transport";
import { createWhiteboardSync, type WhiteboardSync, type WhiteboardSyncStatus } from "./whiteboard-collab/session";
import type { WhiteboardView } from "@jugglework/types/meeting-whiteboard";
let media: MeetingMedia | null = null;
let chatroom: Awaited<ReturnType<typeof joinMeetingChatroom>> | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let generation = 0;
let lease: MeetingJoin | null = null;
let activeScope = "";
let refreshing = false;
let lastRenewed = 0;
let chatJoining = false;
let deviceChanging = false;
let signalSeq = 0;
let lastSnapshot = 0;
let stopWake: (() => void) | undefined;
// Keep ownership through picker, capture, and any initial publication wait.
let screenShareRequest: Promise<void> | null = null;
let stopWindowAnnotation: (() => void) | undefined;
let whiteboardSyncSession: WhiteboardSync | null = null;
let whiteboardDiscovery: ReturnType<typeof createWhiteboardTransport> | null = null;
let whiteboardPresentationCommand: ReturnType<typeof createWhiteboardTransport> | null = null;
let presentationSupported = false;
let presentationBoard: WhiteboardView | null = null;
let whiteboardNoticesOff: (() => void) | null = null;
const windowAnnotationChannel = "jugglework:meeting:window-annotation";
function clearWindowAnnotation() {
  stopWindowAnnotation?.();
  stopWindowAnnotation = undefined;
}
// What the collaborative annotation source needs from the live meeting.
setMeetingAnnotationCollabHost({
  context: () => lease && useMeetingStore.getState().phase === "joined"
    ? { meetingId: lease.meeting.id, sessionId: lease.sessionId, chatroomId: lease.chatroomId } : null,
  shareKind: () => media?.getAnnotationShareKind() ?? null,
  notify: message => useMeetingStore.setState({ error: message }),
});
function announceState() {
  if (!lease || !chatroom) return;
  const state = useMeetingStore.getState();
  const sharing = state.tiles.some((t) => t.id === "share");
  const signal = { meetingId: lease.meeting.id, sessionId: lease.sessionId,
    seq: ++signalSeq, mic: state.mic, camera: state.camera,
    ...(sharing ? { shareKind: state.shareKind } : {}) };
  meetingDiagnostic("signal.send", signal);
  void chatroom.signal(signal).then(() => meetingDiagnostic("signal.sent", { seq: signal.seq }))
    .catch(error => meetingDiagnostic("signal.failed", { seq: signal.seq, ...meetingDiagnosticError(error) }));
}

function dispose() {
  uninstallDocShare();
  generation++;
  screenShareRequest = null;
  whiteboardSyncSession?.close();
  whiteboardSyncSession = null;
  whiteboardDiscovery?.dispose();
  whiteboardDiscovery = null;
  whiteboardPresentationCommand?.dispose();
  whiteboardPresentationCommand = null;
  presentationSupported = false;
  presentationBoard = null;
  whiteboardNoticesOff?.();
  whiteboardNoticesOff = null;
  meetingAnnotationCollab.close("share-stopped");
  clearWindowAnnotation();
  stopWake?.();
  stopWake = undefined;
  deviceChanging = false;
  clearInterval(timer);
  timer = undefined;
  media?.dispose();
  media = null;
  if (chatroom) void chatroom.leave().catch(() => {});
  chatroom = null;
  lease = null;
  activeScope = "";
  refreshing = false;
  chatJoining = false;
  releaseMediaSession("meeting");
}
/** The whiteboard hosted independently of the meeting window. Saves on unmount. */
export type MeetingWhiteboardSession = {
  meetingId: string;
  whiteboardId: string;
  title: string;
  scene: string | null;
  /** `collab` is the server-synced board; `local` is the phase-one mirror share. */
  mode?: "local" | "collab";
  /** Collab mode only: the server board id (the same value as whiteboardId). */
  boardId?: string;
};
function addMessage(message: ChatMessage) {
  useMeetingStore.setState((s) => ({
    messages:
      (message.messageId || message.tid) &&
      s.messages.some(
        (m) => (m.messageId || m.tid) === (message.messageId || message.tid),
      )
        ? s.messages
        : [...s.messages, message].slice(-300),
  }));
}
type MeetingState = {
  meeting: Meeting | null;
  phase: "idle" | "joining" | "joined";
  visible: boolean;
  mic: boolean;
  camera: boolean;
  tiles: MediaTile[];
  /** What the local share tile shows; meaningful only while it exists. */
  shareKind: MeetingShareKind;
  /** Set while the local whiteboard is open in the stage (before and during its share). */
  whiteboard: MeetingWhiteboardSession | null;
  /** Collaborative whiteboard availability for this meeting session. */
  whiteboardCollab: "unknown" | "available" | "disabled";
  whiteboardSync: WhiteboardSync | null;
  whiteboardSyncStatus: WhiteboardSyncStatus | null;
  whiteboardAvailableToResume: boolean;
  /** Local share intent, independent of whether this client has collapsed the canvas. */
  whiteboardSharingLocally: boolean;
  whiteboardPresenter: string | null;
  startWhiteboardPresentation: () => Promise<void>;
  stopWhiteboardPresentation: () => Promise<void>;
  messages: ChatMessage[];
  chatReady: boolean;
  error: string | null;
  memberDevices: Record<string, MemberDeviceState>;
  /** 当前屏幕共享的是否为 JuggleWork 主窗口。 */
  sharingMainWindow: boolean;
  join: (meeting: Meeting, mic: boolean, camera: boolean) => Promise<void>;
  leave: (end?: boolean) => Promise<void>;
  toggleDevice: (device: "mic" | "camera") => Promise<void>;
  toggleShare: (devices?: MediaDevices) => Promise<void>;
  /** Called by the whiteboard page with its rendered canvas stream. */
  publishWhiteboard: (whiteboardId: string, stream: MediaStream) => Promise<void>;
  closeWhiteboard: (error?: string) => void;
  /** Collab mode: open the meeting's single server-synced board. */
  openCollaborativeWhiteboard: (discovered?: WhiteboardView) => Promise<void>;
  resumeWhiteboard: () => void;
  send: (text: string) => Promise<void>;
  action: (action: string, extra?: Record<string, unknown>) => Promise<void>;
  retryChat: () => Promise<void>;
};
export const useMeetingStore = create<MeetingState>((set, get) => ({
  meeting: null,
  phase: "idle",
  visible: false,
  mic: false,
  camera: false,
  tiles: [],
  shareKind: "screen",
  whiteboard: null,
  whiteboardCollab: "unknown",
  whiteboardSync: null,
  whiteboardSyncStatus: null,
  whiteboardAvailableToResume: false,
  whiteboardSharingLocally: false,
  whiteboardPresenter: null,
  startWhiteboardPresentation: async () => {
    if (!presentationSupported) return get().openCollaborativeWhiteboard();
    await changeWhiteboardPresentation("start");
  },
  stopWhiteboardPresentation: () => changeWhiteboardPresentation("stop"),
  messages: [],
  chatReady: false,
  error: null,
  memberDevices: {},
  sharingMainWindow: false,
  async join(meeting, mic, camera) {
    if (get().phase !== "idle") {
      if (get().meeting?.id === meeting.id) {
        set({ visible: true });
        return;
      }
      throw new Error("请先离开当前会议。");
    }
    acquireMediaSession("meeting");
    const run = ++generation;
    meetingDiagnostic("meeting.join", { meetingId: meeting.id, run, mic, camera });
    activeScope = meetingScope();
    set({
      meeting,
      phase: "joining",
      visible: true,
      mic,
      camera,
      error: null,
      messages: [],
      tiles: [],
      shareKind: "screen",
      whiteboard: null,
      whiteboardAvailableToResume: false,
      whiteboardSharingLocally: false,
      whiteboardPresenter: null,
    });
    try {
      const localConfig = window.__JUGGLEWORK_ELECTRON__?.invokeDesktop
        ? await readMeetingDesktopConfig()
        : null;
      if (localConfig && !localConfig.enabled)
        throw new Error("Desktop 会议配置已禁用会议，请修改 meeting.json。");
      if (run !== generation) return;
      const admitted = await meetingDiagnosticStep("api.join", { meetingId: meeting.id }, () => meetingAPI.join(meeting.id));
      if (run !== generation) return;
      lease = admitted;
      if (localConfig?.appId && localConfig.appId !== admitted.appId)
        throw new Error(
          "Desktop 与 Server 的 ZEGO AppID 不一致，请检查两端配置。",
        );
      media = new MeetingMedia(
        (tile, id) => {
          if (run !== generation) return;
          if (id === "share" && !tile) { meetingAnnotationCollab.close("share-stopped"); clearWindowAnnotation(); }
          set((s) => ({
            tiles: [
              ...s.tiles.filter((t) => t.id !== id),
              ...(tile ? [tile] : []),
            ],
            ...(id === "share" && !tile ? { sharingMainWindow: false } : {}),
            // Only the legacy mirrored whiteboard belongs to the screen share.
            ...(id === "share" && !tile && s.whiteboard?.mode !== "collab" ? { whiteboard: null } : {}),
          }));
        },
        (error, cameraStopped) => {
          if (run !== generation) return;
          if (cameraStopped) { set({ error, camera: false }); announceState(); }
          else set({ error });
        },
        () => {
          if (run !== generation) return;
          const current = lease;
          forceMeetingCleanup("音视频连接已断开，请重新入会。");
          if (current)
            void meetingAPI
              .action(current.meeting.id, "leave", {
                sessionId: current.sessionId,
              })
              .catch(() => {});
        },
      );
      await media.join(lease, mic, camera);
      if (run !== generation) return;
      let current = lease.meeting;
      if (current.hostId === lease.userId && current.status !== "live")
        current = (
          await meetingAPI.action(current.id, "start", {
            sessionId: lease.sessionId,
          })
        ).meeting;
      if (run !== generation) return;
      set({ meeting: current, phase: "joined", memberDevices: {} });
      installDocShare({
        meeting: () => useMeetingStore.getState().meeting,
        self: () => lease && { userId: lease.userId, sessionId: lease.sessionId },
        publish: content => chatroom ? chatroom.shareDocs(content) : Promise.reject(new Error("聊天室尚未连接。")),
        claim: () => claimShare("doc"),
        release: () => releaseShare("doc"),
      });
      void resolveWhiteboardCollab(run);
      // Lifecycle convergence must not wait on IM/chatroom admission.
      lastRenewed = lastSnapshot = Date.now();
      timer = setInterval(() => {
        void refresh(run);
        announceState();
      }, 3_000);
      const wake = () => void refresh(run);
      window.addEventListener("online", wake);
      window.addEventListener("focus", wake);
      stopWake = () => { window.removeEventListener("online", wake); window.removeEventListener("focus", wake); };
      try {
        await get().retryChat();
      } catch {
        /* media remains usable; chat exposes retry */
      }
      if (run !== generation) return;
      announceState();
    } catch (error) {
      if (run !== generation) throw error;
      const captured = lease;
      dispose();
      if (captured)
        void meetingAPI
          .action(captured.meeting.id, "leave", {
            sessionId: captured.sessionId,
          })
          .catch(() => {});
      set({
        phase: "idle",
        meeting: null,
        tiles: [],
        whiteboard: null,
        whiteboardCollab: "unknown",
        whiteboardSync: null,
        whiteboardSyncStatus: null,
        whiteboardSharingLocally: false,
        whiteboardPresenter: null,
        visible: false,
        chatReady: false,
      });
      throw error;
    }
  },
  async leave(end = false) {
    const run = generation;
    const current = lease;
    if (!current) {
      forceMeetingCleanup();
      return;
    }
    // Keep the confirmation window open on rejection; never close with live media.
    const result = await meetingDiagnosticStep("api.leave", { meetingId: current.meeting.id, sessionId: current.sessionId, end }, () => meetingAPI.action(current.meeting.id, end ? "end" : "leave", {
      sessionId: current.sessionId,
    }));
    meetingDiagnostic("meeting.leave.result", { status: result.meeting?.status, leaseReplaced: current !== lease });
    // Renewal replaces the lease object without replacing this meeting session.
    if (run !== generation) return;
    announceState(); // Hint only: peers always verify lifecycle against the server.
    dispose();
    set({
      error: result.cleanupPending ? "会议已结束，本机音视频已停止；服务端正在重试清理远端房间。" : null,
      meeting: null,
      phase: "idle",
      visible: false,
      tiles: [],
      whiteboard: null,
      whiteboardCollab: "unknown",
      whiteboardSync: null,
      whiteboardSyncStatus: null,
      whiteboardSharingLocally: false,
      whiteboardPresenter: null,
      messages: [],
      chatReady: false,
    });
  },
  async toggleDevice(device) {
    if (deviceChanging || get().phase !== "joined" || !media) return;
    deviceChanging = true;
    const run = generation;
    const mic = device === "mic" ? !get().mic : get().mic;
    const camera = device === "camera" ? !get().camera : get().camera;
    try {
      const target = media!;
      // Time spent in the native consent dialog is controlled by the user.
      await ensureMeetingMediaPermissions(device === "mic" && mic, device === "camera" && camera);
      if (run !== generation) return;
      await meetingDiagnosticStep("device.toggle", { device, mic, camera }, () => withMeetingDeviceDeadline(
        () => target.setDevices(mic, device === "mic" ? get().camera : camera),
        () => {
          if (run !== generation) return;
          const current = lease;
          forceMeetingCleanup("设备切换超时，已停止本机音视频，请重新加入会议。");
          if (current) void meetingAPI.action(current.meeting.id, "leave", { sessionId: current.sessionId }).catch(() => {});
        },
      ));
      if (run !== generation) return;
      // A canvas failure can independently close the camera during a mic request.
      set(device === "mic" ? { mic } : { camera });
      announceState();
    } catch (error) {
      if (run !== generation) return;
      // Audio-only failures leave the existing camera capture untouched.
      // Failed device operations do not change the other device or advertise success.
      announceState();
      throw error;
    } finally {
      if (run === generation) deviceChanging = false;
    }
  },
  async toggleShare(devices) {
    const whiteboard = get().whiteboard;
    if (get().tiles.some((t) => t.id === "share") || (whiteboard && whiteboard.mode !== "collab")) {
      meetingAnnotationCollab.close("share-stopped");
      clearWindowAnnotation();
      media?.stopShare();
      if (whiteboard && whiteboard.mode !== "collab") set({ whiteboard: null });
      announceState();
      await releaseShare("screen");
      return;
    } else if (media && !screenShareRequest) {
      set({ shareKind: "screen" });
      const owner = media;
      let captureId: string | undefined;
      let preparationFailed = false;
      const desktop = window.__JUGGLEWORK_ELECTRON__?.invokeDesktop;
      const request = owner.startShare(devices, desktop ? async capture => {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          const target = await Promise.race([readMeetingWindowShareTarget(), new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error("窗口标注来源查询超时")), 500);
          })]);
          if (!target) return;
          captureId = target.captureId;
          const compositor = await createWindowShareCompositor(capture);
          return { captureId, compositor };
        } catch (error) {
          preparationFailed = true;
          throw error;
        } finally { clearTimeout(deadline); }
      } : undefined, desktop ? { read: readMeetingShareCaptureId, release: releaseMeetingShareCapture } : undefined);
      screenShareRequest = request;
      try {
        await request;
        if (media !== owner || screenShareRequest !== request) return;
        const published = get().tiles.find(tile => tile.id === "share");
        // A cancelled picker or a failed publication must not claim the slot.
        if (!published) return;
        try { await claimShare("screen"); }
        catch (error) {
          if (media === owner && get().tiles.includes(published)) owner.stopShare();
          throw error;
        }
        if (media !== owner || screenShareRequest !== request || !get().tiles.includes(published)) return;
        const publishedId = published.captureId;
        if (preparationFailed && publishedId && (!captureId || captureId === publishedId)) {
          void setMeetingWindowShareReady({ captureId: publishedId, ready: false, reason: "compositor-failed" }).catch(() => {});
        }
        if (!captureId || (publishedId && captureId !== publishedId)) { announceState(); return; }
        const id = captureId;
        const output = owner.getWindowShareCompositor(id);
        if (!output) { announceState(); return; }
        clearWindowAnnotation();
        const ownsOutput = () => media === owner && owner.getWindowShareCompositor(id) === output;
        const receive = createWindowAnnotationReceiver(id, output, reason => {
          if (!ownsOutput()) return;
          if (reason === "target-closed") { clearWindowAnnotation(); owner.stopShare(); announceState(); }
          if (reason === "resized") set({ error: "窗口大小已改变，已退出标注，窗口共享仍在继续。" });
        }, (resizeAnnotationId, pixelSize) => {
          if (stopWindowAnnotation !== remove || !ownsOutput()) return;
          void setMeetingWindowShareReady({ captureId: id, ready: true, pixelSize, resizeAnnotationId }).catch(() => {});
        });
        const detachSemantic = attachMeetingSemanticAnnotation(id, meetingAnnotationCollab.semanticOptions());
        const listener = (event: Event) => {
          if (!ownsOutput()) return;
          const detail = (event as CustomEvent).detail;
          receive(detail);
          // Minimizing the shared window pauses collaborative input; restoring resumes it.
          if (detail?.captureId === id && detail.kind === "paused") meetingAnnotationCollab.pause("minimized");
          if (detail?.captureId === id && detail.kind === "resumed") meetingAnnotationCollab.resume();
        };
        window.addEventListener(windowAnnotationChannel, listener);
        const remove = () => {
          window.removeEventListener(windowAnnotationChannel, listener);
          receive.cancelPendingResize();
          detachSemantic();
          void setMeetingWindowShareReady({ captureId: id, ready: false }).catch(() => {});
        };
        stopWindowAnnotation = remove;
        try {
          const pixelSize = output.getPixelSize();
          await setMeetingWindowShareReady({ captureId: id, ready: true, ...(pixelSize ? { pixelSize } : {}) });
        }
        catch { if (stopWindowAnnotation === remove) clearWindowAnnotation(); }
      } finally { if (screenShareRequest === request) screenShareRequest = null; }
    }
    announceState();
  },
  async publishWhiteboard(whiteboardId, stream) {
    const run = generation;
    const target = media;
    const session = get().whiteboard;
    if (!target || session?.whiteboardId !== whiteboardId) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    set({ shareKind: "whiteboard" });
    try {
      await target.startCustomShare(stream);
      if (run !== generation || get().whiteboard !== session) return;
      if (get().tiles.some((t) => t.id === "share")) await claimShare("screen");
    } catch (error) {
      if (run === generation && get().whiteboard === session) {
        target.stopShare();
        set({ whiteboard: null, error: error instanceof Error ? error.message : "白板共享失败，请重试。" });
      }
      return;
    }
    if (run !== generation || get().whiteboard !== session) return;
    if (!get().tiles.some((t) => t.id === "share")) {
      // Not published (meeting closing or another share won the race).
      stream.getTracks().forEach((track) => track.stop());
      set({ whiteboard: null });
      return;
    }
    announceState();
  },
  closeWhiteboard(error) {
    const session = get().whiteboard;
    if (!session) return;
    if (session.mode === "collab") {
      // The canvas is gone, but the meeting still owns the sync and its outbox.
      set({ whiteboard: null, whiteboardAvailableToResume: true, ...(error ? { error } : {}) });
      whiteboardSyncSession?.setDraftIds(new Set());
      return;
    }
    // The board can close while SDK registration/publication is still pending,
    // before a share tile exists. Invalidate that attempt as well.
    media?.stopShare();
    set({ whiteboard: null, ...(error ? { error } : {}) });
    void releaseShare("screen");
    announceState();
  },
  resumeWhiteboard() { void get().openCollaborativeWhiteboard(); },
  async openCollaborativeWhiteboard(discovered) {
    const meeting = get().meeting;
    const current = lease;
    if (!meeting || !current || get().phase !== "joined") return;
    if (get().whiteboard || get().whiteboardCollab !== "available" || activeScope !== meetingScope()) return;
    if (presentationSupported && presentationBoard?.presentation?.state !== "presenting") return;
    const run = generation;
    const showBoard = (boardId: string, startedHere = false) => set({ whiteboard: {
      meetingId: meeting.id, whiteboardId: boardId, boardId, title: meeting.title, scene: null, mode: "collab",
    }, whiteboardAvailableToResume: false,
      ...(startedHere ? { whiteboardSharingLocally: true } : {}), error: null });
    if (whiteboardSyncSession) {
      const { board, status } = whiteboardSyncSession.state();
      if (board && status !== "syncing" && status !== "closed" && status !== "stopped") showBoard(board.id);
      return;
    }
    const transport = createWhiteboardTransport({ http: meetingWhiteboardHttp, sessionId: current.sessionId });
    let requestedCreation = false;
    const create = transport.create;
    transport.create = (...args) => { requestedCreation = true; return create(...args); };
    const sync = createWhiteboardSync({ meetingId: meeting.id, sessionId: current.sessionId, transport, board: discovered });
    whiteboardSyncSession = sync;
    set({ whiteboardSync: sync, whiteboardSyncStatus: "syncing", error: null });
    sync.onState((state) => {
      if (generation !== run || whiteboardSyncSession !== sync) return;
      set({ whiteboardSyncStatus: state.status });
      if (state.status !== "closed" && state.status !== "stopped") return;
      // The server ended the board (closed by the host or the meeting ended).
      sync.close();
      if (whiteboardSyncSession === sync) whiteboardSyncSession = null;
      set((store) => ({
        whiteboardSync: null, whiteboardSyncStatus: null, whiteboardAvailableToResume: false, whiteboardSharingLocally: false,
        whiteboardPresenter: null,
        ...(store.whiteboard?.mode === "collab" ? { whiteboard: null,
          ...(state.status === "closed" ? { error: "白板已关闭，可先导出再离开。" } : {}) } : {}),
      }));
    });
    try {
      const state = await sync.open({ createIfMissing: !discovered });
      if (run !== generation || whiteboardSyncSession !== sync) { sync.close(); return; }
      if (!state.board) {
        sync.close();
        if (whiteboardSyncSession === sync) whiteboardSyncSession = null;
        set({ whiteboardSync: null, whiteboardSyncStatus: null, error: "白板不可用。" });
        return;
      }
      if (!presentationSupported || (presentationBoard?.id === state.board.id && presentationBoard.presentation?.state === "presenting")) {
        showBoard(state.board.id, requestedCreation && state.board.createdByUserId === current.userId);
      }
    } catch (error) {
      sync.close();
      if (whiteboardSyncSession === sync) whiteboardSyncSession = null;
      if (generation === run) set({ whiteboardSync: null, whiteboardSyncStatus: null, error: error instanceof Error ? error.message : "无法打开白板。" });
    }
  },
  async send(text) {
    if (!chatroom) throw new Error("聊天室尚未连接。");
    const content = text.trim();
    if (!content || content.length > 2000)
      throw new Error("请输入 1–2000 个字符。");
    addMessage(await chatroom.send(content));
  },
  async action(action, extra) {
    const id = get().meeting?.id;
    const run = generation;
    if (id) {
      const next = (await meetingAPI.action(id, action, extra)).meeting;
      if (run !== generation) return;
      if (meetingClosed(next)) { forceMeetingCleanup("会议已结束。"); return; }
      if (next.version >= (get().meeting?.version ?? 0)) set({ meeting: next });
      announceState();
    }
  },
  async retryChat() {
    if (!lease || chatroom || chatJoining) return;
    const run = generation;
    chatJoining = true;
    try {
      const joined = await joinMeetingChatroom(lease.chatroomId, (message) => {
        if (run === generation) addMessage(message);
      }, (message) => {
        if (run !== generation || !lease) return;
        const content = message.content;
        if (content?.meetingId !== lease.meeting.id) return;
        void refresh(run); // IM is a wake-up hint, never authority to end a meeting.
        const sender = message.sender?.id;
        const participant = sender && get().meeting?.participants[sender];
        if (!sender || !participant) return;
        const next = acceptDeviceState(content, participant.sessionId, get().memberDevices[sender]);
        meetingDiagnostic("signal.receive", { sender, sessionId: typeof content.sessionId === "string" ? content.sessionId : undefined,
          seq: typeof content.seq === "number" ? content.seq : undefined, accepted: !!next,
          mic: typeof content.mic === "boolean" ? content.mic : undefined, camera: typeof content.camera === "boolean" ? content.camera : undefined });
        if (next) set(state => ({ memberDevices: { ...state.memberDevices, [sender]: next } }));
      }, (message) => {
        if (run === generation) receiveShareDocs(message);
      });
      if (run !== generation) {
        await joined.leave();
        return;
      }
      meetingDiagnostic("chat.joined");
      chatroom = joined;
      whiteboardNoticesOff?.();
      whiteboardNoticesOff = subscribeMeetingCollabNotices(lease.chatroomId, lease.meeting.id, notice => {
        if (notice.kind !== "whiteboard") return;
        whiteboardSyncSession?.receiveNotice(notice);
        if (presentationSupported || !whiteboardSyncSession) void discoverWhiteboard(run);
      });
      set({ chatReady: true });
      announceState();
    } catch (error) {
      meetingDiagnostic("chat.failed", meetingDiagnosticError(error));
      if (run === generation)
        set({
          chatReady: false,
          error: "会议聊天未连接，可重试；音视频不受影响。",
        });
      throw error;
    } finally {
      if (run === generation) chatJoining = false;
    }
  },
}));
async function claimShare(kind: "screen" | "doc") {
  const current = lease;
  if (!current) return;
  const run = generation;
  const { meeting } = await meetingAPI.action(current.meeting.id, "claim-share", { sessionId: current.sessionId, shareKind: kind });
  if (run === generation) adoptSnapshot(meeting);
}
async function releaseShare(kind: "screen" | "doc") {
  const current = lease;
  const share = useMeetingStore.getState().meeting?.share;
  if (!current || share?.userId !== current.userId || share.sessionId !== current.sessionId || share.kind !== kind) return;
  const run = generation;
  try {
    const { meeting } = await meetingAPI.action(current.meeting.id, "release-share", { shareId: share.id });
    if (run === generation) adoptSnapshot(meeting);
  } catch { /* The server also clears the slot when this participant leaves or goes silent. */ }
}
/** Keep the newest snapshot and align local sharing with its share slot right away. */
function adoptSnapshot(next: Meeting) {
  const existing = useMeetingStore.getState().meeting;
  if (existing && next.version < existing.version) return;
  useMeetingStore.setState({ meeting: next });
  reconcileShare(next);
  reconcileDocShare(next);
}
/** Reconcile the local screen stream with the server-owned share slot. */
function reconcileShare(snapshot: Meeting) {
  if (!lease) return;
  const localShare = useMeetingStore.getState().tiles.some((t) => t.id === "share");
  const mine = snapshot.share?.userId === lease.userId && snapshot.share.sessionId === lease.sessionId;
  if (localShare && snapshot.share && (!mine || snapshot.share.kind !== "screen")) {
    media?.stopShare();
    useMeetingStore.setState({ sharingMainWindow: false });
  } else if (!localShare && mine && snapshot.share?.kind === "screen") {
    void releaseShare("screen");
  }
}
async function resolveWhiteboardCollab(run: number) {
  const current = lease;
  if (!current) return;
  const transport = createWhiteboardTransport({ http: meetingWhiteboardHttp, sessionId: current.sessionId });
  try {
    const capabilities = await transport.capabilities(current.meeting.id);
    if (run !== generation) return;
    presentationSupported = capabilities.presentation === true;
    useMeetingStore.setState({ whiteboardCollab: capabilities.enabled ? "available" : "disabled" });
    if (capabilities.enabled) void discoverWhiteboard(run);
  } catch {
    if (run === generation) useMeetingStore.setState({ whiteboardCollab: "disabled" });
  } finally {
    transport.dispose();
  }
}

async function discoverWhiteboard(run: number) {
  const current = lease;
  const store = useMeetingStore.getState();
  if (run !== generation || !current || activeScope !== meetingScope() || store.phase !== "joined" ||
      store.whiteboardCollab !== "available" || (!presentationSupported && whiteboardSyncSession) || whiteboardDiscovery || whiteboardPresentationCommand) return;
  const transport = createWhiteboardTransport({ http: meetingWhiteboardHttp, sessionId: current.sessionId });
  whiteboardDiscovery = transport;
  try {
    const boards = await transport.list(current.meeting.id);
    if (run !== generation || activeScope !== meetingScope() || whiteboardDiscovery !== transport) return;
    const board = boards.find(entry => entry.status !== "closed");
    if (presentationSupported) applyWhiteboardPresentation(board ?? null);
    else if (board && !whiteboardSyncSession) await useMeetingStore.getState().openCollaborativeWhiteboard(board);
  } catch {
    // Discovery is retried on the next notice or meeting tick.
  } finally {
    transport.dispose();
    if (whiteboardDiscovery === transport) whiteboardDiscovery = null;
  }
}

function applyWhiteboardPresentation(board: WhiteboardView | null, explicitlyOpened = false) {
  if (board && !board.presentation) return;
  const previous = presentationBoard;
  const prior = previous?.presentation;
  const next = board?.presentation;
  const store = useMeetingStore.getState();
  if (previous && previous.id !== board?.id && whiteboardSyncSession) {
    const old = whiteboardSyncSession;
    whiteboardSyncSession = null;
    old.close();
    useMeetingStore.setState({ whiteboard: null, whiteboardSync: null, whiteboardSyncStatus: null });
  }
  presentationBoard = board;
  if (next?.state !== "presenting") {
    useMeetingStore.setState({ whiteboard: null, whiteboardAvailableToResume: false, whiteboardPresenter: null });
    whiteboardSyncSession?.setDraftIds(new Set());
    return;
  }
  useMeetingStore.setState({ whiteboardPresenter: next.startedByUserId });
  const newRound = previous?.id !== board?.id || prior?.state !== "presenting" || prior.epoch !== next.epoch;
  if (explicitlyOpened || newRound || (!store.whiteboardAvailableToResume && !store.whiteboard)) {
    void store.openCollaborativeWhiteboard(board!);
  }
}

async function changeWhiteboardPresentation(action: "start" | "stop") {
  const current = lease;
  const store = useMeetingStore.getState();
  if (!current || !store.meeting || store.phase !== "joined" || !presentationSupported ||
      activeScope !== meetingScope() || whiteboardPresentationCommand) return;
  const observed = presentationBoard;
  if (action === "stop" && (observed?.presentation?.state !== "presenting" ||
      (observed.presentation.startedByUserId !== current.userId && store.meeting.hostId !== current.userId))) return;
  const run = generation;
  const meetingId = store.meeting.id;
  const transport = createWhiteboardTransport({ http: meetingWhiteboardHttp, sessionId: current.sessionId });
  whiteboardPresentationCommand = transport;
  whiteboardDiscovery?.dispose();
  whiteboardDiscovery = null;
  const isCurrent = () => run === generation && activeScope === meetingScope() && whiteboardPresentationCommand === transport;
  try {
    let board = observed;
    // Opening a round already observed as presenting must never revive it if a
    // concurrent stop committed before this client received the notification.
    if (action === "start" && board?.presentation?.state === "presenting") {
      if (isCurrent()) await store.openCollaborativeWhiteboard(board);
      return;
    }
    if (action === "start") {
      board = (await transport.list(meetingId))[0] ?? null;
      if (!isCurrent()) return;
      if (!board) board = await transport.create(meetingId, { requestId: crypto.randomUUID() });
    }
    if (!isCurrent()) return;
    if (!board?.presentation) throw new Error("暂时无法获取白板共享状态，请重试。");
    if (action === "stop" || board.presentation.state === "idle") {
      board = await transport.present(meetingId, board.id, action, board.presentation.epoch);
    }
    if (isCurrent()) applyWhiteboardPresentation(board, action === "start");
  } catch (error) {
    if (!isCurrent()) return;
    if (error instanceof WhiteboardTransportError && error.code === "whiteboard_presentation_conflict") {
      throw new Error("白板共享状态已变化，正在刷新，请重试。");
    }
    if (error instanceof WhiteboardTransportError && error.status === 403) throw new Error("你没有权限执行此白板共享操作。");
    throw new Error(action === "stop" ? "未能确认已停止共享白板，正在刷新状态。" : "未能确认已共享白板，正在刷新状态。");
  } finally {
    transport.dispose();
    if (whiteboardPresentationCommand === transport) {
      whiteboardPresentationCommand = null;
      void discoverWhiteboard(run);
    }
  }
}

async function refresh(run: number) {
  if (!lease || refreshing || run !== generation) return;
  if (activeScope !== meetingScope()) {
    forceMeetingCleanup("组织或账号已切换，会议已断开。");
    return;
  }
  void discoverWhiteboard(run);
  refreshing = true;
  try {
    const snapshot = (await meetingDiagnosticStep("api.snapshot", { meetingId: lease.meeting.id }, () => meetingAPI.get(lease!.meeting.id))).meeting;
    meetingDiagnostic("meeting.snapshot", { meetingId: snapshot.id, version: snapshot.version, status: snapshot.status, participants: Object.entries(snapshot.participants).map(([id, p]) => ({ id, sessionId: p.sessionId })) });
    if (run !== generation) return;
    if (meetingClosed(snapshot)) {
      forceMeetingCleanup("主持人已结束会议。");
      return;
    }
    const participant = snapshot.participants[lease.userId];
    if (!participant || participant.sessionId !== lease.sessionId) {
      forceMeetingCleanup("参会资格已失效或已在其他设备入会。");
      return;
    }
    lastSnapshot = Date.now();
    adoptSnapshot(snapshot);
    // Read lifecycle frequently; renew admission only at the lease cadence.
    if (Date.now() - lastRenewed >= 20_000) {
      const next = await meetingDiagnosticStep("api.renew", { meetingId: snapshot.id }, () => meetingAPI.join(snapshot.id, lease!.sessionId));
      if (run !== generation) return;
      if (meetingClosed(next.meeting)) { forceMeetingCleanup("主持人已结束会议。"); return; }
      lease = next;
      media?.renew(next.token);
      lastRenewed = Date.now();
    }
    if (!chatroom && !chatJoining) void useMeetingStore.getState().retryChat().catch(() => {});
  } catch (error) {
    if (run !== generation) return;
    useMeetingStore.setState({
      error: error instanceof Error ? error.message : "会议连接恢复中。",
    });
    if (Date.now() - lastSnapshot > 30_000 || Date.now() - lastRenewed > 80_000)
      forceMeetingCleanup("无法续期会议资格，已停止媒体。请重新加入。");
  } finally {
    if (run === generation) refreshing = false;
  }
}
export function forceMeetingCleanup(error: string | null = null) {
  meetingDiagnostic("meeting.cleanup", { reason: error });
  dispose();
  useMeetingStore.setState({
    phase: "idle",
    meeting: null,
    visible: false,
    tiles: [],
    whiteboard: null,
    whiteboardSync: null,
    whiteboardSyncStatus: null,
    whiteboardAvailableToResume: false,
    whiteboardSharingLocally: false,
    whiteboardPresenter: null,
    messages: [],
    chatReady: false,
    error,
  });
}
