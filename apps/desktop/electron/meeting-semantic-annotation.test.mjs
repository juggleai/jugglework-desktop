import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMeetingSemanticAnnotation, semanticToolbarWidth } from './meeting-semantic-annotation.mjs';

function window(options) {
  const contents = Object.assign(new EventEmitter(), { mainFrame: {}, sent: [], isDestroyed: () => win.destroyed,
    send(channel, value) { contents.sent.push([channel, value]); }, setWindowOpenHandler() {},
    session: { setPermissionRequestHandler() {} } });
  const win = Object.assign(new EventEmitter(), { options, destroyed: false, visible: false, contentProtected: false, bounds: options,
    webContents: contents, isDestroyed: () => win.destroyed, destroy() { if (win.destroyed) return; win.destroyed = true; win.visible = false; win.emit('closed'); }, showInactive() { win.visible = true; },
    hide() { win.visible = false; }, getBounds() { return win.bounds; }, setBounds(value) { win.bounds = value; },
    setContentProtection(value) { win.contentProtected = value; }, setAlwaysOnTop() {} });
  return win;
}

const display = (scaleFactor = 1) => ({ id: 1, scaleFactor, bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 } });

function fixture({ displays = [display()], identity = true, helpers = true, onWatch = (_callback) => {}, launch = async native => native,
  loadPage = async win => { win.loaded = true; } } = {}) {
  const handlers = {}, listeners = {}, created = [], samples = [], nativeInputs = [], nativeStates = [], nativeExits = [], nativeScenes = [];
  const diagnostics = [];
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => displays });
  let watcherStops = 0, time = 0;
  const ipcMain = { handle(channel, fn) { handlers[channel] = fn; }, on(channel, fn) { listeners[channel] = fn; } };
  const main = window({});
  const target = { kind: 'window', platform: 'win32', captureId: 'capture', sourceId: 'window:7:0', windowId: '7', pid: 8, processStartedAt: '9' };
  let capture = { captureId: target.captureId, target: identity ? target : null };
   const nativeLasers = [];
   const native = { sessionId: 'semantic_session_123456', hello: Promise.resolve(true),
    onInput(fn) { nativeInputs.push(fn); return () => {}; }, onState(fn) { nativeStates.push(fn); return () => {}; }, onExit(fn) { nativeExits.push(fn); return () => {}; },
     setMode: async () => ({ ok: true }), setScene: async scene => { nativeScenes.push(scene); return { ok: true }; },
      setPreview: async () => ({ ok: true }), setLasers: async value => { nativeLasers.push(value); return { ok: true }; }, abort: async () => ({ ok: true }), close: async () => ({ ok: true }), async dispose() { return { exited: true }; } };
  const controller = createMeetingSemanticAnnotation({
    BrowserWindow: function (options) { const result = window(options); created.push(result); return result; },
    screen, ipcMain, preloadPath: 'semantic.cjs', loadPage,
    getMainWindow: () => main, getWindowCapture: () => capture, now: () => time,
    watchWindow: helpers ? (_target, callback, diagnostic) => { samples.push(callback); diagnostics.push(diagnostic); onWatch(callback); return () => { watcherStops++; }; } : undefined,
    openNative: helpers ? () => launch(native) : undefined,
    clearShared() { capture = null; }, enabled: true,
  });
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
    return { controller, handlers, listeners, created, samples, nativeInputs, nativeStates, nativeExits, nativeScenes, nativeLasers, native,
     get watcherStops() { return watcherStops; }, main, event, target, diagnostics, screen,
     advance: ms => { time += ms; }, switchCapture: id => { capture = { captureId: id, target: { ...target, captureId: id } }; } };
}

const trustedSample = { status: 'visible', bounds: { x: 3, y: 4, width: 640, height: 400 }, actualSize: { width: 654, height: 420 } };
const publish = (f, captureId = 'capture', pixelSize = { width: 1280, height: 844 }) =>
  f.controller.windowShareReady(f.event, { captureId, ready: true, pixelSize });
const ackFrame = (f, resizeAnnotationId, pixelSize, captureId = 'capture') =>
  f.controller.windowShareReady(f.event, { captureId, ready: true, resizeAnnotationId, pixelSize });
