'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getEventListeners } = require('node:events');
const { captureFrames } = require('./hyperframes-electron-frames.cjs');

const options = { width: 4, height: 2, duration: 1 / 24, writeFrame() {} };
const pixels = Buffer.from(Array(8).fill([12, 34, 56, 255]).flat());
const image = {
  isEmpty: () => false,
  getSize: () => ({ width: 4, height: 2 }),
  toBitmap(opts) { assert.deepEqual(opts, { scaleFactor: 1 }); return pixels; },
};

// Execute only the module's trusted script against synthetic DOM objects.
function page(window = { __hf: { seek() {} } }, document = {}) {
  let paints = 0;
  const context = vm.createContext({
    window, document: { querySelector: () => null, getAnimations: () => [], ...document },
    requestAnimationFrame(fn) { paints++; queueMicrotask(fn); },
  });
  return {
    executeJavaScript: code => vm.runInContext(code, context),
    capturePage(rect, opts) {
      assert.equal(rect, undefined);
      assert.deepEqual(opts, { stayHidden: true });
      assert.equal(paints, 2);
      paints = 0;
      return image;
    },
  };
}

test('bridge seeks in seconds, waits for completion and sink before advancing', async () => {
  const times = [];
  let done = 0, written = 0;
  const wc = page({
    __hf: { seek(t) { assert.equal(written, times.length); times.push(t); } },
    async __hfWaitForSeekCompletion() { await new Promise(setImmediate); done++; },
    __timelines: { child: { seek: assert.fail } },
  });
  const count = await captureFrames(wc, { ...options, duration: 1,
    async writeFrame(buffer, i) {
      assert.equal(done, i + 1);
      assert.deepEqual(buffer, pixels);
      await new Promise(setImmediate);
      assert.equal(i, written++);
    },
  });
  assert.equal(count, 24);
  assert.equal(written, 24);
  assert.deepEqual(times, Array.from({ length: 24 }, (_, i) => i / 24));
});

test('raw GSAP seeks only the registered composition root', async () => {
  const calls = [];
  const root = { pause() { calls.push('pause'); }, seek(t) { calls.push(t); return this; }, then: assert.fail };
  const wc = page({ __timelines: { child: {}, main: root } }, {
    querySelector: s => s === '[data-composition-id]' ? { getAttribute: () => 'main' } : null,
  });
  await captureFrames(wc, { ...options, duration: 2 / 24 });
  assert.deepEqual(calls, ['pause', 0, 'pause', 1 / 24]);
});

test('CSS clocks pause and sample milliseconds including a partial final frame', async () => {
  const clocks = [{ pause() { this.paused = true; } }, { pause() { this.paused = true; } }];
  const times = [];
  await captureFrames(page({}, { getAnimations: () => clocks }), { ...options, duration: 0.1,
    writeFrame() { times.push(clocks.map(c => c.paused && c.currentTime)); },
  });
  assert.deepEqual(times, [0, 1, 2].map(i => Array(2).fill(i / 24 * 1000)));
});

test('Retina physical 2x is resized; empty, wrong shape and wrong byte counts fail closed', async () => {
  const retina = { ...image, getSize: () => ({ width: 8, height: 4 }),
    resize({ width, height }) { assert.deepEqual([width, height], [4, 2]); return image; },
    toBitmap: assert.fail,
  };
  const wc = page();
  wc.capturePage = () => retina;
  assert.equal(await captureFrames(wc, options), 1);
  for (const overrides of [{ isEmpty: () => true }, { getSize: () => ({ width: 2, height: 4 }) },
    { toBitmap: () => Buffer.alloc(128) }, { toBitmap: () => Buffer.alloc(31) }]) {
    wc.capturePage = () => ({ ...image, ...overrides });
    await assert.rejects(captureFrames(wc, { ...options, writeFrame: assert.fail }), /capture|BGRA/);
  }
});

test('invalid input never reaches the page', async () => {
  const wc = { executeJavaScript: assert.fail, capturePage: assert.fail };
  for (const bad of [{ width: 0 }, { height: 3 }, { width: 2.5 }, { height: 1282 },
    { width: 1280, height: 722 }, { duration: NaN }, { duration: Infinity }, { duration: 10.01 },
    { duration: 0.04 }, { duration: '1);alert(1)' }, { signal: {} }, { writeFrame: null }]) {
    await assert.rejects(captureFrames(wc, { ...options, ...bad }), /Invalid/);
  }
});

test('unsupported page and sink errors stop capture', async () => {
  await assert.rejects(captureFrames(page({}), options), /No seekable/);
  await assert.rejects(captureFrames(page({}, { querySelector: () => ({}) }), options), /media/);
  let seeks = 0;
  const wc = page({ __hf: { seek() { seeks++; } } });
  await assert.rejects(captureFrames(wc, { ...options, duration: 10,
    async writeFrame() { throw new Error('sink failed'); },
  }), /sink failed/);
  assert.equal(seeks, 1);
});

for (const at of ['before', 'seek', 'capture', 'write']) {
  test(`abort ${at} stops even a pending operation and removes listeners`, async () => {
    const controller = new AbortController();
    const { signal } = controller;
    const calls = [];
    function run(stage, result) {
      calls.push(stage);
      if (stage !== at) return result;
      queueMicrotask(() => controller.abort());
      return new Promise(() => {});
    }
    if (at === 'before') controller.abort();
    const wc = { executeJavaScript: () => run('seek', true), capturePage: () => run('capture', image) };
    await assert.rejects(captureFrames(wc, { ...options, signal, writeFrame: () => run('write') }),
      { name: 'AbortError' });
    assert.deepEqual(calls, ['seek', 'capture', 'write'].slice(0, ['before', 'seek', 'capture', 'write'].indexOf(at)));
    assert.equal(getEventListeners(signal, 'abort').length, 0);
  });
}
