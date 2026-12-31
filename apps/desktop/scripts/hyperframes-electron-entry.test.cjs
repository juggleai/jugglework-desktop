'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { main } = require('./hyperframes-electron-entry.cjs');

const html = '<div data-width="320" data-height="180" data-duration="1">你好</div>';
const packet = Buffer.from(JSON.stringify({ protocol: 1, html }));
const mockOutput = Buffer.from('000000106674797069736f6d00000000000000086d6f6f76000000096d64617401', 'hex');
const deny = code => { throw Object.assign(new Error(code), { code }); };

function fixture(mode = '--render') {
  const calls = [], output = [];
  const pid = process.pid + 1;
  const app = Object.assign(new EventEmitter(), {
    commandLine: { hasSwitch: () => false },
    isReady: () => calls.includes('ready'),
    enableSandbox() { calls.push('sandbox'); },
    setActivationPolicy(policy) { assert.equal(policy, 'accessory'); assert.ok(this.isReady()); },
    async whenReady() { calls.push('ready'); },
    getAppMetrics: () => [{ pid, type: 'Tab', sandboxed: true }],
  });
  const io = {
    argv: ['hf', mode], resourcesPath: '/mock/Resources',
    env: { HF_FILE: '/outside/control', HF_PORT: '51234', FFMPEG: '/wrong' },
    stdin: Readable.from(mode !== '--preflight' ? [packet] : []),
    stdout: Object.assign(new EventEmitter(), {
      write(bytes, cb) { calls.push('write'); output.push(bytes); setImmediate(cb); },
    }),
  };
  const ses = {
    isPersistent: () => false, getPreloadScripts: () => [],
    async fetch(url) { calls.push(url); throw new Error('net::ERR_NETWORK_ACCESS_DENIED'); },
  };
  let frame = 0;
  const wc = {
    getOSProcessId: () => pid, isCrashed: () => false, isDestroyed: () => false,
    async loadURL(url) { assert.match(url, /^data:text\/html,/); calls.push('probe'); },
    async executeJavaScript() { return true; },
    async capturePage() {
      calls.push('frame');
      const pixel = frame++ === 0 ? [0, 0, 255, 255] : [255, 0, 0, 255];
      return { isEmpty: () => false, getSize: () => ({ width: 64, height: 64 }),
        toBitmap: () => Buffer.alloc(64 * 64 * 4, Buffer.from(pixel)) };
    },
  };
  const electron = { app, session: { fromPartition: () => ses },
    BrowserWindow: class {
      constructor({ webPreferences: prefs }) {
        assert.ok(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration && !prefs.preload);
        this.webContents = wc;
      }
      isDestroyed() { return false; }
      destroy() { calls.push('destroy'); }
    } };
  const deps = {
    async open(path) { calls.push(path); deny('EPERM'); },
    async loopback(port) { calls.push(port); deny('EACCES'); },
    async renderOnce(source, host) {
      calls.push('render');
      assert.equal(source, html);
      assert.equal(host.electron, electron);
      assert.equal(host.ffmpeg, '/mock/Resources/bin/ffmpeg');
      assert.equal(host.verifyIsolation(), true);
      return mockOutput;
    },
  };
  return { run: () => main(electron, io, deps), app, wc, ses, deps, io, calls, output };
}