const windowChannel = 'jugglework:meeting:window-annotation';
const resizeRequest = f => f.main.webContents.sent.findLast(([channel, value]) => channel === windowChannel && value.kind === 'resize-frame-request')?.[1];
const openedWindow = f => f.main.webContents.sent.findLast(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')?.[1];
const readiness = f => {
  const { selected, available, preparing, preparationReason } = f.controller.state(f.event);
  return { selected, available, preparing, preparationReason };
};
const unavailable = preparationReason => ({ selected: true, available: false, preparing: false, preparationReason });

function deferred() {
  let resolve = value => {};
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('manual close during hello disposes the pending helper and late hello cannot open a toolbar', async () => {
  const f = fixture(), hello = deferred(), waiting = deferred();
  let disposed = 0;
  Object.defineProperty(f.native, 'hello', { get() { waiting.resolve(true); return hello.promise; } });
  f.native.dispose = async () => { disposed++; return { exited: true }; };
  publish(f); f.samples[0](trustedSample);
  const opening = f.controller.open(f.event).catch(error => error);
  await waiting.promise;
  await f.controller.close(f.event);
  hello.resolve(true);
  await opening;
  assert.equal(f.created.length, 0);
  assert.equal(disposed, 1);
  assert.equal(f.controller.state(f.event).available, true, 'manual close keeps readiness for a new attempt');
});

test('concurrent opens for the same authority share the handshake and own one helper and toolbar', async () => {
  const f = fixture(), hello = deferred();
  f.native.hello = /** @type {Promise<boolean>} */ (hello.promise);
  publish(f); f.samples[0](trustedSample);
  const first = f.controller.open(f.event), second = f.controller.open(f.event);
  hello.resolve(true);
  await Promise.all([first, second]);
  assert.equal(f.created.length, 1);
  assert.equal(f.nativeStates.length, 1);
  await f.controller.close(f.event);
  assert.equal(f.created.every(toolbar => toolbar.destroyed), true);
});

function whileToolbarLoads(options = {}) {
  const loading = deferred(), loaded = deferred();
  const f = fixture({ ...options, loadPage: async () => { loading.resolve(true); await loaded.promise; } });
  publish(f); f.samples[0](trustedSample);
  return Object.assign(f, { loading, loaded });
}

test('open callers share the pending toolbar load and no active session escapes before publication', async () => {
  const f = whileToolbarLoads();
  const first = f.controller.open(f.event);
  await f.loading.promise;
  const second = f.controller.open(f.event);
  const afterTurn = Symbol('still opening');
  try {
    assert.equal(await Promise.race([second, new Promise(resolve => setImmediate(resolve, afterTurn))]), afterTurn);
    assert.strictEqual(first, second);
    assert.equal(f.controller.state(f.event).active, false);
    await assert.rejects(f.controller.open({ ...f.event, senderFrame: {} }), /主窗口/);
    const sender = f.created[0].webContents;
    const toolbarEvent = { sender, senderFrame: sender.mainFrame };
    const init = f.handlers['jugglework:semantic-annotation:init'];
    assert.equal(init(toolbarEvent).mode, 'pointer');
    assert.throws(() => init({ ...toolbarEvent, senderFrame: {} }), /标注已结束/);
    f.listeners['jugglework:semantic-annotation:command'](toolbarEvent, { type: 'exit' });
    f.nativeStates[0]({ state: 'active', epoch: 1, input: false, visible: true });
    assert.equal(f.created[0].visible, false);
    assert.deepEqual(f.main.webContents.sent, []);
  } finally { f.loaded.resolve(true); }
  await first;
  assert.equal(f.controller.state(f.event).active, true);
  assert.equal(f.created[0].visible, true);
  assert.equal(f.main.webContents.sent.filter(([, value]) => value.kind === 'opened').length, 2);
  await f.controller.close(f.event);
});

test('toolbar load cannot make a minimized target visible or emit state before opened', async () => {
  const f = whileToolbarLoads();
  const opening = f.controller.open(f.event);
  await f.loading.promise;
  f.nativeStates[0]({ state: 'minimized', epoch: 2, input: false, visible: false });
  f.loaded.resolve(true);
  await opening;
  assert.equal(f.created[0].visible, false);
  const channel = 'jugglework:meeting:window-annotation';
  assert.deepEqual(f.main.webContents.sent.filter(([name]) => name === channel).map(([, value]) => value.kind),
    ['opened', 'geometry', 'scene', 'paused']);
  f.nativeStates[0]({ state: 'active', epoch: 3, input: false, visible: true });
  assert.equal(f.created[0].visible, true);
  await f.controller.close(f.event);
});

test('an unpublished resize recheck expires even if the toolbar load remains stalled', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = whileToolbarLoads();
  const opening = f.controller.open(f.event).then(() => 'opened', error => error);
  await f.loading.promise;
  f.nativeStates[0]({ state: 'resized', epoch: 2, input: false, visible: false });
  const request = resizeRequest(f);
  assert.ok(request);
  ackFrame(f, request.annotationId, { width: 1280, height: 844 });
  assert.deepEqual(readiness(f), { ...unavailable('waiting-for-geometry'), preparing: true });
  f.advance(3000); t.mock.timers.tick(3000);
  assert.deepEqual(readiness(f), unavailable('geometry-timeout'));
  assert.equal(f.watcherStops, 3);
  assert.ok(await opening instanceof Error);
  f.loaded.resolve(true);
});

test('resize while the toolbar is loading requires a fresh frame and geometry before opening at the new size', async t => {
  for (const detection of ['observer', 'helper']) await t.test(detection, async () => {
    const f = whileToolbarLoads();
    const opening = f.controller.open(f.event).then(() => 'opened', error => error);
    await f.loading.promise;
    const resized = { ...trustedSample, actualSize: { width: 800, height: 450 } };
    if (detection === 'observer') f.samples[1](resized);
    else f.nativeStates[0]({ state: 'resized', epoch: 2, input: false, visible: false });
    try {
      assert.equal(f.created[0].destroyed, true);
      const oldSize = { width: 1280, height: 844 }, newSize = { width: 960, height: 540 };
      publish(f);
      f.samples[1](resized);
      f.samples[2]?.(resized); // Geometry alone must not reauthorize the old publication.
      assert.equal(f.controller.state(f.event).drawingSpace, undefined);
      await assert.rejects(f.controller.open(f.event), /不满足/);
      const request = resizeRequest(f);
      assert.deepEqual(f.main.webContents.sent, [[windowChannel, { captureId: 'capture', annotationId: request?.annotationId,
        seq: 1, kind: 'resize-frame-request' }]]);
      assert.ok(request.annotationId);
      ackFrame(f, 'older-request', newSize);
      ackFrame(f, request.annotationId, newSize, 'other-capture');
      ackFrame(f, request.annotationId, { width: 0, height: 540 });
      assert.equal(f.samples.length, 2);
      assert.deepEqual(readiness(f), unavailable('invalid-compositor-size'));
      ackFrame(f, request.annotationId, newSize);
      assert.deepEqual(readiness(f), { ...unavailable('waiting-for-geometry'), preparing: true });
      f.samples[2](resized);
      await assert.rejects(f.controller.open(f.event, { id: 'capture', size: oldSize }), /尺寸或来源已改变/);
    } finally { f.loaded.resolve(true); }
    assert.ok(await opening instanceof Error);
    await f.controller.open(f.event);
    const opened = openedWindow(f);
    assert.deepEqual(opened.size, { width: 960, height: 540 });
    assert.notEqual(opened.annotationId, resizeRequest(f).annotationId);
    assert.equal(f.controller.state(f.event).active, true);
    await f.controller.close(f.event);
  });
});

test('a same-size frame can confirm startup resize, but a later changed size retires the reopened session', async () => {
  const f = whileToolbarLoads();
  const opening = f.controller.open(f.event).then(() => 'opened', error => error);
  await f.loading.promise;
  const resized = { ...trustedSample, actualSize: { width: 800, height: 450 } };
  f.samples[1](resized);
  f.loaded.resolve(true);
  assert.ok(await opening instanceof Error);
  const request = resizeRequest(f);
  assert.ok(request);
  const originalSize = { width: 1280, height: 844 }, newSize = { width: 960, height: 540 };
  ackFrame(f, request.annotationId, originalSize);
  f.samples[2](resized);
  await f.controller.open(f.event);
  const opened = openedWindow(f);
  assert.deepEqual(opened.size, originalSize);
  ackFrame(f, request.annotationId, newSize);
  assert.deepEqual(readiness(f), unavailable('invalid-compositor-size'));
  assert.equal(f.controller.state(f.event).active, false);
  ackFrame(f, request.annotationId, newSize);
  assert.equal(f.samples.length, 4);
  ackFrame(f, opened.annotationId, newSize);
  f.samples[4](resized);
  await f.controller.open(f.event);
  assert.deepEqual(f.controller.state(f.event).drawingSpace?.size, newSize);
  await f.controller.close(f.event);
});

test('withdrawn compositor readiness cannot be restored by a late startup resize frame', async () => {
  const f = whileToolbarLoads();
  const opening = f.controller.open(f.event).then(() => 'opened', error => error);
  await f.loading.promise;
  f.nativeStates[0]({ state: 'resized', epoch: 2, input: false, visible: false });
  f.loaded.resolve(true);
  assert.ok(await opening instanceof Error);
  const request = resizeRequest(f);
  assert.ok(request);
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: false });
  ackFrame(f, request.annotationId, { width: 960, height: 540 });
  assert.equal(f.samples.length, 2, 'a late ACK cannot start a new geometry check');
  await assert.rejects(f.controller.open(f.event), /不满足/);
});

