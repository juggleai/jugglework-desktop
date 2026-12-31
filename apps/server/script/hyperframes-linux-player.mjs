// Fixed trusted fixture only. Use hyperframes-linux-player.sh from the repository root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const run = (bin, args, input) => execFileSync(bin, args, { input, timeout: 10_000,
  maxBuffer: 5 * 1024 * 1024 });
assert.equal(process.platform, 'linux');
assert.equal(process.getuid(), 65534);
assert.equal(process.getgid(), 65534);
const args = process.argv.slice(2);
const aligned = args.length === 1 && args[0] === '--aligned24';
assert.ok(args.length === 0 || aligned);
const status = readFileSync('/proc/self/status', 'utf8');
assert.match(status, /^NoNewPrivs:\s+1$/m);
assert.match(status, /^Seccomp:\s+2$/m);
assert.match(status, /^CapBnd:\s+0000000000040000$/m); // SYS_CHROOT only
assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
await new Promise((resolve, reject) => {
  const socket = createConnection({ host: '192.0.2.1', port: 9 }); // RFC 5737
  socket.setTimeout(1500, () => socket.destroy(new Error('No immediate network denial')));
  socket.once('connect', () => { socket.destroy(); reject(new Error('Unexpected external route')); });
  socket.once('error', (error) => error.code === 'ENETUNREACH' ? resolve() : reject(error));
});
assert.throws(() => readFileSync('/outside-sentinel/read-marker'), { code: 'EACCES' });
assert.throws(() => writeFileSync('/outside-sentinel/player-write', 'H', { flag: 'wx' }), { code: 'EACCES' });
assert.throws(() => writeFileSync('/opt/hyperframes-smoke/player-write', 'H', { flag: 'wx' }), { code: 'EROFS' });
console.log('BOUNDARY: only lo; non-loopback ENETUNREACH; sentinel read/create EACCES; image write EROFS');

const fixture = readFileSync('hyperframes-smoke-fixture.html');
assert.equal(sha256(fixture), 'b32263be1b1e05bde704378b89e955b9298ec4b17021a3f3539e1b2b3af9f6f0');
const reference = 'hyperframes-linux-player-reference.mp4';
assert.equal(sha256(readFileSync(reference)), 'a8dd762f395c11f7eb82f2ee43de8d3af35fb0fb05e35f25ada1c8c1f4fdb076');
const archive = readFileSync(0);
assert.equal(sha256(archive), '1a369f82a4d61c1135b815760498ba7240df239edb24de00b98af7c4935214ae');
const unpack = (path) => run('/usr/bin/tar', ['-xzOf', '-', `package/${path}`], archive);
const { name, version } = JSON.parse(unpack('package.json'));
assert.deepEqual({ name, version }, { name: '@hyperframes/player', version: '0.10.67' });
const player = unpack('dist/hyperframes-player.global.js');
const runtime = unpack('dist/hyperframe.runtime.iife.js');
console.log('PLAYER:', name, version, { playerSha256: sha256(player), runtimeSha256: sha256(runtime) });

const probe = JSON.parse(run('/usr/bin/ffprobe', ['-v', 'error', '-count_frames', '-show_entries',
  'format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames', '-of', 'json', reference]));
const fps = 24;
assert.equal(Number(probe.format.duration), 1);
assert.deepEqual(probe.streams, [{ codec_name: 'h264', codec_type: 'video', width: 320, height: 180,
  avg_frame_rate: `${fps}/1`, nb_read_frames: String(fps) }]);
const keyframes = [0, 4, 12, 20, 23]; // sampled display frames, not H.264 I-frames
let preview = fixture;
if (aligned) {
  // The pinned runtime reads data-fps from the root composition. Match the
  // existing Producer job without altering the original fixture or MP4.
  const source = fixture.toString('utf8');
  const root = '<main id="smoke" data-composition-id="smoke"';
  assert.equal(source.split(root).length, 2);
  assert.ok(!source.includes('data-fps'));
  preview = Buffer.from(source.replace(root, `${root} data-fps="${fps}"`));
}
console.log(`CASE: ${aligned ? 'declared 24 fps + host frame scrubber' : 'original undeclared fps + built-in scrubber'}`,
  { previewSha256: sha256(preview) });
