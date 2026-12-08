import { createHash, randomUUID } from "node:crypto";

// Own the pending Chromium request, not an independently armed source ID.
// Confirming a thumbnail resolves this exact request; closing never captures.
export function createMeetingScreenPicker({ desktopCapturer, getMainWindow, getMeetingWindow, getDisplays = () => [],
  platform = process.platform,
  onWindowCaptureCleared = (/** @type {string} */ _captureId) => {},
  activateWindowsWindow = async (/** @type {import('@jugglework/types/desktop-ipc').MeetingWindowShareTarget} */ _target) => false,
  activateMacWindow = async (/** @type {{windowId: number, pid: number}} */ _target) => false,
  resolveWindowIdentity = async (/** @type {number} */ _windowId) => /** @type {{pid: number} | null} */ (null),
  resolveWindowsIdentity = async (/** @type {string} */ _hwnd) => /** @type {{pid: number, processStartedAt: string} | null} */ (null), timeoutMs = 120_000 }) {
  let pending = null;
  // The renderer can read, but cannot set, the source verified by the picker.
  /** @type {{kind: 'screen', displayId: number} | import('@jugglework/types/desktop-ipc').MeetingWindowShareTarget | null} */
  let shared = null;
  /** @type {{ captureId: string, source: import('./meeting-compact-window.mjs').SharingSource | null, window: boolean, detach: () => void } | null} */
  let confirmedCapture = null;
  function clearWindowCapture() {
    if (!confirmedCapture?.window || platform !== 'win32') return;
    const capture = confirmedCapture;
    capture.window = false;
    if (shared?.kind === 'window' && shared.captureId === capture.captureId) shared = null;
    onWindowCaptureCleared(capture.captureId);
  }
  function clearCapture() {
    clearWindowCapture();
    confirmedCapture?.detach();
    confirmedCapture = null;
  }
  let activationAttempted = false;
  function notify(channel, requestId) {
    const main = getMainWindow();
    if (main && !main.isDestroyed() && !main.webContents.isDestroyed()) main.webContents.send(channel, { requestId });
  }
  function finish(current, source = null) {
    if (pending !== current) return;
    pending = null;
    clearTimeout(current.timer);
    current.owner.removeListener("closed", current.cancel);
    current.owner.webContents.removeListener("render-process-gone", current.cancel);
    current.main.webContents.removeListener("did-start-navigation", current.cancel);
    current.main.webContents.removeListener("render-process-gone", current.cancel);
    current.main.removeListener("closed", current.cancel);
    notify("jugglework:meeting:screen-picker-closed", current.id);
    try { current.callback(source ? { video: source } : null); }
    catch { /* The requesting frame may already have been destroyed. */ }
  }
  function assertCaller(event) {
    const main = getMainWindow();
    if (!main || main.isDestroyed() || event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame)
      throw new Error("仅主窗口可操作共享选择器");
  }
  function currentRequest(event, requestId) {
    assertCaller(event);
    if (!pending || pending.id !== requestId || pending.owner.isDestroyed()
      || pending.frame !== pending.owner.webContents.mainFrame) throw new Error("共享选择已失效，请重新点击共享屏幕。");
    return pending;
  }
  return {
    /** Display id of the whole screen currently being shared, or null. */
    sharedDisplayId: () => shared?.kind === 'screen' ? shared.displayId : null,
    sharedTarget: () => shared && { ...shared },
    // Main-process only: distinguish missing identity from a non-window capture.
    windowCapture: () => platform === 'win32' && confirmedCapture?.window ? { captureId: confirmedCapture.captureId,
      target: shared?.kind === 'window' && shared.platform === 'win32' && shared.captureId === confirmedCapture.captureId ? { ...shared } : null } : null,
    readCaptureId(event) {
      assertCaller(event);
      return confirmedCapture?.captureId ?? null;
    },
    sourceForCapture(captureId) {
      return confirmedCapture && captureId === confirmedCapture.captureId ? confirmedCapture.source : null;
    },
    isCurrentSource: source => source === confirmedCapture?.source,
    releaseCapture(event, captureId) {
      assertCaller(event);
      if (!confirmedCapture || captureId !== confirmedCapture.captureId) return false;
      clearCapture();
      return true;
    },
    readSharedWindow(event) {
      assertCaller(event);
      return shared?.kind === 'window' ? { ...shared } : null;
    },
    clearShared() { shared = null; clearWindowCapture(); },
    windowShareReady(event, { captureId, ready }) {
      assertCaller(event);
      if (ready !== true || activationAttempted || shared?.kind !== 'window' || shared.captureId !== captureId) return;
      const target = { ...shared };
      /** @type {(() => Promise<boolean>) | null} */
      let run = null;
      if (platform === 'win32' && target.platform === 'win32') run = () => activateWindowsWindow(target);
      else if (platform === 'darwin' && target.platform !== 'win32') run = () => activateMacWindow(target);
      if (!run) return;
      // Consume before dispatch, including rejection: a capture gets one attempt only.
      activationAttempted = true;
      try { Promise.resolve(run()).catch(() => {}); }
      catch { /* Foreground failure must never affect an already published share. */ }
    },
    handle(request, callback) {
      const main = getMainWindow();
      const owner = [main, getMeetingWindow()].find(w => w && !w.isDestroyed() && request.frame === w.webContents.mainFrame);
      if (!owner || !main || !request.userGesture || pending) { callback(null); return; }
      shared = null;
      clearCapture();
      activationAttempted = false;
      const current = { id: randomUUID(), owner, main, frame: request.frame, callback, allowed: new Set(), selecting: false, timer: null, cancel: null };
      current.cancel = () => finish(current);
      pending = current;
      current.timer = setTimeout(current.cancel, timeoutMs);
      owner.once("closed", current.cancel);
      owner.webContents.once("render-process-gone", current.cancel);
      main.webContents.once("did-start-navigation", current.cancel);
      if (main !== owner) {
        main.webContents.once("render-process-gone", current.cancel);
        main.once("closed", current.cancel);
      }
      notify("jugglework:meeting:screen-picker", current.id);
    },
    /** @returns {Promise<import("@jugglework/types/desktop-ipc").MeetingScreenSource[]>} */
    async list(event, requestId) {
      const current = currentRequest(event, requestId);
      let sources;
      try {
        sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 480, height: 270 }, fetchWindowIcons: true });
      } catch {
        throw new Error("无法获取共享画面。请检查系统屏幕录制权限，开启后重新启动应用。");
      }
      if (pending !== current) throw new Error("共享选择已关闭。");
      current.allowed = new Set(sources.map(s => s.id));
      // The JuggleWork main window is offered only when it is in this enumeration.
      const mainSourceId = getMainWindow()?.getMediaSourceId?.();
      const rank = source => source.id === mainSourceId ? 2 : source.id.startsWith("screen:") ? 1 : 0;
      let screenIndex = 0;
      return [...sources].sort((a, b) => rank(b) - rank(a)).map(source => {
        const isMain = source.id === mainSourceId;
        const kind = source.id.startsWith("screen:") ? "screen" : "window";
        const appIcon = kind === "window" && source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL({ scaleFactor: Math.max(1, ...(source.appIcon.getScaleFactors?.() || [1])) }) : "";
        return { id: source.id, kind, ...(isMain ? { isMainWindow: true } : {}), name: isMain ? "JuggleWork" : kind === "screen" ? `桌面 ${++screenIndex}` : source.name,
          thumbnail: source.thumbnail?.isEmpty() === false ? source.thumbnail.toDataURL() : "",
          appIcon, appKey: appIcon ? createHash("sha256").update(appIcon).digest("hex").slice(0, 16) : "" };
      });
    },
    async choose(event, requestId, sourceId) {
      const current = currentRequest(event, requestId);
      if (sourceId === null) { finish(current); return true; }
      if (current.selecting) return false;
      if (!current.allowed.has(sourceId)) throw new Error("请选择列表中的屏幕或窗口。");
      current.selecting = true;
      try {
        // Recheck availability rather than reusing a thumbnail's stale source.
        const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } });
        if (pending !== current) return false;
        const source = sources.find(s => s.id === sourceId);
        if (!source) throw new Error("所选窗口已关闭，请刷新列表后重新选择。");
        if (current.owner.isDestroyed() || current.frame !== current.owner.webContents.mainFrame) { finish(current); return false; }
        const displayId = source.id.startsWith("screen:") && typeof source.display_id === 'string' && /^-?\d+$/.test(source.display_id)
          ? Number(source.display_id) : NaN;
        const match = /^window:([1-9]\d*):\d+$/.exec(source.id);
        const windowId = match?.[1];
        /** @type {import('./meeting-compact-window.mjs').SharingSource | null} */
        let location = null;
        /** @type {{kind: 'screen', displayId: number} | import('@jugglework/types/desktop-ipc').MeetingWindowShareTarget | null} */
        let target = null;
        if (Number.isSafeInteger(displayId) && getDisplays().some(d => d.id === displayId)) {
          target = { kind: /** @type {const} */ ('screen'), displayId };
          location = target;
        } else if (windowId && platform === 'win32' && windowId.length <= 20 && BigInt(windowId) <= 0xffffffffffffffffn) {
          location = { kind: 'window', windowId };
          try {
            const identity = await resolveWindowsIdentity(windowId);
            if (identity && Number.isInteger(identity.pid) && identity.pid > 0 && identity.pid <= 0x7fffffff &&
                typeof identity.processStartedAt === 'string' && /^[1-9]\d{0,19}$/.test(identity.processStartedAt) &&
                BigInt(identity.processStartedAt) <= 0xffffffffffffffffn)
              target = { kind: 'window', platform: 'win32', captureId: current.id, sourceId: source.id,
                windowId, pid: identity.pid, processStartedAt: identity.processStartedAt };
          } catch { /* Authentication failure must not prevent ordinary sharing. */ }
        } else if (windowId && platform === 'darwin' && Number(windowId) <= 0xffffffff) {
          location = { kind: 'window', windowId };
          const nativeId = Number(windowId);
          try {
            const identity = await resolveWindowIdentity(nativeId);
            if (identity && Number.isSafeInteger(identity.pid) && identity.pid > 0 && identity.pid <= 0x7fffffff)
              target = { kind: /** @type {const} */ ('window'), captureId: current.id, sourceId: source.id, windowId: nativeId, pid: identity.pid };
          } catch { /* Identity lookup must not prevent ordinary sharing. */ }
        }
        if (pending !== current) return false;
        if (current.owner.isDestroyed() || current.frame !== current.owner.webContents.mainFrame) { finish(current); return false; }
        shared = target;
        const cancel = () => { if (confirmedCapture?.captureId === current.id) clearCapture(); };
        const emitters = [[current.owner, 'closed'], [current.owner.webContents, 'render-process-gone'],
          [current.main.webContents, 'did-start-navigation'], [current.main, 'closed'], [current.main.webContents, 'render-process-gone']];
        for (const [emitter, event] of emitters) emitter.once(event, cancel);
        confirmedCapture = { captureId: current.id, source: location, window: source.id.startsWith('window:'),
          detach: () => { for (const [emitter, event] of emitters) emitter.removeListener(event, cancel); } };
        finish(current, source);
        return true;
      } finally { current.selecting = false; }
    },
  };
}