test('display topology is rechecked after toolbar load even before the screen event arrives', async () => {
  const displays = [display()];
  const f = whileToolbarLoads({ displays });
  const opening = f.controller.open(f.event).then(() => 'opened', error => error);
  await f.loading.promise;
  displays.push({ ...display(), id: 2 });
  f.loaded.resolve(true);
  assert.ok(await opening instanceof Error);
  assert.deepEqual(f.main.webContents.sent, []);
  assert.equal(f.created[0].visible, false);
  assert.equal(f.created[0].destroyed, true);
  assert.deepEqual(readiness(f), unavailable('unsupported-environment'));
});

test('verified target closure during load still notifies the share receiver without opening a semantic session', async () => {
  const f = whileToolbarLoads();
  const opening = f.controller.open(f.event).then(() => 'opened', error => error);
  await f.loading.promise;
  f.samples[1]({ status: 'closed' });
  f.loaded.resolve(true);
  assert.ok(await opening instanceof Error);
  assert.deepEqual(f.main.webContents.sent.map(([channel, value]) => [channel, value.kind, value.reason]),
    [['jugglework:meeting:window-annotation', 'closed', 'target-closed']]);
  assert.equal(f.created[0].destroyed, true);
});

test('a display event cancels a stalled toolbar load and removes screen listeners', async () => {
  const displays = [display()];
  const f = whileToolbarLoads({ displays });
  let disposals = 0;
  f.native.dispose = async () => { disposals++; return { exited: true }; };
  const opening = f.controller.open(f.event).then(() => 'opened', error => error);
  await f.loading.promise;
  displays[0].scaleFactor = 1.25;
  f.screen.emit('display-metrics-changed', {}, displays[0], ['scaleFactor']);
  assert.equal(f.created[0].destroyed, true);
  assert.ok(await opening instanceof Error);
  assert.equal(disposals, 1);
  assert.deepEqual(f.main.webContents.sent, []);
  for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) assert.equal(f.screen.listenerCount(name), 0);
  f.loaded.resolve(true);
});

test('an active session retires native input on a same-DPI display addition without waiting for renderer traffic', async () => {
  const displays = [display()];
  const f = fixture({ displays });
  const disposed = deferred();
  let closeCalls = 0;
  f.native.close = async () => { closeCalls++; return { ok: false }; }; // e.g. a draw write is already in flight.
  f.native.dispose = async () => { disposed.resolve(true); return { exited: true }; };
  publish(f); f.samples[0](trustedSample);
  await f.controller.open(f.event);
  const [, { captureId, annotationId, nativeSessionId, generation }] = f.main.webContents.sent.find(([, value]) => value.nativeSessionId);
  displays.push({ ...display(), id: 2 });
  f.screen.emit('display-added', {}, displays[1]);
  assert.equal(f.created[0].destroyed, true);
  assert.equal(closeCalls, 1);
  await disposed.promise;
  assert.deepEqual(await f.controller.write(f.event, { captureId, annotationId, nativeSessionId, generation, command: 'abort' }), { ok: false, reason: 'stale-session' });
  assert.deepEqual(readiness(f), unavailable('unsupported-environment'));
  const closed = f.main.webContents.sent.filter(([, value]) => value.kind === 'closed');
  assert.equal(closed.length, 2);
  assert.ok(closed.every(([, value]) => value.annotationId === annotationId));
  for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) assert.equal(f.screen.listenerCount(name), 0);
});

