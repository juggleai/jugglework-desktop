import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

const PREPARATION_MS = 3000;
const DISPLAY_EVENTS = ['display-added', 'display-removed', 'display-metrics-changed'];

/** @typedef {import('@jugglework/types/desktop-ipc').MeetingAnnotationPreparationReason} PreparationReason */
/** @typedef {import('@jugglework/types/desktop-ipc').MeetingSemanticScene['size']} PixelSize */
/** @typedef {{captureId: string, pixelSize?: PixelSize, actualSize?: PixelSize, reason: PreparationReason | null, resizeAnnotationId?: string}} Readiness */

const initialState = () => ({ mode: 'pointer', tool: { tool: 'pointer', color: '#ef4444', size: 4 }, history: { canUndo: false, canClear: false },
  windowShare: true, capabilities: { backend: 'windows-semantic', selected: true, tools: ['pointer', 'laser', 'pen', 'highlighter', 'ellipse', 'rectangle', 'arrow', 'eraser'], history: ['undo', 'clear'] } });
const exactKey = (value, current) => value?.captureId === current.target.captureId && value.annotationId === current.annotationId &&
  value.nativeSessionId === current.native.sessionId && value.generation === current.generation;
const validSize = value => Number.isInteger(value?.width) && value.width > 0 && value.width <= 16384 && Number.isInteger(value?.height) && value.height > 0 && value.height <= 16384;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const normalized = value => Number.isFinite(value) && value >= 0 && value <= 1;
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validStyle = value => /^#[0-9a-f]{6}$/i.test(value?.color) && Number.isFinite(value.size) && value.size > 0 && value.size <= 32;
const validElement = item => item?.type === 'stroke'
  ? exact(item, ['type', 'id', 'color', 'size', 'highlight', 'points']) && validId(item.id) && validStyle(item) && typeof item.highlight === 'boolean' &&
    Array.isArray(item.points) && item.points.length >= 4 && item.points.length <= 512 && item.points.length % 2 === 0 && item.points.every(normalized)
  : item?.type === 'shape' && exact(item, ['type', 'id', 'kind', 'color', 'size', 'x1', 'y1', 'x2', 'y2']) && validId(item.id) && validStyle(item) &&
    ['rectangle', 'ellipse', 'arrow'].includes(item.kind) && [item.x1, item.y1, item.x2, item.y2].every(normalized);
const validScene = scene => exact(scene, ['size', 'elements', 'lasers']) && exact(scene.size, ['width', 'height']) && validSize(scene.size) &&
  Array.isArray(scene.elements) && scene.elements.length <= 128 && Array.isArray(scene.lasers) && scene.lasers.length === 0 && scene.elements.every(validElement) &&
  new Set(scene.elements.map(item => item.id)).size === scene.elements.length &&
  scene.elements.reduce((total, item) => total + (item.type === 'stroke' ? item.points.length / 2 : 2), 0) <= 4096 &&
  Buffer.byteLength(JSON.stringify(scene), 'utf8') <= 65536;
const validLaser = item => exact(item, ['stroke', 'opacity']) && validElement(item.stroke) && item.stroke.type === 'stroke' && item.stroke.highlight === false &&
  Number.isFinite(item.opacity) && item.opacity >= 0 && item.opacity <= 1;
const validLasers = lasers => Array.isArray(lasers) && lasers.length <= 32 && lasers.every(validLaser) &&
  new Set(lasers.map(item => item.stroke.id)).size === lasers.length &&
  lasers.reduce((total, item) => total + item.stroke.points.length / 2, 0) <= 4096 && Buffer.byteLength(JSON.stringify(lasers), 'utf8') <= 65536;
const validTool = command => exact(command, ['type', 'tool']) && command.type === 'tool' && exact(command.tool, ['tool', 'color', 'size']) &&
  ['pointer', 'laser', 'pen', 'highlighter', 'rectangle', 'ellipse', 'arrow', 'eraser'].includes(command.tool.tool) && validStyle(command.tool);