const ffmpeg = (args, input) => run('/usr/bin/ffmpeg', ['-v', 'error', ...args,
  '-threads', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], input);
const expected = ffmpeg(['-i', reference, '-map', '0:v:0', '-vf',
  `select=${keyframes.map((i) => `eq(n\\,${i})`).join('+')}`, '-fps_mode', 'passthrough']);
const stride = 320 * 180 * 3;
assert.equal(expected.length, keyframes.length * stride);

const html = `<!doctype html><meta charset="utf-8"><title>Offline opaque Player smoke</title>
<style>body{margin:0} hyperframes-player{display:block;width:320px;height:180px}
  #frame{display:block;appearance:none;width:320px;height:20px;margin:0;background:#ddd}
  #frame::-webkit-slider-thumb{appearance:none;width:12px;height:16px;background:#333}</style>
<hyperframes-player sandbox-origin="opaque" controls audio-locked disable-fullscreen
  width="320" height="180" playback-rate="0.25" src="/fixture.html"></hyperframes-player>
<script src="/hyperframes-player.global.js"></script>
${aligned ? `<input id="frame" type="range" aria-label="Frame" min="0" max="${fps - 1}" step="1" value="0">
<script>
  const scrubber = document.querySelector('#frame');
  const player = document.querySelector('hyperframes-player');
  // Choose an integer frame before seeking; do not floor raw mouse time twice.
  scrubber.addEventListener('input', () => player.seek(scrubber.valueAsNumber / ${fps}));
</script>` : ''}`;
const routes = new Map([
  ['/', ['text/html; charset=utf-8', html]],
  ['/fixture.html', ['text/html; charset=utf-8', preview]],
  ['/hyperframes-player.global.js', ['text/javascript', player]],
  ['/hyperframe.runtime.iife.js', ['text/javascript', runtime]],
  ['/favicon.ico', ['image/x-icon', '']],
]);
const hits = new Set();
const unexpected = [];
const server = createServer((req, res) => {
  const resource = req.method === 'GET' && routes.get(req.url);
  if (!resource) { unexpected.push(`${req.method} ${req.url}`); res.writeHead(404).end(); return; }
  hits.add(req.url);
  res.setHeader('Content-Type', resource[0]);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.url === '/') res.setHeader('Content-Security-Policy', "default-src 'none'; " +
    "script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; " +
    "base-uri 'self'; form-action 'none'");
  res.end(resource[1]);
});

