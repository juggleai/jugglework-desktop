import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createContext, runInContext } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import { createControlBar } from '../electron/windows-control-bar.mjs';

function fixture(load) {
  const calls = [], windows = [];
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      windows.push(this);
      this.options = options;
      this.output = {};
      this.activation = { isActive: true };
      this.handlers = {};
      const context = createContext({
        navigator: { userActivation: this.activation },
        document: {
          getElementById: id => ({ id, addEventListener: (type, fn) => {
            assert.equal(type, 'click');
            this.handlers[id] = fn;
          } }),
          querySelector: key => key === 'output' ? this.output : null,
        },
      });
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: fn => { this.open = fn; },
        getURL: () => this.url,
        executeJavaScriptInIsolatedWorld: async (world, [{ code }], gesture) => {
          assert.ok(world > 999);
          assert.equal(gesture, false);
          return runInContext(code, context);
        },
      });
    }
    click(id, overrides) { this.handlers[id]({ isTrusted: true, button: 0, ...overrides }); }
    loadURL(url) { this.url = url; return load?.(); }
    showInactive() { this.visible = true; }
    isVisible() { return this.visible; }
    isDestroyed() { return !!this.dead; }
    destroy() {
      this.dead = true;
      this.webContents.emit('destroyed');
      this.emit('closed');
    }
  }
  const workArea = { x: -1200, y: 28, width: 1200, height: 800 };
  const bar = createControlBar({ BrowserWindow, screen: { getPrimaryDisplay: () => ({ workArea }) },
    onPause: () => calls.push('pause'), onStop: () => calls.push('stop') });
  return { bar, calls, windows };
}

test('closed whitelist, non-activating edge placement, local resources and navigation guards', async () => {
  const { bar, windows, calls } = fixture();
  for (const app of ['<script>', 'notepad\n', 'secret.txt', 'constructor', null]) {
    await assert.rejects(bar.show(app, 4), /INVALID_INPUT/);
  }
  for (const n of [0, -1, 1.5, Infinity, '4']) await assert.rejects(bar.show('paint', n));
  assert.equal(windows.length, 0);
  await bar.show('Notepad', 4);
  const [w] = windows;
  const { webPreferences: prefs, ...opts } = w.options;
  assert.ok(w.visible && opts.alwaysOnTop && opts.skipTaskbar);
  for (const key of ['focusable', 'show', 'movable', 'resizable']) assert.equal(opts[key], false);
  assert.equal(opts.y, 28);
  assert.equal(opts.x + opts.width / 2, -600);
  assert.ok(opts.height <= 48);
  assert.ok(prefs.sandbox && prefs.contextIsolation && prefs.webSecurity);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.preload, undefined);
  assert.match(w.url, /^data:text\/html/);
  const html = decodeURIComponent(w.url);
  assert.match(html, /记事本.*0\/4/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<script|https?:|href=|src=/i);
  assert.equal(w.open({ url: 'https://example.org' }).action, 'deny');
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    let blocked = false;
    w.webContents.emit(event, { preventDefault() { blocked = true; } });
    assert.ok(blocked);
  }
  bar.close();
  assert.deepEqual(calls, []);
});

test('only trusted active primary clicks; takeover pauses and stop wins bursts', async () => {
  const { bar, windows, calls } = fixture();
  await bar.show('mspaint', 3);
  const [w] = windows;
  assert.match(decodeURIComponent(w.url), /画图/);
  w.webContents.emit('ipc-message', {}, 'stop');
  w.webContents.emit('page-title-updated', {}, 'pause');
  w.click('stop', { isTrusted: false });
  w.click('pause', { button: 2 });
  w.activation.isActive = false;
  w.click('take');
  await flush();
  assert.deepEqual(calls, []);
  w.activation.isActive = true;
  w.click('pause');
  await flush();
  w.click('take');
  w.click('stop');
  w.click('pause');
  await flush();
  assert.deepEqual(calls, ['pause', 'pause', 'stop']);
  assert.ok(w.dead);
});

test('coalesce verified progress, ignore stale sessions and late clicks', async () => {
  const { bar, windows, calls } = fixture();
  const ready = bar.show('paint', 8);
  bar.progress(1);
  await ready;
  await assert.rejects(bar.show('paint', 2), /BUSY/);
  const [w] = windows;
  assert.equal(w.output.textContent, '1/8');
  for (const n of [2, 4, 6, 3, 9, 7.5, '8', NaN]) bar.progress(n);
  await flush();
  assert.equal(w.output.textContent, '6/8');
  w.click('stop');
  bar.close();
  bar.close();
  await bar.show('paint', 1);
  w.webContents.emit('render-process-gone');
  assert.ok(!windows[1].dead);
  bar.close();
  assert.deepEqual(calls, []);
});

test('unexpected disappearance, crash or navigation stops once', async () => {
  for (const event of ['closed', 'hide', 'unresponsive', 'render-process-gone', 'destroyed', 'did-start-navigation']) {
    const { bar, windows, calls } = fixture();
    await bar.show('paint', 1);
    const [w] = windows;
    (w.listenerCount(event) ? w : w.webContents).emit(event);
    w.emit('closed');
    bar.close();
    assert.deepEqual(calls, ['stop'], event);
  }
});

test('timeout and explicit cancellation reject pending show, never resurrect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const cancel of [false, true]) {
    const gate = Promise.withResolvers();
    const { bar, windows, calls } = fixture(() => gate.promise);
    const rejected = assert.rejects(bar.show('paint', 1));
    if (cancel) bar.close();
    t.mock.timers.tick(5000);
    await rejected;
    gate.resolve();
    await flush();
    assert.ok(windows[0].dead && !windows[0].visible);
    assert.deepEqual(calls, cancel ? [] : ['stop']);
  }
});

test('stalled progress fails closed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bar, windows, calls } = fixture();
  await bar.show('paint', 2);
  windows[0].webContents.executeJavaScriptInIsolatedWorld = () => new Promise(() => {});
  bar.progress(1);
  t.mock.timers.tick(5000);
  assert.deepEqual(calls, ['stop']);
  assert.ok(windows[0].dead);
});