test('a replacement open waits for a cancelled launch and its late helper disposal', async () => {
  const launching = deferred(), late = deferred(), disposing = deferred(), disposed = deferred();
  let launches = 0;
  const f = fixture({ launch: async native => {
    if (++launches !== 1) return native;
    launching.resolve(true);
    await late.promise;
    return { ...native, async dispose() { disposing.resolve(true); await disposed.promise; return { exited: true }; } };
  } });
  publish(f); f.samples[0](trustedSample);
  const first = f.controller.open(f.event).catch(error => error);
  await launching.promise;
  await f.controller.close(f.event);
  const replacement = f.controller.open(f.event);
  late.resolve(true);
  await disposing.promise;
  assert.equal(launches, 1);
  assert.equal(f.created.length, 0);
  disposed.resolve(true);
  await Promise.all([first, replacement]);
  assert.equal(launches, 2);
  assert.equal(f.created.length, 1);
  await f.controller.close(f.event);
});

test('a previous exit reason is not exposed on a new capture, even after a late old callback', async () => {
  for (const notify of [true, false]) {
    const f = fixture(); publish(f); f.samples[0](trustedSample);
    await f.controller.open(f.event);
    f.nativeExits[0]();
    assert.equal(f.controller.state(f.event).lastExitReason, 'tracking-lost');
    if (notify) f.controller.captureCleared('capture');
    f.switchCapture('next');
    f.nativeExits[0]();
    assert.equal(f.controller.state(f.event).lastExitReason, undefined);
    publish(f, 'next');
    assert.equal(f.controller.state(f.event).lastExitReason, undefined);
  }
});

test('resize revokes both dimensions until the compositor acknowledges the closed session and a new observer verifies geometry', async () => {
  for (const detection of ['observer', 'helper']) {
    const f = fixture(); publish(f); f.samples[0](trustedSample);
    await f.controller.open(f.event);
    const opened = () => f.main.webContents.sent.filter(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened').at(-1)[1];
    const old = opened();
    const resized = { ...trustedSample, actualSize: { width: 800, height: 450 } };
    if (detection === 'observer') f.samples[1](resized);
    else f.nativeStates[0]({ state: 'resized', epoch: 2, input: false, visible: false });
    const closed = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:window-annotation' && value.kind === 'closed')[1];
    assert.equal(closed.annotationId, old.annotationId);
    assert.deepEqual(readiness(f), unavailable('invalid-compositor-size'));
    await assert.rejects(f.controller.open(f.event), /不满足/);
    publish(f);
    const confirm = resizeAnnotationId => f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true,
      pixelSize: { width: 1280, height: 844 }, resizeAnnotationId });
    confirm('older-session');
    assert.equal(f.samples.length, 2);
    confirm(old.annotationId); confirm(old.annotationId);
    publish(f, 'capture', { width: 999, height: 700 }); // Old, uncorrelated publication report.
    assert.deepEqual(readiness(f), { ...unavailable('waiting-for-geometry'), preparing: true });
    f.samples[1](resized);
    assert.equal(f.controller.state(f.event).available, false);
    f.samples[2](resized);
    await f.controller.open(f.event);
    assert.notEqual(opened().annotationId, old.annotationId);
    assert.deepEqual(opened().size, { width: 1280, height: 844 }, 'reconfirmed output may have unchanged dimensions');
    f.samples[3](resized);
    assert.equal(f.controller.state(f.event).active, true, 'reopen uses new native size');
    const oldKey = { captureId: old.captureId, annotationId: old.annotationId, nativeSessionId: old.nativeSessionId, generation: old.generation };
    assert.deepEqual(await f.controller.write(f.event, { ...oldKey, command: 'abort' }), { ok: false, reason: 'stale-session' });
    await f.controller.close(f.event);
  }
});

