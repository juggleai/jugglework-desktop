'use strict';

const { randomUUID } = require('node:crypto');
const { open } = require('node:fs/promises');
const { connect } = require('node:net');
const { isAbsolute, join } = require('node:path');
const { captureFrames } = require('./hyperframes-electron-frames.cjs');
const { renderOnce, verifyRenderer } = require('./hyperframes-electron-worker.cjs');

const ready = '{"protocol":1,"engine":"shared-electron","appSandbox":true,"rendererSandbox":true,"externalFile":"denied","loopback":"denied","network":"none","frameCapture":true}';
const unsafe = ['no-sandbox', 'disable-sandbox', 'disable-gpu-sandbox', 'disable-setuid-sandbox',
  'disable-seccomp-filter-sandbox', 'disable-namespace-sandbox', 'disable-web-security',
  'single-process', 'in-process-gpu', 'no-zygote', 'allow-file-access-from-files', 'no-zygote-sandbox',
  'disable-renderer-sandbox', 'disable-site-isolation-trials', 'disable-sandbox-for-testing',
  'allow-running-insecure-content', 'ignore-certificate-errors', 'remote-debugging-port',
  'remote-debugging-pipe', 'inspect', 'inspect-brk', 'js-flags', 'renderer-cmd-prefix'];

function check(ok) {
  if (!ok) throw new Error('HyperFrames entry rejected');
}

async function input(stream, render) {
  let size = 0;
  const parts = [];
  for await (const chunk of stream) {
    check(Buffer.isBuffer(chunk));
    size += chunk.length;
    check(size <= (render ? 65536 : 0));
    parts.push(chunk);
  }
  if (!render) return;
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(parts));
  const packet = JSON.parse(text);
  // JSON.parse collapses duplicate keys. The only valid tokens are two keys,
  // the literal protocol number and one string value (in either key order).
  const shape = text.replace(/"(?:[^"\\]|\\.)*"/g, 's').replace(/\s/g, '');
  check((shape === '{s:1,s:s}' || shape === '{s:s,s:1}') &&
    Object.hasOwn(packet, 'protocol') && packet.protocol === 1 && Object.hasOwn(packet, 'html') &&
    typeof packet.html === 'string' && packet.html.length && !packet.html.includes('\0') && packet.html.isWellFormed());
  return packet.html;
}

function loopback(port, signal) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, signal });
    socket.once('error', reject);
    socket.once('connect', () => { socket.destroy(); resolve(); });
  });
}

async function expectDenied(attempt, chromium = false) {
  let result;
  try { result = await attempt(); }
  catch (error) {
    check(chromium ? ['net::ERR_ACCESS_DENIED', 'net::ERR_NETWORK_ACCESS_DENIED'].includes(error.message)
      : ['EPERM', 'EACCES'].includes(error.code));
    return;
  }
  await result?.close?.();
  throw new Error('Isolation probe succeeded unexpectedly');
}

async function probe({ app, session, BrowserWindow }, port, signal) {
  // No interception or CSP on the fetch: test the actual Chromium network service.
  const ses = session.fromPartition(`hf-check-${randomUUID()}`, { cache: false });
  check(!ses.isPersistent() && !ses.getPreloadScripts().length);
  await expectDenied(() => ses.fetch(`http://127.0.0.1:${port}/browser`, {
    signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
  }), true);
  signal.throwIfAborted();
  const width = 64, height = 64;
  const win = new BrowserWindow({ show: false, useContentSize: true, width, height,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, devTools: false, offscreen: true, backgroundThrottling: false } });
  try {
    const wc = win.webContents;
    const fixture = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <style>html{animation:probe 80ms steps(1) paused both}@keyframes probe{from{background:red}50%,to{background:blue}}</style>`;
    await wc.loadURL('data:text/html,' + encodeURIComponent(fixture));
    await verifyRenderer(app, wc);
    const count = await captureFrames(wc, { width, height, duration: 2 / 24, signal,
      writeFrame(bgra, index) {
        const pixel = index === 0 ? 0xffff0000 : 0xff0000ff;
        for (let i = 0; i < bgra.length; i += 4) check(bgra.readUInt32LE(i) === pixel);
      } });
    check(count === 2);
    await verifyRenderer(app, wc);
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

// One packaged Electron main invocation. The native launcher supplies live
// controls; argv, stdin and environment cannot select code or an encoder.
async function main(electron, io = process, deps = {}) {
  const { app } = electron;
  const { argv, env, stdin, stdout, resourcesPath } = io;
  const preview = argv[1] === '--preview';
  const render = preview || argv[1] === '--render';
  const { HF_FILE: file, HF_PORT: port } = env;
  const controller = new AbortController();
  const { signal } = controller;
  const fail = () => controller.abort(new Error('HyperFrames process failed'));
  const safe = () => {
    signal.throwIfAborted();
    const denied = unsafe.find(key => app.commandLine.hasSwitch(key) && !(key === 'js-flags' &&
      argv[2] === '--js-flags=--jitless' && app.commandLine.getSwitchValue(key) === '--jitless'));
    if (denied) console.error('unsafe switch', denied);
    check(!denied);
  };
  app.on('child-process-gone', fail);
  app.on('render-process-gone', fail);
  app.on('window-all-closed', () => {}); // keep main alive between windows and through stdout flush
  stdout.on('error', fail);
  const timer = setTimeout(fail, render ? 90000 : 20000);
  async function run() {
    check((argv.length === 2 || (argv.length === 3 && argv[2] === '--js-flags=--jitless')) && (render || argv[1] === '--preflight') && !app.isReady());
    // Electron adds this switch by default. Strip it before any renderer starts.
    app.commandLine.removeSwitch?.('allow-file-access-from-files');
    safe();
    app.enableSandbox();
    check(typeof file === 'string' && isAbsolute(file) && !/[\x00-\x1f]/.test(file) &&
      typeof port === 'string' && /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535);
    await app.whenReady();
    // Only the standalone macOS helper runs this entry, never the desktop app.
    if (process.platform === 'darwin') app.setActivationPolicy('accessory');
    safe();
    const html = await input(stdin, render);
    safe();
    await expectDenied(() => (deps.open ?? open)(file, 'r'));
    safe();
    await expectDenied(() => (deps.loopback ?? loopback)(Number(port), signal));
    safe();
    await probe(electron, port, signal);
    safe();
    let output = Buffer.from(ready);
    if (render) {
      check(isAbsolute(resourcesPath));
      output = await (deps.renderOnce ?? renderOnce)(html, { electron, signal,
        verifyIsolation: () => !signal.aborted, ...(preview ? { preview } : { ffmpeg: join(resourcesPath, 'bin', 'ffmpeg') }) });
      check(Buffer.isBuffer(output) && output.length >= 16 && output.length <= 16 * 1024 * 1024);
      if (!preview) check(output.toString('latin1', 4, 8) === 'ftyp' && output.readUInt32BE() >= 16 && output.readUInt32BE() <= output.length);
    }
    await new Promise(resolve => setImmediate(resolve));
    safe();
    await new Promise((resolve, reject) => stdout.write(output, err => err ? reject(err) : resolve()));
    signal.throwIfAborted();
  }
  try {
    const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    await Promise.race([aborted, run()]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { main };
if (require.main === module) {
  const electron = require('electron');
  main(electron).then(() => electron.app.exit(0), error => {
    const location = error.stack?.match(/hyperframes-electron-\w+\.cjs:\d+:\d+/g);
    console.error('helper rejected', location?.slice(0, 4));
    electron.app.exit(1);
  });
}
