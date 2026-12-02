import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeetingAnnotationRouter, reportMeetingWindowShareReady } from './meeting-annotation-router.mjs';

function backend(state) {
  const calls = [];
  return {
    calls,
    state: () => state,
    open: async () => calls.push('open'),
    close: async () => calls.push('close'),
    windowShareReady: () => calls.push('ready'),
    write: async () => calls.push('write'),
    collabStart: () => { calls.push('collabStart'); return { collabId: 'c' }; },
    collabScene: async () => { calls.push('collabScene'); return { ok: true }; },
  };
}

test('collaborative canvas commands always go to the legacy canvas backend', async () => {
  for (const selected of [true, false]) {
    const legacy = backend({ available: true }), semantic = backend({ selected, available: true });
    const router = createMeetingAnnotationRouter({ legacy, semantic });
    assert.deepEqual(router.collabStart({}), { collabId: 'c' });
    assert.deepEqual(await router.collabScene({}, {}), { ok: true });
    assert.deepEqual(legacy.calls, ['collabStart', 'collabScene']);
    assert.deepEqual(semantic.calls, []);
  }
});

test('selected semantic backend never falls back when unavailable', async () => {
  const legacy = backend({ available: true }), semantic = backend({ selected: true, available: false });
  const router = createMeetingAnnotationRouter({ legacy, semantic });
  assert.deepEqual(router.state({}), { selected: true, available: false });
  await router.open({});
  router.windowShareReady({}, {});
  await router.writeSemantic({}, {});
  assert.deepEqual(semantic.calls, ['open', 'ready', 'write']);
  assert.deepEqual(legacy.calls, []);
});

test('non-semantic shares preserve legacy routing and close cleans both backends', async () => {
  const legacy = backend({ available: true }), semantic = backend({ selected: false, available: false });
  const router = createMeetingAnnotationRouter({ legacy, semantic });
  assert.deepEqual(router.state({}), { available: true });
  await router.open({});
  router.windowShareReady({}, {});
  await router.close({}, {});
  assert.deepEqual(legacy.calls, ['open', 'ready', 'close']);
  assert.deepEqual(semantic.calls, ['ready', 'close']);
});

test('composition failure reaches only semantic; regular publication still drives foreground activation', () => {
  const legacy = backend({ available: true }), semantic = backend({ selected: false });
  const router = createMeetingAnnotationRouter({ legacy, semantic });
  const activation = [];
  const picker = { windowShareReady: (_event, input) => activation.push(input) };
  const report = input => reportMeetingWindowShareReady({}, input, router, picker);
  report({ captureId: 'capture', ready: false, reason: 'compositor-failed' });
  assert.deepEqual(semantic.calls, ['ready']);
  assert.deepEqual(legacy.calls, []);
  assert.deepEqual(activation, []);
  const published = { captureId: 'capture', ready: true };
  report(published);
  assert.deepEqual(legacy.calls, ['ready']);
  assert.deepEqual(activation, [published]);
});

test('a resize acknowledgement never drives the picker or legacy, including after a source change', () => {
  for (const selected of [true, false]) {
    const legacy = backend({ available: true }), semantic = backend({ selected });
    const resize = { captureId: 'capture', ready: true, pixelSize: { width: 640, height: 400 }, resizeAnnotationId: 'old-ink' };
    const delivered = [], activation = [];
    semantic.windowShareReady = (_event, input) => delivered.push(input);
    const router = createMeetingAnnotationRouter({ legacy, semantic });
    const picker = { windowShareReady: (_event, input) => activation.push(input) };
    reportMeetingWindowShareReady({}, resize, router, picker);
    assert.deepEqual(delivered, [resize]);
    assert.deepEqual(legacy.calls, []);
    assert.deepEqual(activation, []);
  }
});

test('share stop clears both sources before asynchronous native cleanup finishes', async () => {
  const legacy = backend({ available: true }), semantic = backend({ selected: true });
  let finish = () => {};
  semantic.close = () => new Promise(resolve => { finish = () => resolve(undefined); });
  const closing = createMeetingAnnotationRouter({ legacy, semantic }).close({}, { shareStopped: true });
  assert.deepEqual(legacy.calls, ['close']);
  finish();
  await closing;
});