const scratch = mkdtempSync('/tmp/hf-player-');
let browser;
let phase = 'launch';
const diagnostics = [];
try {
  const guard = join(scratch, 'chrome-guard');
  const launchLog = join(scratch, 'chrome.log');
  writeFileSync(guard, `#!/bin/bash
set -eu
for arg in "$@"; do
  case "\${arg%%=*}" in
    --no-sandbox|--disable-setuid-sandbox|--no-zygote|--single-process|--disable-gpu-sandbox|--disable-seccomp-filter-sandbox|--disable-namespace-sandbox|--disable-web-security|--disable-site-isolation-trials|--in-process-gpu|--remote-debugging-port)
      printf 'Refused Chrome argument: %s\n' "$arg" >> "\${0%/*}/chrome.log"
      exit 64 ;;
  esac
done
printf '%s\n' "$@" >> "\${0%/*}/chrome.log"
exec /usr/bin/chromium "$@"
`, { mode: 0o700 });
  Object.assign(process.env, { HOME: scratch, TMPDIR: scratch, XDG_CONFIG_HOME: join(scratch, 'config'),
    HYPERFRAMES_CHROME_SANDBOX: '1', PUPPETEER_DANGEROUS_NO_SANDBOX: 'false' });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const puppeteer = (await import('puppeteer-core')).default;
  browser = await puppeteer.launch({ executablePath: guard, pipe: true, headless: true,
    userDataDir: join(scratch, 'profile'), timeout: 10_000,
    ignoreDefaultArgs: ['--disable-features', '--enable-features', '--disable-ipc-flooding-protection',
      '--disable-popup-blocking', '--disable-client-side-phishing-detection', '--disable-prompt-on-repost',
      '--password-store', '--use-mock-keychain'], args: ['--disable-gpu', '--mute-audio', '--force-color-profile=srgb'] });
  const launch = readFileSync(launchLog, 'utf8');
  assert.match(launch, /^--remote-debugging-pipe$/m);
  assert.doesNotMatch(launch, /^Refused Chrome argument:/m);
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto('chrome://sandbox');
  const sandbox = await page.$eval('body', (node) => node.innerText);
  assert.match(sandbox, /PID namespaces\s+Yes/i);
  assert.match(sandbox, /Seccomp-BPF sandbox\s+Yes/i);
  console.log('CHROMIUM:', await browser.version(), 'CDP pipe; PID namespace and Seccomp-BPF active');

  phase = 'opaque ready';
  await page.setViewport({ width: 360, height: 220, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin === origin && routes.has(url.pathname) && !url.search && req.method() === 'GET') {
      return req.continue();
    }
    unexpected.push(`${req.method()} ${req.url().slice(0, 150)}`);
    return req.abort();
  });
  page.on('pageerror', (error) => diagnostics.push(String(error)));
  page.on('console', (msg) => {
    if (['error', 'warn'].includes(msg.type())) diagnostics.push(msg.text().slice(0, 300));
  });
  await page.evaluateOnNewDocument(() => {
    if (window !== window.top) return;
    window.playerEvents = [];
    for (const type of ['ready', 'play', 'pause', 'timeupdate', 'error', 'playbackerror']) {
      window.addEventListener(type, (event) => {
        if (event.target?.localName === 'hyperframes-player') window.playerEvents.push({ type,
          detail: event.detail?.message, time: event.target.currentTime });
      }, true);
    }
  });
  await page.evaluateOnNewDocument(() => {
    if (window !== window.top) return;
    window.fixtureOrigins = new Set();
    window.fixtureStates = [];
    window.lastScrubMove = null;
    document.addEventListener('mousemove', (event) => {
      if (!(event.buttons & 1) || !event.composedPath().includes(document.querySelector('hyperframes-player'))) return;
      const scrub = document.querySelector('hyperframes-player').shadowRoot.querySelector('.hfp-scrubber');
      const { left, width } = scrub.getBoundingClientRect();
      window.lastScrubMove = { clientX: event.clientX, fraction: (event.clientX - left) / width };
    }, true);
    window.addEventListener('message', (event) => {
      const p = document.querySelector('hyperframes-player');
      if (p && event.source === p.iframeElement?.contentWindow && event.data?.source === 'hf-preview') {
        window.fixtureOrigins.add(event.origin);
        if (event.data.type === 'state') window.fixtureStates.push({
          time: event.data.currentTime, fps: event.data.fps,
        });
      }
    });
  });
  await page.goto(origin);
  await page.waitForFunction(() => {
    const p = document.querySelector('hyperframes-player');
    return p?.ready || window.playerEvents.some(({ type }) => type === 'error');
  });
  const state = () => page.$eval('hyperframes-player', (p) => ({ time: p.currentTime, paused: p.paused,
    duration: p.duration, ready: p.ready, width: p.compositionWidth, height: p.compositionHeight }));
  const initial = await state();
  assert.deepEqual(initial, { time: 0, paused: true, duration: 1, ready: true, width: 320, height: 180 });
  assert.deepEqual(await page.$eval('hyperframes-player', (p) => {
    const f = p.iframeElement;
    let blocked = false;
    try { void f.contentWindow.document; } catch (error) { blocked = error.name === 'SecurityError'; }
    return { sandbox: [...f.sandbox], inaccessible: f.contentDocument === null && blocked,
      srcdoc: f.hasAttribute('srcdoc'), muted: p.muted && p.audioLocked };
  }), { sandbox: ['allow-scripts'], inaccessible: true, srcdoc: true, muted: true });
  assert.deepEqual(await page.evaluate(() => [...window.fixtureOrigins]), ['null']);
  assert.ok(hits.has('/fixture.html') && hits.has('/hyperframe.runtime.iife.js'));
  console.log('OPAQUE READY:', initial, 'allow-scripts only; iframe DOM inaccessible from parent; bridge origin=null; local bundled runtime');

  const geometry = await page.$eval('hyperframes-player', (p) => {
    const rect = (node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    };
    return { clip: rect(p.iframeElement), scrub: rect(p.shadowRoot.querySelector('.hfp-scrubber')),
      toggle: rect(p.shadowRoot.querySelector('.hfp-play-btn')) };
  });
  assert.deepEqual(geometry.clip, { x: 0, y: 0, width: 320, height: 180 });
  const pixels = async () => {
    // Keep mouse/UI off the image when possible; the control bar overlays the bottom.
    // Capture the compositor's visible pixels, never the frame's DOM or internal timeline.
    const png = await page.screenshot({ clip: geometry.clip, captureBeyondViewport: false });
    const raw = ffmpeg(['-f', 'png_pipe', '-i', 'pipe:0', '-frames:v', '1'], png);
    assert.equal(raw.length, stride);
    return raw;
  };
  const sceneEnd = 125 * 320 * 3; // top through y=124, includes the entire moving tile, excludes controls
  const bounds = (raw) => {
    const line = [];
    for (let x = 0; x < 320; x++) if (raw[(90 * 320 + x) * 3 + 1] > 180) line.push(x);
    return line.length ? [line[0], line.at(-1), line.length] : [];
  };
  const matches = [];
  async function sample(frame, path, required = false) {
    const raw = await pixels();
    const offset = keyframes.indexOf(frame) * stride;
    const ref = expected.subarray(offset, offset + stride);
    let error = 0;
    let large = 0;
    for (let i = 0; i < sceneEnd; i++) {
      const diff = Math.abs(raw[i] - ref[i]);
      error += diff;
      if (diff > 25) large++;
    }
    const actual = bounds(raw);
    const target = bounds(ref);
    const mae = error / sceneEnd;
    const largeFraction = large / sceneEnd;
    const pass = target.length === 3 && actual.length === 3 &&
      target.every((b, i) => Math.abs(actual[i] - b) <= 3) && mae <= 3 && largeFraction <= 0.02;
    if (required) matches.push(pass);
    console.log(`FRAME ${frame}/${fps} (${path}): player=${(await state()).time.toFixed(4)}s tile=${actual} ref=${target}` +
      ` MAE=${mae.toFixed(3)} >25=${(largeFraction * 100).toFixed(2)}% ${pass ? 'PASS' : 'FAIL'}`);
    return raw;
  }

  phase = 'initial frame and play/pause';
  const first = await sample(0, 'initial', true);
  const button = geometry.toggle;
  const toggle = () => page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  await toggle();
  await page.waitForFunction(() => {
    const p = document.querySelector('hyperframes-player');
    return !p.paused && p.currentTime >= 0.2;
  });
  await toggle();
  await page.waitForFunction(() => document.querySelector('hyperframes-player').paused);
  await delay(120); // allow the last bridged state and compositor update to settle
  const paused = await state();
  const pausedPixels = await pixels();
  await delay(300);
  assert.equal((await state()).time, paused.time, 'playhead drift while paused');
  assert.ok(paused.time >= 0.2 && paused.time < 0.9);
  assert.deepEqual((await pixels()).subarray(0, sceneEnd), pausedPixels.subarray(0, sceneEnd), 'paused pixels drifted');
  console.log('PLAY/PAUSE:', { time: paused.time, before: bounds(first), paused: bounds(pausedPixels) });

  phase = 'paused scrubber drag and frame comparison';
  const scrub = geometry.scrub;
  const x = (fraction) => scrub.x + scrub.width * fraction;
  const y = scrub.y + scrub.height / 2;
  const dragFrames = [12, 20, 23, 4]; // includes a backwards drag from near the end
  const reportedFps = aligned ? fps : 30;
  for (const frame of dragFrames) {
    const from = (await state()).time;
    const target = frame / fps;
    await page.mouse.move(x(from), y);
    await page.mouse.down();
    await page.mouse.move(x(target), y, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction((t) => {
      const p = document.querySelector('hyperframes-player');
      return p.paused && Math.abs(p.currentTime - t) <= 1 / 30 + 0.002;
    }, {}, target);
    await delay(120);
    const bridge = await page.evaluate(() => window.fixtureStates.at(-1));
    assert.deepEqual(bridge?.fps, { numerator: reportedFps, denominator: 1 });
    console.log('BUILT-IN INPUT:', { target, sentX: x(target),
      ...await page.evaluate(() => window.lastScrubMove),
      bridge });
    await sample(frame, 'built-in drag', !aligned);
  }
  // Isolate the drag behavior from the precision of the public opaque seek bridge.
  // Diagnostic only: a programmatic seek must not turn a failed UI comparison into PASS.
  if (!aligned && matches.some((pass) => !pass)) {
    phase = 'exact seek diagnostic';
    for (const frame of dragFrames) {
      await page.$eval('hyperframes-player', (p, t) => p.seek(t), frame / fps);
      await delay(250);
      await sample(frame, 'exact seek diagnostic');
    }
  }
  if (aligned) {
    phase = 'host integer-frame scrubber via public seek';
    const slider = await page.$eval('#frame', (input) => {
      const { x, y, width, height } = input.getBoundingClientRect();
      return { x, y, width, height };
    });
    // Native slider thumb is 12px wide; use actual mouse drags across its travel.
    const sliderX = (frame) => slider.x + 6 + (slider.width - 12) * frame / (fps - 1);
    const sliderY = slider.y + slider.height / 2;
    let from = 0;
    for (const frame of dragFrames) {
      const cursor = await page.evaluate(() => window.fixtureStates.length);
      await page.mouse.move(sliderX(from), sliderY);
      await page.mouse.down();
      await page.mouse.move(sliderX(frame), sliderY, { steps: 8 });
      await page.mouse.up();
      assert.equal(await page.$eval('#frame', (input) => input.valueAsNumber), frame);
      // seek() sets currentTime optimistically; require a fresh opaque runtime ack.
      await page.waitForFunction((index, target, fps) => {
        const last = window.fixtureStates.at(-1);
        return window.fixtureStates.length > index && last?.time === target &&
          last.fps?.numerator === fps && last.fps?.denominator === 1;
      }, {}, cursor, frame / fps, fps);
      assert.equal((await state()).time, frame / fps);
      await sample(frame, 'host frame drag', true);
      from = frame;
    }
  }
  const events = await page.evaluate(() => window.playerEvents);
  for (const type of ['ready', 'play', 'pause', 'timeupdate']) assert.ok(events.some((e) => e.type === type), type);
  assert.ok(events.some((e) => e.type === 'timeupdate' && e.time >= 0.2));
  assert.deepEqual(events.filter(({ type }) => /error/.test(type)), []);
  assert.deepEqual(await page.evaluate(() => [...window.fixtureOrigins]), ['null']);
  assert.deepEqual(unexpected, []);
  assert.ok(bounds(pausedPixels)[0] > bounds(first)[0] + 20, 'playing did not visibly move the tile');
  assert.equal(matches.length, keyframes.length);
  assert.ok(matches.every(Boolean), 'Opaque Player scrubber and decoded Producer frames differ');
  console.log('PLAYER SMOKE PASS: opaque playback, paused pixels stable, 5 decoded frame matches via',
    aligned ? 'host frame scrubber' : 'built-in scrubber');
} catch (error) {
  const pages = browser ? await browser.pages().catch(() => []) : [];
  const events = await pages.at(-1)?.evaluate(() => window.playerEvents?.slice(-20)).catch(() => undefined);
  console.error('PLAYER SMOKE FAIL:', { phase, hits: [...hits], unexpected, events, diagnostics: diagnostics.slice(0, 20) });
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(scratch, { recursive: true, force: true });
  }
}