const validMode = input => input?.command === 'mode' && (input.mode === 'pointer'
  ? exact(input, ['captureId', 'annotationId', 'nativeSessionId', 'generation', 'command', 'mode'])
  : input.mode === 'draw' && exact(input, ['captureId', 'annotationId', 'nativeSessionId', 'generation', 'command', 'mode', 'style']) &&
     exact(input.style, ['tool', 'color', 'size', 'highlight']) && ['laser', 'pen', 'highlighter', 'rectangle', 'ellipse', 'arrow', 'eraser'].includes(input.style.tool) &&
    validStyle(input.style) && typeof input.style.highlight === 'boolean' && input.style.highlight === (input.style.tool === 'highlighter'));

export const semanticToolbarWidth = toolCount => 16 + 20 + (toolCount * 30 + Math.max(0, toolCount - 1)) + 5 * 22 + 3 * 7 + 3 * 30 + 8 * 4;

export function createMeetingSemanticAnnotation({ BrowserWindow, screen, ipcMain, preloadPath, loadPage, getMainWindow,
  getWindowCapture, watchWindow, openNative, clearShared, enabled, now = () => performance.now() }) {
  /** @type {Readiness | null} */
  let ready = null;
  let preparation = null, current = null, opening = null, retiring = Promise.resolve(), generation = 0, lastExit;
  const live = win => win && !win.isDestroyed();
  const selectedCapture = () => enabled ? getWindowCapture() : null;
  /** @returns {PreparationReason | null} */
  function blocked(target, displays = screen.getAllDisplays()) {
    if (typeof watchWindow !== 'function' || typeof openNative !== 'function') return 'native-unavailable';
    if (!target || target.platform !== 'win32') return 'missing-window-identity';
    if (displays.length !== 1 || displays[0].scaleFactor !== 1) return 'unsupported-environment';
    return null;
  }
  function stopPreparation() {
    const pending = preparation;
    if (!pending) return;
    preparation = null;
    clearTimeout(pending.timer);
    pending.stop?.();
  }
  function finishPreparation(candidate, reason) {
    candidate.reason = reason;
    stopPreparation();
  }
  function captureCleared(captureId) {
    if (ready?.captureId === captureId) { ready = null; stopPreparation(); }
    if (lastExit?.captureId === captureId) lastExit = undefined;
    if (opening?.captureId === captureId) void cancelOpening();
    if (current?.target.captureId === captureId) void teardown();
  }
  function checkReadiness(capture, displays) {
    if (ready && ready.captureId !== capture?.captureId) captureCleared(ready.captureId);
    if (ready?.reason === 'waiting-for-geometry' || ready?.reason === null) {
      const reason = blocked(capture.target, displays);
      if (reason) {
        finishPreparation(ready, reason);
        if (opening) void cancelOpening();
        if (current?.target.captureId === capture.captureId) void teardown(reason === 'unsupported-environment' ? 'unsupported-dpi' : 'tracking-lost');
      }
      else if (preparation && now() >= preparation.deadline) finishPreparation(ready, 'geometry-timeout');
    }
    return ready;
  }
  function beginPreparation(candidate, target) {
    const pending = { deadline: now() + PREPARATION_MS, timer: null, stop: null };
    preparation = pending;
    pending.timer = setTimeout(() => {
      if (preparation === pending) finishPreparation(candidate, 'geometry-timeout');
    }, PREPARATION_MS);
    pending.timer.unref();
    let rejected = false;
    try {
      const stop = watchWindow(target, sample => {
        if (preparation !== pending) return;
        checkReadiness(selectedCapture());
        if (preparation !== pending) return;
        if (['hidden', 'minimized', 'geometry-pending'].includes(sample.status)) return;
        if (sample.status === 'visible' && validSize(sample.bounds) && validSize(sample.actualSize)) {
          // Native geometry gates safety; the compositor's own dimensions are
          // the drawing space. They need not match the native frame size.
          candidate.actualSize = sample.actualSize;
          finishPreparation(candidate, null);
        } else {
          rejected = sample.status === 'unavailable';
          finishPreparation(candidate, 'geometry-rejected');
        }
      }, diagnostic => {
        // The observer reports its terminal sample first. Only classify its
        // watchdog here; never forward diagnostic strings across the IPC.
        if (rejected && ready === candidate && candidate.reason === 'geometry-rejected' && diagnostic === 'adapter-timeout') {
          candidate.reason = 'geometry-timeout';
        }
      });
      if (preparation === pending) pending.stop = stop;
      else stop?.(); // An observer may deliver its first result synchronously.
    } catch {
      if (preparation === pending) finishPreparation(candidate, 'geometry-rejected');
    }
  }
  const matchesSpace = (expected, record) => validSize(expected?.size) && expected.id === record?.captureId &&
    expected.size.width === record.pixelSize.width && expected.size.height === record.pixelSize.height;
  function disposeOpening(attempt) {
    if (attempt.native) attempt.disposal ??= attempt.native.dispose();
    return attempt.disposal;
  }
  const detachSession = session => { session.stop(); session.offInput(); session.offState(); session.offExit(); session.offLifecycle(); };
  function releaseOpening(attempt) {
    const session = attempt.session;
    if (!session) { attempt.detach(); return; }
    detachSession(session);
    if (live(session.toolbar)) session.toolbar.destroy();
  }
  function cancelOpening() {
    const attempt = opening;
    if (!attempt) return;
    opening = null;
    // A launch already in progress may only yield its handle after cancellation.
    // Let its owner dispose it before issuing another native launch.
    retiring = attempt.result.catch(() => {});
    releaseOpening(attempt);
    attempt.cancel();
    return disposeOpening(attempt)?.catch(() => {});
  }
  function revokeForResize(session) {
    // Native geometry cannot stand in for a fresh compositor frame, even if
    // the output happens to have the same dimensions as before.
    if (ready?.captureId === session.target.captureId) {
      ready = { captureId: ready.captureId, reason: 'invalid-compositor-size', resizeAnnotationId: session.annotationId };
    }
  }
  function resizeOpening(attempt, session) {
    if (opening !== attempt || ready !== attempt.record || attempt.record.reason !== null) return;
    revokeForResize(session);
    // This ID correlates frames only. Neither renderer has opened a session.
    try { mainEvent(session, 'resize-frame-request'); }
    finally { void cancelOpening(); }
  }
  /** @param {Record<string, unknown>} data */
  const mainEvent = (session, kind, data = {}) => {
    const main = getMainWindow();
    // These capture-level notifications do not require a published session.
    const forUnpublished = opening?.session === session && (kind === 'resize-frame-request' || (kind === 'closed' && data.reason === 'target-closed'));
    if ((current !== session && !forUnpublished) || !live(main) || !live(main.webContents)) return;
    main.webContents.send('jugglework:meeting:window-annotation', { captureId: session.target.captureId, annotationId: session.annotationId,
      seq: ++session.annotationSeq, kind, ...data });
  };
  const semanticEvent = (session, kind, data = {}) => {
    const main = getMainWindow();
    if (current !== session || !live(main) || !live(main.webContents)) return;
    main.webContents.send('jugglework:meeting:semantic-annotation', { captureId: session.target.captureId, annotationId: session.annotationId,
      nativeSessionId: session.native.sessionId, generation: session.generation, seq: ++session.nativeSeq, kind, ...data });
  };
  async function teardown(reason = 'manual', shareStopped = false) {
    const cancelled = cancelOpening();
    if (shareStopped) { ready = null; stopPreparation(); }
    if (shareStopped) lastExit = undefined;
    const session = current;
    if (!session) { if (shareStopped) clearShared(); return cancelled; }
    if (reason !== 'manual') lastExit = { captureId: session.target.captureId, reason };
    if (reason === 'resized') revokeForResize(session);
    if (session.teardown) return session.teardown;
    session.teardown = (async () => {
      detachSession(session);
      mainEvent(session, 'closed', { reason });
      semanticEvent(session, 'closed', { reason });
      current = null;
      if (shareStopped) clearShared();
      if (live(session.toolbar)) session.toolbar.destroy();
      await Promise.race([session.native.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1000))]);
      await session.native.dispose();
    })();
    retiring = session.teardown.catch(() => {});
    return session.teardown;
  }
  function assertMain(event) {
    const main = getMainWindow();
    if (!live(main) || event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame) throw new Error('仅主窗口可操作标注');
  }
  ipcMain.handle('jugglework:semantic-annotation:init', event => {
    const session = current ?? opening?.session;
    if (!session || event.sender !== session.toolbar.webContents || event.senderFrame !== session.toolbar.webContents.mainFrame) throw new Error('标注已结束');
    return session.state;
  });
  ipcMain.on('jugglework:semantic-annotation:command', (event, command) => {
    const session = current;
    if (!session || event.sender !== session.toolbar.webContents || event.senderFrame !== session.toolbar.webContents.mainFrame) return;
    checkReadiness(selectedCapture());
    if (current !== session) return;
    if (command?.type === 'exit') { void teardown(); return; }
    if (command?.type === 'move' && Number.isFinite(command.dx) && Number.isFinite(command.dy)) {
      const bounds = session.toolbar.getBounds(), area = session.display.bounds;
      session.toolbar.setBounds({ ...bounds, x: Math.round(Math.max(area.x, Math.min(bounds.x + command.dx, area.x + area.width - bounds.width))),
        y: Math.round(Math.max(area.y, Math.min(bounds.y + command.dy, area.y + area.height - bounds.height))) });
      return;
    }
    const exactHistory = command && typeof command === 'object' && Object.keys(command).length === 1 && ['undo', 'clear'].includes(command.type);
    if (validTool(command) || exactHistory) {
      if (command.type === 'tool') {
        session.state = { ...session.state, mode: command.tool.tool === 'pointer' ? 'pointer' : 'draw', tool: command.tool };
        session.toolbar.webContents.send('jugglework:semantic-annotation:state', session.state);
      }
      semanticEvent(session, 'toolbar', { command });
    }
  });
  async function startOpening(attempt, target, previous) {
    const { record, pixelSize } = attempt;
    function assertOpening(displays = screen.getAllDisplays()) {
      const main = getMainWindow();
      if (opening !== attempt || checkReadiness(selectedCapture(), displays) !== record || record.reason !== null || record.pixelSize !== pixelSize ||
          opening !== attempt || !live(main) || main.webContents !== attempt.contents || attempt.contents.mainFrame !== attempt.frame) {
        throw new Error('标注开启已取消或共享来源已改变');
      }
    }
    let published = false;
    try {
      await previous;
      assertOpening();
      // main supplies a read-only display facade. Resolve the event source in
      // Electron only, so node fixtures need neither Electron nor a display.
      const displayEvents = screen.on && screen.removeListener ? screen : process.versions.electron ? (await import('electron')).screen : null;
      assertOpening();
      if (displayEvents) {
        const changed = () => { checkReadiness(selectedCapture()); };
        attempt.offScreen = () => { for (const name of DISPLAY_EVENTS) displayEvents.removeListener(name, changed); };
        for (const name of DISPLAY_EVENTS) displayEvents.on(name, changed);
      }
      const native = attempt.native = await openNative(target);
      assertOpening();
      const hello = native && await Promise.race([native.hello, attempt.cancelled]);
      assertOpening();
      if (!hello) {
        const detail = native?.getFailureReason?.();
        // The adapter exposes only finite, identity-free startup diagnostics.
        console.warn('[meeting-semantic] open-refused', detail ?? 'hello-unconfirmed');
        throw new Error(`语义标注助手不可用，窗口共享仍在继续。${detail ? `（${detail}）` : ''}`);
      }
      const annotationId = randomUUID(), sessionGeneration = ++generation;
      const common = { show: false, frame: false, hasShadow: false, skipTaskbar: true, resizable: false, movable: false,
         minimizable: false, maximizable: false, fullscreenable: false, transparent: true, backgroundColor: '#00000000', focusable: true,
         webPreferences: { preload: preloadPath, partition: 'meeting-annotation', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } };
      const toolbarBounds = ({ workArea }) => {
        const width = Math.min(semanticToolbarWidth(initialState().capabilities.tools.length), workArea.width);
        return { x: Math.round(workArea.x + (workArea.width - width) / 2), y: workArea.y + 12, width, height: 52 };
      };
      const displays = screen.getAllDisplays();
      assertOpening(displays);
      const display = displays[0], bounds = toolbarBounds(display);
      const toolbar = new BrowserWindow({ ...common, ...bounds });
      const session = attempt.session = { target, display, native, toolbar, generation: sessionGeneration, annotationId, annotationSeq: 0, nativeSeq: 0,
         state: initialState(), initialSize: record.actualSize, minimized: false, currentEpoch: 0, lastSceneRevision: 0, lastPreviewRevision: 0, lastLaserRevision: 0,
         committedScene: { size: pixelSize, elements: [], lasers: [] }, currentLasers: [], sceneWrites: Promise.resolve(), laserWrites: Promise.resolve(), teardown: null,
         stop: () => {}, offInput: () => {}, offState: () => {}, offExit: () => {}, offLifecycle: () => {} };
      const ownsSession = () => opening === attempt || current === session;
      const end = reason => {
        if (current === session) void teardown(reason);
        else if (opening === attempt) {
          if (reason === 'resized') resizeOpening(attempt, session);
          else {
            if (reason === 'target-closed') mainEvent(session, 'closed', { reason });
            void cancelOpening();
          }
        }
      };
      const lifecycle = () => end('toolbar-gone');
      const navigate = event => { event.preventDefault(); lifecycle(); };
      const contents = toolbar.webContents;
      toolbar.once('closed', lifecycle); toolbar.webContents.once('render-process-gone', lifecycle);
      contents.on('will-navigate', navigate);
      session.offLifecycle = () => {
        toolbar.removeListener('closed', lifecycle); contents.removeListener('render-process-gone', lifecycle);
        contents.removeListener('will-navigate', navigate); attempt.detach();
      };
      toolbar.setContentProtection(true); toolbar.setAlwaysOnTop(true, 'screen-saver', 1);
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      session.offInput = native.onInput(batch => {
        if (current !== session) return;
        session.currentEpoch = Math.max(session.currentEpoch, batch.epoch);
        semanticEvent(session, 'pointer', { batch });
      });
      session.offExit = native.onExit(() => end('tracking-lost'));
      let startupState;
      function applyState(value, exit = undefined) {
        semanticEvent(session, 'state', { state: value.state, epoch: value.epoch, input: value.input, visible: value.visible });
        if (value.state !== 'active') session.currentLasers = [];
        if (exit) end(exit);
        else if (value.state === 'minimized') { session.minimized = true; toolbar.hide(); mainEvent(session, 'scene', { scene: session.committedScene, committed: false }); mainEvent(session, 'paused'); }
        else if (value.state === 'active') { if (session.minimized) mainEvent(session, 'resumed'); session.minimized = false; toolbar.showInactive(); }
        else if (value.state === 'unknown') { toolbar.hide(); mainEvent(session, 'scene', { scene: session.committedScene, committed: false }); mainEvent(session, 'geometry-pending'); }
      }
      session.offState = native.onState(value => {
        if (!ownsSession()) return;
        checkReadiness(selectedCapture()); // Also fail closed if a screen notification is delayed.
        if (!ownsSession()) return;
        session.currentEpoch = Math.max(session.currentEpoch, value.epoch);
        const exit = { resized: 'resized', closed: 'target-closed', 'unsupported-dpi': 'unsupported-dpi' }[value.state];
        if (current === session) applyState(value, exit);
        else if (exit) end(exit);
        else startupState = value;
      });
      const stop = watchWindow(target, sample => {
        if (!ownsSession()) return;
        checkReadiness(selectedCapture());
        if (!ownsSession()) return;
        if (sample.status === 'closed') { end('target-closed'); return; }
        if (sample.status === 'unavailable') { end('tracking-lost'); return; }
        if (sample.status === 'minimized' || sample.status === 'hidden' || sample.status === 'geometry-pending') return;
        if (sample.status === 'visible') {
          if (!session.initialSize) session.initialSize = sample.actualSize;
          else if (sample.actualSize.width !== session.initialSize.width || sample.actualSize.height !== session.initialSize.height) end('resized');
        }
      });
      if (ownsSession()) session.stop = stop;
      else stop(); // The watch may report a resize synchronously.
      assertOpening();
      await Promise.race([loadPage(toolbar, 'toolbar'), attempt.cancelled]);
      const latestDisplays = screen.getAllDisplays();
      assertOpening(latestDisplays);
      if (!live(toolbar)) throw new Error('标注工具栏已关闭');
      session.display = latestDisplays[0];
      const latestBounds = toolbarBounds(session.display);
      if (Object.keys(bounds).some(key => bounds[key] !== latestBounds[key])) toolbar.setBounds(latestBounds);
      current = session;
      published = true;
      attempt.native = null; // The published session now owns the helper and listeners.
      opening = null;
      mainEvent(session, 'opened'); mainEvent(session, 'geometry', pixelSize);
      semanticEvent(session, 'opened', { size: pixelSize, capabilities: session.state.capabilities });
      if (startupState) applyState(startupState);
      else toolbar.showInactive();
    } finally {
      if (!published) {
        if (opening === attempt) {
          // Use the same retirement fence for a page load error as for cancel.
          void cancelOpening();
        }
        await disposeOpening(attempt);
      }
    }
  }
  function open(event, expectedSpace) {
    assertMain(event);
    const capture = selectedCapture(), record = checkReadiness(capture);
    if (record?.reason !== null) throw new Error('当前窗口不满足语义标注条件');
    if (expectedSpace && !matchesSpace(expectedSpace, record)) throw new Error('标注尺寸或来源已改变');
    if (opening?.record === record && opening.pixelSize === record.pixelSize) return opening.result;
    if (current?.target.captureId === capture.captureId) return Promise.resolve();
    if (opening) void cancelOpening();
    if (current) void teardown();
    lastExit = undefined;
    const contents = event.sender, frame = event.senderFrame;
    const lifecycle = ['destroyed', 'render-process-gone', 'did-start-navigation'];
    const gone = () => {
      if (opening === attempt) void cancelOpening();
      else if (attempt.session && current === attempt.session) void teardown('renderer-gone');
    };
    const attempt = { captureId: capture.captureId, record, pixelSize: record.pixelSize, contents, frame, native: null, disposal: null, result: null,
      session: null, cancel: null, cancelled: null, offScreen: () => {}, detach() {
        for (const name of lifecycle) contents.removeListener(name, gone);
        attempt.offScreen();
      } };
    attempt.cancelled = new Promise(resolve => { attempt.cancel = () => resolve(false); });
    opening = attempt;
    for (const name of lifecycle) contents.once(name, gone);
    attempt.result = startOpening(attempt, capture.target, retiring);
    return attempt.result;
  }
  return {
    state(event) {
      assertMain(event);
      const capture = selectedCapture(), record = checkReadiness(capture);
      const reason = capture && (record ? record.reason : blocked(capture.target) ?? 'not-published');
      const available = record?.reason === null;
      const active = Boolean(current && current.target.captureId === capture?.captureId);
      return { selected: Boolean(capture), available, active, preparing: !active && reason === 'waiting-for-geometry',
        ...(available ? { drawingSpace: { id: record.captureId, size: record.pixelSize } } : {}),
        ...(!active && reason ? { preparationReason: reason } : {}),
        ...(lastExit && lastExit.captureId === capture?.captureId ? { lastExitReason: lastExit.reason } : {}) };
    },
    open(event, expectedSpace) {
      try { return open(event, expectedSpace); }
      catch (error) { return Promise.reject(error); }
    },
    close(event, { shareStopped = false } = {}) { assertMain(event); return teardown('manual', shareStopped); },
    captureCleared,
    windowShareReady(event, input) {
      assertMain(event);
      const capture = selectedCapture();
      if (!capture || capture.captureId !== input.captureId) return;
      const previous = checkReadiness(capture);
      if (previous?.resizeAnnotationId && input.ready === true) {
        if (input.resizeAnnotationId !== previous.resizeAnnotationId || !validSize(input.pixelSize)) return;
        const { width, height } = input.pixelSize;
        if (previous.reason === 'invalid-compositor-size') {
          const gate = blocked(capture.target);
          ready = { captureId: capture.captureId, pixelSize: { width, height },
            reason: gate ?? 'waiting-for-geometry', resizeAnnotationId: previous.resizeAnnotationId };
          if (!gate) beginPreparation(ready, capture.target);
        } else if ((previous.reason === 'waiting-for-geometry' || previous.reason === null) &&
            (previous.pixelSize.width !== width || previous.pixelSize.height !== height)) {
          if (current?.target.captureId === capture.captureId) {
            // A published drawing space is immutable. Retire it and let the
            // receiver acknowledge its close with a real frame for the new ID.
            void teardown('resized');
          } else {
            if (opening?.captureId === capture.captureId) void cancelOpening();
            // The native check and its deadline are independent of frame size.
            previous.pixelSize = { width, height };
          }
        }
        return;
      }
      if (input.resizeAnnotationId !== undefined) return; // Stale resize report.
      if (input.ready === false || (input.ready === true && !validSize(input.pixelSize))) {
        if (opening?.captureId === capture.captureId) void cancelOpening();
        // Revoke current authority but never erase a previous terminal failure
        // with a repeat/cleanup report from the same capture.
        if (!previous || previous.reason === 'waiting-for-geometry' || previous.reason === null ||
            (previous.reason === 'invalid-compositor-size' && previous.resizeAnnotationId)) {
          ready = { captureId: capture.captureId, reason: input.ready === true ? 'invalid-compositor-size'
            : input.reason === 'compositor-failed' ? 'compositor-failed' : 'not-published' };
          stopPreparation();
        }
        if (current?.target.captureId === capture.captureId) void teardown();
        return;
      }
      if (input.ready !== true) return;
      if (previous && previous.reason !== 'waiting-for-geometry' && previous.reason !== null) return;
      const { width, height } = input.pixelSize;
      if (previous) {
        if (previous.pixelSize.width !== width || previous.pixelSize.height !== height) {
          if (opening?.captureId === capture.captureId) void cancelOpening();
          previous.pixelSize = { width, height };
        }
        return;
      }
      const gate = blocked(capture.target);
      ready = { captureId: capture.captureId, pixelSize: { width, height }, reason: gate ?? 'waiting-for-geometry' };
      if (!gate) beginPreparation(ready, capture.target);
    },
    async write(event, input) {
      assertMain(event);
      checkReadiness(selectedCapture());
      const session = current;
      if (!session || !exactKey(input, session)) return { ok: false, reason: 'stale-session' };
       if (input.command === 'mode' || input.command === 'abort') {
         if ((input.command === 'mode' && !validMode(input)) || (input.command === 'abort' && !exact(input, ['captureId', 'annotationId', 'nativeSessionId', 'generation', 'command'])))
           return { ok: false, reason: 'invalid-command' };
         const result = input.command === 'abort' ? await session.native.abort() : input.mode === 'pointer' ? await session.native.setMode('pointer') : await session.native.setMode('draw', input.style);
          if (!result.ok && current === session) await teardown('native-write-failed');
          else if (current === session) mainEvent(session, 'scene', { scene: session.committedScene, committed: false });
          return result;
        }
       if (input.command === 'apply-preview') {
         if (!exact(input, ['captureId', 'annotationId', 'nativeSessionId', 'generation', 'command', 'previewRevision', 'epoch', 'hiddenElementIds', 'scene']) ||
             !validScene(input.scene) || input.scene.size.width !== ready?.pixelSize.width || input.scene.size.height !== ready?.pixelSize.height ||
             !Number.isSafeInteger(input.previewRevision) || input.previewRevision <= session.lastPreviewRevision ||
             !Number.isSafeInteger(input.epoch) || input.epoch < 0 || input.epoch !== session.currentEpoch ||
             !Array.isArray(input.hiddenElementIds) || input.hiddenElementIds.length > 128 || input.hiddenElementIds.some(id => !validId(id)) ||
             new Set(input.hiddenElementIds).size !== input.hiddenElementIds.length)
           return { ok: false, reason: 'stale-preview' };
         const retainedIds = new Set(session.committedScene.elements.map(item => item.id));
         if (input.hiddenElementIds.some(id => !retainedIds.has(id)) || input.scene.elements.some(item => input.hiddenElementIds.includes(item.id)))
           return { ok: false, reason: 'invalid-preview' };
         session.lastPreviewRevision = input.previewRevision;
         const result = await session.native.setPreview({ previewRevision: input.previewRevision, epoch: input.epoch, hiddenElementIds: input.hiddenElementIds });
         if (current !== session) return { ok: false, reason: 'stale-session' };
         if (!result.ok) { if (result.reason !== 'wrong-epoch') await teardown('native-write-failed'); return { ok: false, reason: result.reason ?? 'native-write-failed' }; }
         mainEvent(session, 'scene', { scene: input.scene, previewRevision: input.previewRevision, committed: false });
         return { ok: true };
       }
       if (input.command === 'apply-lasers') {
         if (!exact(input, ['captureId', 'annotationId', 'nativeSessionId', 'generation', 'command', 'laserRevision', 'epoch', 'lasers']) ||
             !Number.isSafeInteger(input.laserRevision) || input.laserRevision <= session.lastLaserRevision ||
             !Number.isSafeInteger(input.epoch) || input.epoch < 0 || input.epoch !== session.currentEpoch || !validLasers(input.lasers))
           return { ok: false, reason: 'stale-laser' };
         session.lastLaserRevision = input.laserRevision;
         const laserSession = session;
         const apply = async () => {
           if (current !== laserSession || input.epoch !== laserSession.currentEpoch) return { ok: false, reason: 'stale-session' };
           const nativeLasers = input.lasers.map(({ stroke, opacity }) => ({ opacity, stroke: { id: stroke.id, color: stroke.color, size: stroke.size,
             highlight: false, points: Array.from({ length: stroke.points.length / 2 }, (_, index) => [stroke.points[index * 2], stroke.points[index * 2 + 1]]) } }));
           const result = await laserSession.native.setLasers({ laserRevision: input.laserRevision, epoch: input.epoch, lasers: nativeLasers });
           if (current !== laserSession || input.epoch !== laserSession.currentEpoch) return { ok: false, reason: 'stale-session' };
           if (!result.ok) { if (!['wrong-epoch', 'stale-laser-revision'].includes(result.reason)) await teardown('native-write-failed'); return { ok: false, reason: result.reason ?? 'native-write-failed' }; }
           laserSession.currentLasers = input.lasers;
           mainEvent(laserSession, 'scene', { scene: { ...laserSession.committedScene, lasers: input.lasers }, laserRevision: input.laserRevision, committed: false });
           return { ok: true };
         };
         session.laserWrites = session.laserWrites.then(apply, apply);
         return session.laserWrites;
       }
       if (input.command === 'apply-scene') {
         if (!exact(input, ['captureId', 'annotationId', 'nativeSessionId', 'generation', 'command', 'sceneRevision', 'scene', 'history']) ||
             !validScene(input.scene) || input.scene.size.width !== ready?.pixelSize.width || input.scene.size.height !== ready?.pixelSize.height)
           return { ok: false, reason: 'invalid-scene' };
         if (!Number.isSafeInteger(input.sceneRevision) || input.sceneRevision <= session.lastSceneRevision ||
             !input.history || Object.keys(input.history).length !== 2 || typeof input.history.canUndo !== 'boolean' || typeof input.history.canClear !== 'boolean')
           return { ok: false, reason: 'stale-scene-revision' };
         session.lastSceneRevision = input.sceneRevision;
         const committedSession = session;
         const apply = async () => {
           if (current !== committedSession) return { ok: false, reason: 'stale-session' };
           const nativeScene = { elements: input.scene.elements.map(item => item.type === 'stroke'
             ? { type: 'stroke', id: item.id, color: item.color, size: item.size, highlight: item.highlight,
               points: Array.from({ length: item.points.length / 2 }, (_, index) => [item.points[index * 2], item.points[index * 2 + 1]]) }
             : { type: 'shape', id: item.id, kind: item.kind, color: item.color, size: item.size, x1: item.x1, y1: item.y1, x2: item.x2, y2: item.y2 }) };
           let result = await committedSession.native.setScene(nativeScene);
           if (!result.ok && result.retryable === true && current === committedSession) result = await committedSession.native.setScene(nativeScene);
           if (current !== committedSession) return { ok: false, reason: 'stale-session' };
            if (!result.ok) { await teardown('native-write-failed'); return { ok: false, reason: result.reason ?? 'native-write-failed' }; }
            committedSession.committedScene = input.scene;
           committedSession.state = { ...committedSession.state, history: input.history };
           if (live(committedSession.toolbar)) committedSession.toolbar.webContents.send('jugglework:semantic-annotation:state', committedSession.state);
           mainEvent(committedSession, 'scene', { scene: input.scene, sceneRevision: input.sceneRevision });
           return { ok: true };
         };
         session.sceneWrites = session.sceneWrites.then(apply, apply);
         return session.sceneWrites;
      }
      return { ok: false, reason: 'invalid-command' };
    },
  };
}
