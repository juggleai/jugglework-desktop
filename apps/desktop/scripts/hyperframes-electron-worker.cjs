'use strict';

const { randomUUID } = require('node:crypto');
const { isAbsolute } = require('node:path');
const { captureFrames } = require('./hyperframes-electron-frames.cjs');

// Deliberately small inline HTML/CSS subset. Reject ambiguous markup rather
// than trying to sanitize arbitrary HTML. CSP and session controls stay on.
function inspect(html) {
  if (typeof html !== 'string' || Buffer.byteLength(html) > 1024 * 1024 ||
      /[\0\\]|\/\*|@(?:import|font-face)|(?:url|(?:-webkit-)?image-set|image|src|paint)\s*\(|(?:https?|file|blob|data):/i.test(html)) {
    throw new Error('Unsupported HTML or asset');
  }
  const tag = /<(\/?)(html|head|body|title|style|main|section|article|header|footer|div|span|p|h[1-6]|b|i|strong|em|small|br|ul|ol|li|svg|g|path|circle|rect|line|polygon|ellipse|text)\b/iy;
  const attr = /\s+([a-z][\w-]*)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'|(\d+(?:\.\d+)?))/iy;
  const end = /\s*\/?>/y;
  let spec;
  let pos = 0;
  while ((pos = html.indexOf('<', pos)) !== -1) {
    const special = /<!doctype\s+html\s*>|<meta\s+charset\s*=\s*(?:"utf-8"|'utf-8'|utf-8)\s*\/?>/iy;
    special.lastIndex = pos;
    if (special.test(html)) { pos = special.lastIndex; continue; }
    tag.lastIndex = pos;
    const match = tag.exec(html);
    if (!match) throw new Error('Unsupported tag or asset');
    pos = tag.lastIndex;
    const attrs = Object.create(null);
    for (;;) {
      end.lastIndex = pos;
      if (end.test(html)) { pos = end.lastIndex; break; }
      attr.lastIndex = pos;
      const a = attr.exec(html);
      if (!a || match[1]) throw new Error('Invalid markup');
      const name = a[1].toLowerCase();
      const value = a[2] ?? a[3] ?? a[4];
      if (name in attrs || value.includes('&') ||
          !/^(?:id|class|style|lang|dir|role|aria-[\w-]+|data-[\w-]+|viewbox|width|height|d|fill|stroke|stroke-width|transform|opacity|points|[xy][12]?|c[xy]|r[xy]?)$/.test(name)) {
        throw new Error('Unsupported attribute or asset');
      }
      attrs[name] = value;
      pos = attr.lastIndex;
    }
    if (!match[1] && /^(style|title)$/i.test(match[2])) {
      const close = html.indexOf('<', pos);
      if (close < 0 || !html.slice(close, close + 8).toLowerCase().startsWith(`</${match[2].toLowerCase()}>`)) {
        throw new Error('Invalid raw text');
      }
    }
    const w = attrs['data-width'], h = attrs['data-height'], t = attrs['data-duration'];
    if (w === undefined && h === undefined) continue;
    const width = Number(w), height = Number(h), duration = Number(t);
    if (spec || !/^\d+$/.test(w) || !/^\d+$/.test(h) || !/^\d+(?:\.\d+)?$/.test(t) ||
        width < 2 || width > 1280 || width % 2 || height < 2 || height > 720 || height % 2 ||
        duration < 1 / 24 || duration > 10) throw new RangeError('Invalid composition');
    spec = { width, height, duration };
  }
  if (!spec) throw new Error('Missing composition');
  return spec;
}

async function verifyRenderer(app, wc) {
  const pid = wc.getOSProcessId();
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid ||
      await wc.executeJavaScript('typeof require === "undefined" && typeof process === "undefined" && typeof Buffer === "undefined"') !== true ||
      wc.isDestroyed() || wc.isCrashed() || wc.getOSProcessId() !== pid ||
      !app.getAppMetrics().some(m => m.type === 'Tab' && m.pid === pid && m.sandboxed === true)) {
    throw new Error('Unverified renderer sandbox');
  }
}