for (const timing of ['preparing', 'available', 'reopened']) {
  test(`a late composed size after the resize ACK replaces stale drawing authority (${timing})`, async () => {
    const f = fixture(); publish(f); f.samples[0](trustedSample);
    const opened = () => f.main.webContents.sent.filter(([channel, value]) =>
      channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened').at(-1)[1];
    const acknowledge = (id, pixelSize) => f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize, resizeAnnotationId: id });
    const initial = { width: 1280, height: 844 }, later = { width: 960, height: 540 };
    const resized = { ...trustedSample, actualSize: { width: 800, height: 450 } };
    try {
      await f.controller.open(f.event);
      const old = opened();
      f.samples[1](resized);
      acknowledge(old.annotationId, initial);
      if (timing !== 'preparing') {
        f.samples[2](resized);
        assert.deepEqual(f.controller.state(f.event).drawingSpace.size, initial);
      }
      if (timing === 'reopened') {
        await f.controller.open(f.event);
        assert.deepEqual(opened().size, initial);
        acknowledge(old.annotationId, initial);
        assert.equal(f.controller.state(f.event).active, true, 'identical ACKs must not close the active session');
      }
      acknowledge(old.annotationId, later);
      if (timing === 'reopened') {
        assert.equal(f.controller.state(f.event).active, false, 'the active stale drawing space must close');
        const exited = opened();
        assert.notEqual(exited.annotationId, old.annotationId);
        assert.equal(f.controller.state(f.event).lastExitReason, 'resized');
        assert.equal(f.controller.state(f.event).drawingSpace, undefined);
        acknowledge(old.annotationId, later);
        assert.equal(f.samples.length, 4, 'the retired resize ACK must not start preparation');
        acknowledge(exited.annotationId, later);
        f.samples[4](resized);
      } else {
        assert.equal(f.samples.length, 3, 'refreshing compositor pixels must not restart native preparation');
        if (timing === 'preparing') f.samples[2](resized);
      }
      const space = { id: 'capture', size: later };
      assert.deepEqual(f.controller.state(f.event).drawingSpace, space);
      await assert.rejects(f.controller.open(f.event, { id: 'capture', size: initial }), /尺寸或来源已改变/);
      await f.controller.open(f.event, space);
      assert.deepEqual(opened().size, later);
    } finally { await f.controller.close(f.event, { shareStopped: true }); }
  });
}

test('selection, missing compositor size, missing identity and blocked environments never start preparation', () => {
  const f = fixture();
  assert.deepEqual(readiness(f), unavailable('not-published'));
  for (const pixelSize of [null, { width: 0, height: 400 }, { width: 640, height: Infinity }, { width: 16385, height: 400 }]) {
    const invalid = fixture();
    publish(invalid, 'capture', pixelSize);
    assert.deepEqual(readiness(invalid), unavailable('invalid-compositor-size'));
    assert.equal(invalid.samples.length, 0);
  }
  for (const { options, reason } of [
    { options: { identity: false }, reason: 'missing-window-identity' },
    { options: { helpers: false }, reason: 'native-unavailable' },
    { options: { displays: [display(), display()] }, reason: 'unsupported-environment' },
    { options: { displays: [display(1.25)] }, reason: 'unsupported-environment' },
  ]) {
    const blocked = fixture(options);
    publish(blocked);
    assert.deepEqual(readiness(blocked), unavailable(reason));
    assert.equal(blocked.samples.length, 0);
  }
});

test('a display gate failure during preparation stops its observer and cannot be reversed by old samples', () => {
  const displays = [display()];
  const f = fixture({ displays }); publish(f);
  displays[0].scaleFactor = 1.25;
  f.samples[0](trustedSample);
  assert.deepEqual(readiness(f), unavailable('unsupported-environment'));
  assert.equal(f.watcherStops, 1);
  displays[0].scaleFactor = 1;
  f.samples[0](trustedSample); publish(f);
  assert.deepEqual(readiness(f), unavailable('unsupported-environment'));
});

test('one preparation deadline ignores hidden heartbeats, polling and repeated ready reports', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(); publish(f);
  for (const status of ['hidden', 'minimized', 'geometry-pending']) {
    f.advance(999); t.mock.timers.tick(999);
    f.samples[0]({ status });
    publish(f);
    assert.deepEqual(readiness(f), { ...unavailable('waiting-for-geometry'), preparing: true });
  }
  f.advance(3); t.mock.timers.tick(3);
  assert.equal(f.watcherStops, 1, 'deadline actively stops the watcher before polling');
  f.samples[0](trustedSample);
  publish(f);
  assert.equal(f.samples.length, 1);
  assert.deepEqual(readiness(f), unavailable('geometry-timeout'));
});

test('a sample that beats a delayed timer callback still cannot pass the elapsed deadline', () => {
  const f = fixture(); publish(f);
  f.advance(3000);
  f.samples[0](trustedSample);
  assert.deepEqual(readiness(f), unavailable('geometry-timeout'));
  assert.equal(f.watcherStops, 1);
});

test('restoring within the deadline allows trusted geometry with independent compositor size', () => {
  const f = fixture(); publish(f);
  f.samples[0]({ status: 'minimized' });
  f.advance(2999);
  publish(f, 'capture', { width: 1000, height: 800 });
  f.samples[0](trustedSample);
  assert.equal(f.samples.length, 1);
  assert.deepEqual(f.controller.state(f.event), { selected: true, available: true, active: false, preparing: false,
    drawingSpace: { id: 'capture', size: { width: 1000, height: 800 } } });
});

test('terminal samples, including a native watchdog timeout, stop preparation without leaking diagnostics', () => {
  for (const [sample, diagnostic, reason] of [
    [{ status: 'unavailable', reason: 'private-data' }, 'topmost', 'geometry-rejected'],
    [{ status: 'unavailable' }, 'adapter-timeout', 'geometry-timeout'],
    [{ status: 'closed' }, undefined, 'geometry-rejected'],
    [{ ...trustedSample, actualSize: { width: 0, height: 1 } }, undefined, 'geometry-rejected'],
  ]) {
    const f = fixture(); publish(f);
    f.samples[0](sample);
    if (diagnostic) f.diagnostics[0]?.(diagnostic);
    assert.equal(f.watcherStops, 1);
    f.samples[0](trustedSample); publish(f);
    assert.deepEqual(readiness(f), unavailable(reason));
    assert.equal(f.samples.length, 1);
  }
});

test('a synchronous observer refusal releases its watcher and cannot re-arm', () => {
  const f = fixture({ onWatch: callback => callback({ status: 'unavailable' }) });
  publish(f); publish(f);
  assert.equal(f.watcherStops, 1);
  assert.deepEqual(readiness(f), unavailable('geometry-rejected'));
});