for (const mode of ['--preflight', '--render', '--preview']) {
  test(`${mode}: checks precede the only stdout write`, async () => {
    const f = fixture(mode);
    const preview = Buffer.from(JSON.stringify({ width: 320, height: 180, duration: 1, fps: 12, frames: Array(12).fill('/9j/2Q==') }));
    if (mode === '--preview') {
      f.io.argv.push('--js-flags=--jitless');
      f.app.commandLine = { hasSwitch: key => key === 'js-flags', getSwitchValue: () => '--jitless' };
      f.deps.renderOnce = async (source, host) => {
        assert.equal(source, html);
        assert.ok(host.preview && host.verifyIsolation() && !('ffmpeg' in host));
        f.calls.push('preview');
        return preview;
      };
    }
    const job = f.run();
    assert.deepEqual(f.calls, ['sandbox', 'ready']);
    await job;
    assert.deepEqual(f.calls, ['sandbox', 'ready', '/outside/control', 51234,
      'http://127.0.0.1:51234/browser', 'probe', 'frame', 'frame', 'destroy',
      ...(mode === '--preflight' ? [] : [mode.slice(2)]), 'write']);
    assert.deepEqual(f.output, [mode === '--preview' ? preview : mode === '--render' ? mockOutput : Buffer.from(
      '{"protocol":1,"engine":"shared-electron","appSandbox":true,"rendererSandbox":true,"externalFile":"denied","loopback":"denied","network":"none","frameCapture":true}')]);
  });

  test(`${mode}: no output or render for unsafe configuration, inconclusive probes or crash`, async () => {
    for (const change of [
      f => { delete f.io.env.HF_FILE; }, f => { f.io.env.HF_FILE = 'relative'; },
      f => { delete f.io.env.HF_PORT; }, f => { f.io.env.HF_PORT = '65536'; },
      f => { f.io.argv.push('--disable-web-security'); },
      f => { f.app.commandLine.hasSwitch = key => key === 'no-sandbox'; },
      f => { f.app.isReady = () => true; },
      f => { f.deps.open = async () => ({ close: async () => deny('EPERM') }); },
      f => { f.deps.open = async () => deny('ENOENT'); },
      f => { f.deps.loopback = async () => {}; },
      f => { f.deps.loopback = async () => deny('ECONNREFUSED'); },
      f => { f.ses.fetch = async () => ({ status: 403 }); },
      ...['net::ERR_FAILED', 'net::ERR_ACCESS_DENIED extra', 'ERR_NETWORK_ACCESS_DENIED'].map(message =>
        f => { f.ses.fetch = async () => { throw new Error(message); }; }),
      f => { f.ses.fetch = async () => { f.app.emit('child-process-gone'); throw new Error('net::ERR_ACCESS_DENIED'); }; },
      f => { f.wc.loadURL = async () => { f.app.emit('render-process-gone'); }; },
      f => { f.wc.isCrashed = () => true; },
      f => { f.wc.executeJavaScript = async () => false; },
      f => { f.app.getAppMetrics = () => [{ pid: process.pid + 2, type: 'Tab', sandboxed: true }]; },
      f => { f.app.getAppMetrics = () => [{ pid: process.pid + 1, type: 'Tab', sandboxed: false }]; },
      f => {
        const capture = f.wc.capturePage;
        f.wc.capturePage = async () => {
          const image = await capture();
          const pixels = image.toBitmap();
          pixels[pixels.length - 1] = 0;
          return { ...image, toBitmap: () => pixels };
        };
      },
    ]) {
      const f = fixture(mode);
      change(f);
      await assert.rejects(f.run(), String(change));
      assert.deepEqual(f.output, []);
      assert.ok(!f.calls.includes('render'));
    }
  });
}

test('rejects extra stdin, invalid UTF-8, duplicate keys, malformed packets and overflow across chunks', async () => {
  for (const [mode, chunks] of [['--preflight', [packet]], ['--other', []],
    ['--render', [packet, Buffer.alloc(65537 - packet.length, 32)]],
    ['--render', [Buffer.from('{"protocol":1,"html":"'), Buffer.from([255]), Buffer.from('"}')]],
    ...['', '{}', '{"protocol":1,"html":"a","html":"b"}', '{"protocol":1,"html":false}',
      '{"protocol":1,"html":"x","path":"x"}', '{"protocol":2,"html":"x"}',
      '{"protocol":1,"html":"\\u0000"}', '{"protocol":1,"html":"x"}{}'].map(s => ['--render', [Buffer.from(s)]])]) {
    const f = fixture(mode);
    f.io.stdin = Readable.from(chunks);
    await assert.rejects(f.run());
    assert.deepEqual(f.output, []);
    assert.ok(!f.calls.includes('probe'));
  }
});

test('64 KiB inclusive, accepts exact Chromium access denial', async () => {
  const f = fixture();
  f.io.stdin = Readable.from([packet, Buffer.alloc(65536 - packet.length, 32)]);
  f.ses.fetch = async () => { throw new Error('net::ERR_ACCESS_DENIED'); };
  await f.run();
  assert.deepEqual(f.output, [mockOutput]);
});

test('failed encoder, bad output or late child crash suppresses stdout', async () => {
  for (const render of [() => deny('EPIPE'), () => Buffer.from('not media'), f => {
    setImmediate(() => f.app.emit('child-process-gone'));
    return mockOutput;
  }]) {
    const f = fixture();
    f.deps.renderOnce = async () => render(f);
    await assert.rejects(f.run());
    assert.deepEqual(f.output, []);
  }
});