async function previewFrames(wc, spec, signal, capture, nativeImage) {
  const width = Math.min(640, spec.width);
  const height = Math.round(spec.height * width / spec.width);
  const { duration } = spec;
  const fps = 12, frames = [];
  const result = { width, height, duration, fps, frames };
  let size = Buffer.byteLength(JSON.stringify(result));
  const count = await capture(wc, { ...spec, signal, fps, writeFrame(bitmap, index) {
    if (index !== frames.length || index / fps >= duration) throw new Error('Unexpected preview index');
    let image = nativeImage.createFromBitmap(bitmap, { width: spec.width, height: spec.height });
    if (width !== spec.width) image = image.resize({ width, height, quality: 'good' });
    const jpeg = image.toJPEG(75);
    if (!Buffer.isBuffer(jpeg) || jpeg.length < 5 || jpeg.readUIntBE(0, 3) !== 0xffd8ff ||
        jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) throw new Error('Invalid preview JPEG');
    size += 4 * Math.ceil(jpeg.length / 3) + (index ? 3 : 2);
    if (size > 16 * 1024 * 1024) throw new Error('Preview too large');
    frames.push(jpeg.toString('base64'));
  } });
  if (count !== frames.length || count / fps < duration || (count - 1) / fps >= duration) {
    throw new Error('Invalid preview count');
  }
  return Buffer.from(JSON.stringify(result));
}

let used = false;
// The entry enables the sandbox before ready, then authorizes this one job.
// Only html is content. The host verifies OS isolation and ffmpeg, supplies
// dependencies directly, enforces a process deadline and reaps the process.
async function renderOnce(html, host) {
  if (used) throw new Error('Single use only');
  used = true;
  if (typeof host?.verifyIsolation !== 'function' || host.verifyIsolation() !== true) {
    throw new Error('Host isolation authorization required');
  }
  const { electron, ffmpeg, signal, timeoutMs = 60000,
    capture = captureFrames, preview = false } = host;
  if ((!preview && !isAbsolute(ffmpeg)) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 ||
      (signal !== undefined && !(signal instanceof AbortSignal))) throw new Error('Invalid host options');
  signal?.throwIfAborted();
  const spec = inspect(html);
  const { app, session, BrowserWindow } = electron;
  const controller = new AbortController();
  const stop = controller.signal;
  const cancel = () => controller.abort(signal.reason);
  const blocked = () => controller.abort(new Error('Blocked renderer operation'));
  const deny = event => { event.preventDefault(); blocked(); };
  const timer = setTimeout(() => controller.abort(new Error('Render timed out')), timeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  let win;
  async function run() {
    if (!app.isReady()) throw new Error('Host not ready');
    stop.throwIfAborted();
    const ses = session.fromPartition(`hf-${randomUUID()}`, { cache: false });
    if (ses.isPersistent() || ses.getPreloadScripts().length) throw new Error('Unsafe session');
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
    ses.setDevicePermissionHandler(() => false);
    ses.on('will-download', deny);
    const policy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
    const page = `<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="${policy}">${html}`;
    const url = 'data:text/html;charset=utf-8;base64,' + Buffer.from(page).toString('base64');
    let initial = true;
    ses.webRequest.onBeforeRequest((details, reply) => {
      const allow = initial && details.resourceType === 'mainFrame' && details.url === url;
      initial = false;
      reply({ cancel: !allow });
      if (!allow) blocked();
    });
    win = new BrowserWindow({ show: false, useContentSize: true, width: spec.width, height: spec.height,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
        nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false,
        webSecurity: true, allowRunningInsecureContent: false, devTools: false, disableDialogs: true,
        offscreen: true, backgroundThrottling: false } });
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
      wc.on(event, deny);
    }
    wc.on('render-process-gone', blocked);
    wc.on('did-navigate-in-page', blocked);
    await wc.loadURL(url);
    initial = false;
    stop.throwIfAborted();
    if (wc.getURL() !== url) throw new Error('Unexpected document');
    await verifyRenderer(app, wc);
    stop.throwIfAborted();
    if (preview) return previewFrames(wc, spec, stop, capture, electron.nativeImage);
    const encode = host.encode ?? require('./hyperframes-electron-encode.cjs').encodeFrames;
    return encode({ ...spec, ffmpeg, signal: stop,
      capture: writeFrame => capture(wc, { ...spec, signal: stop, writeFrame }) });
  }
  try {
    const aborted = new Promise((_, reject) => {
      stop.addEventListener('abort', () => reject(stop.reason), { once: true });
    });
    const result = await Promise.race([aborted, run()]);
    stop.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    controller.abort();
    if (win && !win.isDestroyed()) win.destroy();
  }
}

module.exports = { renderOnce, verifyRenderer };