test('explicit compositor failure is terminal and arbitrary renderer reasons are not exposed', () => {
  for (const [reason, expected] of [['compositor-failed', 'compositor-failed'], ['private-data', 'not-published']]) {
    const f = fixture(); publish(f);
    f.controller.windowShareReady(f.event, { captureId: 'capture', ready: false, reason });
    f.samples[0](trustedSample); publish(f);
    assert.deepEqual(readiness(f), unavailable(expected));
    assert.equal(f.watcherStops, 1);
  }
});

test('late geometry, reports and timers cannot revive a stopped or replaced capture', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(); publish(f);
  f.advance(2000); t.mock.timers.tick(2000);
  f.switchCapture('next');
  f.samples[0](trustedSample);
  publish(f);
  assert.deepEqual(readiness(f), unavailable('not-published'));
  publish(f, 'next');
  f.advance(1000); t.mock.timers.tick(1000);
  assert.deepEqual(readiness(f), { ...unavailable('waiting-for-geometry'), preparing: true });
  await f.controller.close(f.event, { shareStopped: true });
  f.samples[1](trustedSample); publish(f, 'next');
  assert.equal(f.controller.state(f.event).available, false);
  assert.equal(f.watcherStops, 2);
});

test('semantic single-window session requires trusted mapping and creates only a protected toolbar', async () => {
  const f = fixture();
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  assert.equal(f.controller.state(f.event).available, false);
  f.samples[0]({ status: 'visible', bounds: { x: 1, y: 2, width: 640, height: 400 }, actualSize: { width: 640, height: 400 } });
  assert.equal(f.controller.state(f.event).available, true);
  await f.controller.open(f.event);
  assert.equal(f.created.length, 1);
  assert.equal(f.created[0].contentProtected, true);
  assert.equal(f.created[0].options.parent, undefined);
  assert.equal(f.created[0].options.width, semanticToolbarWidth(8));
  assert.deepEqual((await f.handlers['jugglework:semantic-annotation:init']({ sender: f.created[0].webContents,
    senderFrame: f.created[0].webContents.mainFrame })).capabilities, { backend: 'windows-semantic', selected: true,
      tools: ['pointer', 'laser', 'pen', 'highlighter', 'ellipse', 'rectangle', 'arrow', 'eraser'], history: ['undo', 'clear'] });
});

test('toolbar rejects extra tool keys and accepts all three shape capabilities', async () => {
  const f = fixture(); f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 640, height: 400 } }); await f.controller.open(f.event);
  const toolbarEvent = { sender: f.created[0].webContents, senderFrame: f.created[0].webContents.mainFrame };
  const before = f.main.webContents.sent.length;
  f.listeners['jugglework:semantic-annotation:command'](toolbarEvent, { type: 'tool', tool: { tool: 'rectangle', color: '#ef4444', size: 4, extra: true } });
  assert.equal(f.main.webContents.sent.length, before);
  for (const tool of ['rectangle', 'ellipse', 'arrow']) f.listeners['jugglework:semantic-annotation:command'](toolbarEvent, { type: 'tool', tool: { tool, color: '#ef4444', size: 4 } });
  assert.equal(f.main.webContents.sent.filter(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'toolbar').length, 3);
});

test('readiness accepts a scaled capture independently from DWM and outer window sizes', () => {
  const f = fixture();
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 1280, height: 844 } });
  f.samples[0]({ status: 'visible', bounds: { x: 87, y: 80, width: 626, height: 413 }, actualSize: { width: 640, height: 420 } });
  assert.equal(f.controller.state(f.event).available, true);
  assert.deepEqual(f.controller.state(f.event).drawingSpace?.size, { width: 1280, height: 844 });
});

test('semantic open does not bind an authority prepared for an outdated compositor size', async () => {
  const f = fixture();
  const sample = { status: 'visible', bounds: { x: 87, y: 80, width: 626, height: 413 }, actualSize: { width: 640, height: 420 } };
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 1280, height: 844 } });
  f.samples[0](sample);
  const original = f.controller.state(f.event).drawingSpace;
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 422 } });
  await assert.rejects(f.controller.open(f.event, original), /标注尺寸或来源已改变/);
  assert.equal(f.controller.state(f.event).active, false);
  await f.controller.open(f.event, f.controller.state(f.event).drawingSpace);
  const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
  assert.deepEqual(opened.size, { width: 640, height: 422 });
});

test('old session writes and non-main senders are rejected while resize only closes annotation', async () => {
  const f = fixture();
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 640, height: 400 } });
  await f.controller.open(f.event);
  const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
  const key = { captureId: opened.captureId, annotationId: opened.annotationId, nativeSessionId: opened.nativeSessionId, generation: opened.generation };
  assert.deepEqual(await f.controller.write(f.event, { ...key, command: 'abort' }), { ok: true });
  assert.deepEqual(await f.controller.write(f.event, { ...key, generation: opened.generation - 1, command: 'abort' }), { ok: false, reason: 'stale-session' });
  await assert.rejects(f.controller.write({ sender: f.created[0].webContents, senderFrame: f.created[0].webContents.mainFrame }, { ...key, command: 'abort' }), /主窗口/);
  f.samples[1]({ status: 'visible', bounds: { x: 0, y: 0, width: 700, height: 400 }, actualSize: { width: 700, height: 400 } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(f.controller.state(f.event).active, false);
  assert.equal(f.controller.state(f.event).lastExitReason, 'resized');
  assert.equal(f.main.webContents.sent.some(([channel, value]) => channel === 'jugglework:meeting:window-annotation' && value.kind === 'closed' && value.reason === 'resized'), true);
  assert.equal(f.main.webContents.sent.some(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'closed' && value.reason === 'resized'), true);
});

