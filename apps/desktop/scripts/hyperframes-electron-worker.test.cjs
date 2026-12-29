'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const html = `<style>@keyframes fade{to{opacity:0}}</style>
  <div data-duration='1.5' data-height=180 data-width="320" style="animation:fade 1s"></div>`;

function fixture() {
  // Each fixture represents a new disposable main process.
  delete require.cache[require.resolve('./hyperframes-electron-worker.cjs')];
  const { renderOnce } = require('./hyperframes-electron-worker.cjs');
  const state = { renderOnce, destroyed: 0 };
  const ses = Object.assign(new EventEmitter(), {
    isPersistent: () => false, getPreloadScripts: () => [],
    setPermissionCheckHandler(fn) { state.check = fn; },
    setPermissionRequestHandler(fn) { state.request = fn; },
    setDevicePermissionHandler(fn) { state.device = fn; },
    webRequest: { onBeforeRequest(fn) { state.filter = fn; } },
  });
  const wc = Object.assign(new EventEmitter(), {
    getOSProcessId: () => process.pid + 1, isDestroyed: () => false, isCrashed: () => false,
    executeJavaScript: async () => true,
    setWindowOpenHandler(fn) { state.open = fn; },
    getURL: () => state.url,
    async loadURL(url) { state.url = url; await state.loading?.(); },
  });
  const electron = {
    app: { isReady: () => true,
      getAppMetrics: () => [{ type: 'Tab', pid: process.pid + 1, sandboxed: true }] },
    session: { fromPartition(name, opts) {
      assert.doesNotMatch(name, /^persist:/);
      assert.equal(opts.cache, false);
      return ses;
    } },
    BrowserWindow: class {
      constructor(opts) { state.opts = opts; this.webContents = wc; }
      isDestroyed() { return false; }
      destroy() { state.destroyed++; }
    },
  };
  const host = {
    verifyIsolation: () => true, electron, ffmpeg: '/mock/ffmpeg',
    async capture(contents, options) {
      assert.equal(contents, wc);
      state.captured = options;
      await options.writeFrame('mock', 0);
    },
    async encode(options) {
      state.encoded = options;
      await options.capture((...args) => { state.write = args; });
      return Buffer.from('mock');
    },
  };
  return Object.assign(state, { host, ses, wc });
}

test('preview seeks alternate ticks at original layout size, scales inside worker, skips encoder', async () => {
  const f = fixture(), ticks = [];
  delete f.host.capture;
  delete f.host.ffmpeg;
  f.host.preview = true;
  f.wc.executeJavaScript = async script => {
    const tick = /\)\((\d+)\)$/.exec(script);
    if (tick) ticks.push(Number(tick[1]));
    return true;
  };
  f.wc.capturePage = async () => ({ isEmpty: () => false, getSize: () => ({ width: 1280, height: 720 }),
    toBitmap: () => Buffer.alloc(1280 * 720 * 4) });
  const marker = Buffer.of(255,216,255,0,255,217);
  f.host.electron.nativeImage = { createFromBitmap: () => ({ resize({ width, height }) {
    assert.deepEqual([width, height], [640, 360]);
    return { toJPEG: () => marker };
  } }) };
  const result = await f.renderOnce(html.replace('320','1280').replace('180','720').replace('1.5','0.17')
    .replace('<style>', '<style>/* scene */') + '<!-- background --><svg preserveAspectRatio="none" data-no-timeline></svg>', f.host);
  assert.deepEqual(ticks, [0, 2, 4]);
  assert.deepEqual(JSON.parse(result), { width: 640, height: 360, duration: 0.17, fps: 12,
    frames: Array(3).fill(marker.toString('base64')) });
  assert.equal(f.encoded, undefined);
  assert.equal(f.destroyed, 1);
});

test('allow only same-document clipping with a unique clipPath target', async () => {
  const svg = `<svg><defs><clipPath id="shape"><circle r="3"/></clipPath></defs><g clip-path="url(#shape)"></g></svg>`;
  const ok = fixture();
  await ok.renderOnce(html + svg, ok.host);
  for (const bad of ['https://example.com/a.svg#shape','file:///tmp/a.svg#shape','#missing','data:text/plain,x','//example.com/#shape']) {
    const f = fixture();
    await assert.rejects(f.renderOnce(html + svg.replace('#shape', bad), f.host), /Unsupported|Invalid clip|Missing clip/);
  }
});

test('SVG groups can repeat local geometry with rounded strokes, not external or recursive references', async () => {
  const svg = `<svg><defs><g id="grass" stroke-linecap="round" stroke-linejoin="round"><path d="M0 0L2 5"/></g></defs>
    <use href="#grass" x="12"/><use href="#grass" x="40"/></svg>`;
  const ok = fixture();
  await ok.renderOnce(html + svg, ok.host);
  for (const input of ['#missing', 'other.svg#grass', '//example.com/#grass', 'file:///tmp/a', 'data:,x', 'https://example.com']
    .map(ref => svg.replace('#grass', ref)).concat([
      svg.replace('<path', '<use href="#grass"/><path'), svg.replace('<path', '<path href="#grass"'),
      svg.replace('href=', 'xlink:href='), svg.replace('href=', 'href="#grass" href='),
      '<svg><use id="x" href="#x"/></svg>',
    ])) {
    const f = fixture();
    await assert.rejects(f.renderOnce(html + input, f.host));
    assert.equal(f.opts, undefined);
  }
});

test('preview rejects truncated capture and oversized base64 before returning output', async () => {
  for (const large of [false, true]) {
    const f = fixture();
    f.host.preview = true;
    const marker = Buffer.concat([Buffer.of(255,216,255), Buffer.alloc(large ? 1024*1024 : 0), Buffer.of(255,217)]);
    f.host.electron.nativeImage = { createFromBitmap: () => ({ toJPEG: () => marker }) };
    f.host.capture = async (_, { writeFrame }) => {
      for (let i = 0; i < 17; i++) writeFrame(null, i);
      return 17;
    };
    await assert.rejects(f.renderOnce(html, f.host), large ? /too large/ : /count/);
    assert.equal(f.destroyed, 1);
  }
});

test('requires synchronous host authorization before Electron and consumes the attempt', async () => {
  for (const verifyIsolation of [undefined, false, () => false, () => 1, async () => true]) {
    const f = fixture();
    await assert.rejects(f.renderOnce(html, { ...f.host, verifyIsolation }), /authorization/);
    await assert.rejects(f.renderOnce(html, f.host), /Single use/);
    assert.equal(f.opts, undefined);
  }
});

test('rejects ambiguous metadata, unsupported budgets and assets before creating a window', async () => {
  for (const input of ['', html + html, html.replace('320', '321'), html.replace('320', '1282'),
    html.replace('180', '722'), html.replace('1.5', '0.04'), html.replace('1.5', '11'),
    html.replace('1.5', '1s'), html.replace('data-width', 'data-width=320 data-width'),
    `<style>${html}</style>`, ...['<img src="a.png">', '<script src="x"></script>', '<video>',
      '<iframe>', '<link href="//example.invalid">', '<div onclick="x()">', '<svg><use href="x"/>',
      '<style>@import "x"</style>', '<style>a{background:url(x)}</style>',
      '<style>a{background:image-set("x" 1x)}</style>'].map(x => html + x)]) {
    const f = fixture();
    await assert.rejects(f.renderOnce(input, f.host));
    assert.equal(f.opts, undefined);
  }
});

test('one hidden sandbox, inline CSP, denied permissions, ordered capture into encoder', async () => {
  const f = fixture();
  const job = f.renderOnce(html, f.host);
  await assert.rejects(f.renderOnce(html, f.host), /Single use/);
  assert.deepEqual(await job, Buffer.from('mock'));
  assert.equal(f.opts.show, false);
  const prefs = f.opts.webPreferences;
  assert.equal(prefs.session, f.ses);
  assert.equal('preload' in prefs, false);
  assert.ok(prefs.sandbox && prefs.contextIsolation && prefs.webSecurity && prefs.offscreen);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(f.open().action, 'deny');
  assert.equal(f.check(), false);
  assert.equal(f.device(), false);
  let permission;
  f.request(null, 'camera', value => { permission = value; });
  assert.equal(permission, false);
  assert.match(Buffer.from(f.url.split(',')[1], 'base64').toString(), /default-src 'none'.*<style>/);
  for (const opts of [f.encoded, f.captured]) {
    assert.deepEqual([opts.width, opts.height, opts.duration], [320, 180, 1.5]);
  }
  assert.equal(f.encoded.signal, f.captured.signal);
  assert.deepEqual(f.write, ['mock', 0]);
  assert.equal(f.destroyed, 1);
});

test('worker needs a ready host and verifies the actual content renderer before encoding', async () => {
  const f = fixture();
  f.host.electron.app.isReady = () => false;
  await assert.rejects(f.renderOnce(html, f.host), /not ready/);
  assert.equal(f.opts, undefined);
  const g = fixture();
  g.host.electron.app.getAppMetrics = () => [];
  await assert.rejects(g.renderOnce(html, g.host), /sandbox/);
  assert.equal(g.encoded, undefined);
  assert.equal(g.destroyed, 1);
});

test('preloaded session fails closed', async () => {
  const f = fixture();
  f.ses.getPreloadScripts = () => [{}];
  await assert.rejects(f.renderOnce(html, f.host), /Unsafe session/);
  assert.equal(f.opts, undefined);
});

test('requests, downloads and navigation terminate loading', async () => {
  for (const event of ['network', 'will-download', 'will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    const f = fixture();
    let prevented = false;
    f.loading = () => {
      if (event === 'network') {
        f.filter({ url: 'https://example.invalid/', resourceType: 'mainFrame' }, r => { prevented = r.cancel; });
      } else {
        const target = event === 'will-download' ? f.ses : f.wc;
        target.emit(event, { preventDefault() { prevented = true; } });
      }
    };
    await assert.rejects(f.renderOnce(html, f.host), /Blocked/);
    assert.equal(prevented, true);
    assert.equal(f.encoded, undefined);
    assert.equal(f.destroyed, 1);
  }
});

test('timeout destroys a stalled window and late load cannot start encoding', async () => {
  const f = fixture();
  let finish;
  f.loading = () => new Promise(resolve => { finish = resolve; });
  await assert.rejects(f.renderOnce(html, { ...f.host, timeoutMs: 10 }), /timed out/);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.encoded, undefined);
  assert.equal(f.destroyed, 1);
});

test('cancellation reaches stalled encoder; capture failure also destroys window', async () => {
  const f = fixture();
  const controller = new AbortController();
  let received;
  f.host.encode = ({ signal }) => {
    received = signal;
    controller.abort(new Error('cancelled'));
    return new Promise(() => {});
  };
  await assert.rejects(f.renderOnce(html, { ...f.host, signal: controller.signal }), /cancelled/);
  assert.ok(received.aborted);
  assert.equal(f.destroyed, 1);
  const g = fixture();
  g.host.capture = async () => { throw new Error('capture failed'); };
  await assert.rejects(g.renderOnce(html, g.host), /capture failed/);
  assert.equal(g.destroyed, 1);
});

test('local SVG gradient paints in CSS and shapes require a unique inline gradient', async () => {
  const art = '<style>.stroke{stroke:url(#sg)}</style><svg><defs><linearGradient id="sg" x1="0" x2="1"><stop offset=".55" stop-color="#7fb2ff"/></linearGradient></defs><path fill="url(#sg)"/></svg>';
  const ok = fixture();
  await ok.renderOnce(html + art, ok.host);
  for (const bad of [art.replace('#sg', '#missing'), art.replace('#sg','//host/paint'), art.replace('id="sg"', 'href="#sg"'),
    art.replaceAll('linearGradient', 'g'), art + art, art.replace('stroke:', 'background:')]) {
    const f = fixture();
    await assert.rejects(f.renderOnce(html + bad, f.host));
  }
});