test('unknown and minimized state hide the toolbar; helper exit fails closed', async () => {
  const f = fixture();
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 640, height: 400 } });
  await f.controller.open(f.event);
  f.nativeStates[0]({ state: 'unknown', epoch: 2, input: false, visible: false });
  assert.equal(f.created[0].visible, false);
  f.nativeStates[0]({ state: 'active', epoch: 3, input: true, visible: true });
  assert.equal(f.created[0].visible, true);
  f.nativeExits[0]('helper-exit');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(f.controller.state(f.event).active, false);
  assert.equal(f.controller.state(f.event).lastExitReason, 'tracking-lost');
});

test('apply-scene publishes compositor and history only after native ACK and rejects old revisions', async () => {
  const f = fixture();
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 654, height: 407 } }); await f.controller.open(f.event);
  const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
  const key = { captureId: opened.captureId, annotationId: opened.annotationId, nativeSessionId: opened.nativeSessionId, generation: opened.generation };
  const scene = { size: { width: 640, height: 400 }, elements: [{ type: 'stroke', id: 'one', color: '#ef4444', size: 4,
    highlight: false, points: [.1, .1, .2, .2] }], lasers: [] };
  const result = await f.controller.write(f.event, { ...key, command: 'apply-scene', sceneRevision: 1, scene, history: { canUndo: true, canClear: true } });
  assert.deepEqual(result, { ok: true }); assert.equal(f.nativeScenes.length, 1);
  assert.equal(f.main.webContents.sent.some(([channel, value]) => channel === 'jugglework:meeting:window-annotation' && value.kind === 'scene' && value.sceneRevision === 1), true);
  assert.deepEqual(await f.controller.write(f.event, { ...key, command: 'apply-scene', sceneRevision: 1, scene, history: { canUndo: true, canClear: true } }),
    { ok: false, reason: 'stale-scene-revision' });
});

test('eraser preview hides retained ids without history and commit ACK clears it authoritatively', async () => {
  const f = fixture(); f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 640, height: 400 } }); await f.controller.open(f.event);
  const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
  const key = { captureId: opened.captureId, annotationId: opened.annotationId, nativeSessionId: opened.nativeSessionId, generation: opened.generation };
  const element = { type: 'stroke', id: 'one', color: '#ef4444', size: 4, highlight: false, points: [.1, .1, .9, .1] };
  const full = { size: { width: 640, height: 400 }, elements: [element], lasers: [] }, empty = { ...full, elements: [] };
  await f.controller.write(f.event, { ...key, command: 'apply-scene', sceneRevision: 1, scene: full, history: { canUndo: true, canClear: true } });
  f.nativeStates[0]({ state: 'active', epoch: 3, input: true, visible: true });
  const historyMessages = f.created[0].webContents.sent.length;
  assert.deepEqual(await f.controller.write(f.event, { ...key, command: 'apply-preview', previewRevision: 1, epoch: 3, hiddenElementIds: ['one'], scene: empty }), { ok: true });
  assert.equal(f.created[0].webContents.sent.length, historyMessages);
  assert.equal(f.main.webContents.sent.some(([channel, value]) => channel === 'jugglework:meeting:window-annotation' && value.kind === 'scene' && value.committed === false && value.scene.elements.length === 0), true);
  await f.controller.write(f.event, { ...key, command: 'apply-scene', sceneRevision: 2, scene: empty, history: { canUndo: true, canClear: false } });
  assert.deepEqual(f.nativeScenes.at(-1), { elements: [] });
});

test('preview rejects duplicate ids, old revision/session/epoch and unknown restores committed compositor scene', async () => {
  const f = fixture(); f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 640, height: 400 } }); await f.controller.open(f.event);
  const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
  const key = { captureId: opened.captureId, annotationId: opened.annotationId, nativeSessionId: opened.nativeSessionId, generation: opened.generation };
  const scene = { size: { width: 640, height: 400 }, elements: [], lasers: [] };
  f.nativeStates[0]({ state: 'active', epoch: 4, input: true, visible: true });
  assert.deepEqual(await f.controller.write(f.event, { ...key, command: 'apply-preview', previewRevision: 1, epoch: 3, hiddenElementIds: [], scene }), { ok: false, reason: 'stale-preview' });
  assert.deepEqual(await f.controller.write(f.event, { ...key, command: 'apply-preview', previewRevision: 1, epoch: 4, hiddenElementIds: ['x', 'x'], scene }), { ok: false, reason: 'stale-preview' });
  assert.deepEqual(await f.controller.write(f.event, { ...key, generation: key.generation - 1, command: 'apply-preview', previewRevision: 1, epoch: 4, hiddenElementIds: [], scene }), { ok: false, reason: 'stale-session' });
  f.nativeStates[0]({ state: 'unknown', epoch: 5, input: false, visible: false });
  const events = f.main.webContents.sent.filter(([channel, value]) => channel === 'jugglework:meeting:window-annotation' && ['scene', 'geometry-pending'].includes(value.kind)).slice(-2).map(([, value]) => value.kind);
  assert.deepEqual(events, ['scene', 'geometry-pending']);
});

test('laser transient revisions are independent, bounded and publish only after native ACK', async () => {
  const f = fixture(); f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 640, height: 400 } }); await f.controller.open(f.event);
  const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
  const key = { captureId: opened.captureId, annotationId: opened.annotationId, nativeSessionId: opened.nativeSessionId, generation: opened.generation };
  f.nativeStates[0]({ state: 'active', epoch: 3, input: true, visible: true });
  const stroke = { type: 'stroke', id: 'laser_1', color: '#ef4444', size: 4, highlight: false, points: [.1, .2, .3, .4] };
  assert.deepEqual(await f.controller.write(f.event, { ...key, command: 'apply-lasers', laserRevision: 1, epoch: 3, lasers: [{ stroke, opacity: .5 }] }), { ok: true });
  assert.equal(f.nativeLasers.length, 1);
  assert.equal(f.main.webContents.sent.some(([channel, value]) => channel === 'jugglework:meeting:window-annotation' && value.laserRevision === 1 && value.scene.lasers[0].opacity === .5), true);
  assert.deepEqual(await f.controller.write(f.event, { ...key, command: 'apply-lasers', laserRevision: 1, epoch: 3, lasers: [] }), { ok: false, reason: 'stale-laser' });
  assert.deepEqual(await f.controller.write(f.event, { ...key, command: 'apply-lasers', laserRevision: 2, epoch: 2, lasers: [] }), { ok: false, reason: 'stale-laser' });
});

test('shape scene is exact, unique, bounded and retained by id through native ACK', async () => {
  const f = fixture(); f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 640, height: 400 } }); await f.controller.open(f.event);
  const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
  const key = { captureId: opened.captureId, annotationId: opened.annotationId, nativeSessionId: opened.nativeSessionId, generation: opened.generation };
  const shape = { type: 'shape', id: 'rectangle_1', kind: 'rectangle', color: '#3b82f6', size: 4, x1: .1, y1: .2, x2: .7, y2: .8 };
  const write = scene => f.controller.write(f.event, { ...key, command: 'apply-scene', sceneRevision: f.nativeScenes.length + 1,
    scene: { size: { width: 640, height: 400 }, elements: scene, lasers: [] }, history: { canUndo: true, canClear: true } });
  assert.deepEqual(await write([shape]), { ok: true });
  assert.deepEqual(f.nativeScenes[0], { elements: [shape] });
  assert.deepEqual(await write([shape, { ...shape }]), { ok: false, reason: 'invalid-scene' });
  assert.deepEqual(await write([{ ...shape, extra: true }]), { ok: false, reason: 'invalid-scene' });
  assert.deepEqual(await write([{ ...shape, x1: -0.01 }]), { ok: false, reason: 'invalid-scene' });
  assert.deepEqual(await write(Array.from({ length: 129 }, (_, index) => ({ ...shape, id: `shape_${index}` }))), { ok: false, reason: 'invalid-scene' });
});

test('native scene failure, toolbar close, toolbar crash and main renderer loss tear down the owned session', async () => {
  for (const failure of ['native', 'toolbar-close', 'toolbar-crash', 'main-gone']) {
    const f = fixture(); f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
    f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 654, height: 407 } }); await f.controller.open(f.event);
    if (failure === 'native') {
      f.native.setScene = async () => ({ ok: false, reason: 'injected' });
      const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
      await f.controller.write(f.event, { captureId: opened.captureId, annotationId: opened.annotationId, nativeSessionId: opened.nativeSessionId, generation: opened.generation, command: 'apply-scene', sceneRevision: 1,
        scene: { size: { width: 640, height: 400 }, elements: [], lasers: [] }, history: { canUndo: false, canClear: false } });
    } else if (failure === 'toolbar-close') f.created[0].emit('closed');
    else if (failure === 'toolbar-crash') f.created[0].webContents.emit('render-process-gone');
    else f.main.webContents.emit('render-process-gone');
    await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(f.controller.state(f.event).active, false, failure);
  }
});

test('share stop while readiness is opening cancels the watcher immediately', async () => {
  const f = fixture();
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  // The fixture watcher stop callback is replaced here to observe cancellation before any sample arrives.
  f.controller.windowShareReady(f.event, { captureId: 'capture', ready: false });
  await f.controller.close(f.event, { shareStopped: true });
  assert.equal(f.controller.state(f.event).available, false); assert.equal(f.watcherStops, 1);
});

test('a late native scene ACK cannot publish after teardown or into a replacement session', async () => {
  const f = fixture(); f.controller.windowShareReady(f.event, { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 } });
  f.samples[0]({ status: 'visible', bounds: { x: 0, y: 0, width: 640, height: 400 }, actualSize: { width: 654, height: 407 } }); await f.controller.open(f.event);
  const opened = f.main.webContents.sent.find(([channel, value]) => channel === 'jugglework:meeting:semantic-annotation' && value.kind === 'opened')[1];
  let resolveScene; f.native.setScene = () => new Promise(resolve => { resolveScene = resolve; });
  const pending = f.controller.write(f.event, { captureId: opened.captureId, annotationId: opened.annotationId, nativeSessionId: opened.nativeSessionId, generation: opened.generation, command: 'apply-scene', sceneRevision: 1,
    scene: { size: { width: 640, height: 400 }, elements: [], lasers: [] }, history: { canUndo: false, canClear: false } });
  await new Promise(resolve => setTimeout(resolve, 0));
  await f.controller.close(f.event); assert.equal(typeof resolveScene, 'function');
  /** @type {(value: {ok: boolean}) => void} */ (resolveScene)({ ok: true });
  assert.deepEqual(await pending, { ok: false, reason: 'stale-session' });
  assert.equal(f.main.webContents.sent.some(([channel, value]) => channel === 'jugglework:meeting:window-annotation' && value.kind === 'scene'), false);
});
