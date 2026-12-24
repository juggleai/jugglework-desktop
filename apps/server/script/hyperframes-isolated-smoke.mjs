// Fixed-fixture worker for hyperframes-isolation.py; not a product entry point.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, createConnection, isIPv4, Server } from 'node:net';
import { join } from 'node:path';

const [work, sentinel, port, allowedPortArg, unixRoot, fdArg, hostIPv4] = process.argv.slice(2);
assert.ok(process.argv.length === 5 || process.argv.length === 9, 'Run via hyperframes-isolation.py');
const allowedPort = Number(allowedPortArg);
const listenerFd = Number(fdArg);
if (unixRoot) {
  assert.match(unixRoot, /^\/private\/tmp\/hf-[a-z0-9_]+$/);
  assert.ok(Number.isInteger(allowedPort) && allowedPort >= 49152 && allowedPort < 65535 && allowedPort !== Number(port));
  assert.ok(Number.isInteger(listenerFd) && listenerFd > 2);
  assert.ok(isIPv4(hostIPv4) && !hostIPv4.startsWith('127.') && hostIPv4 !== '0.0.0.0');
}
const scratch = join(work, 'scratch');
const project = join(scratch, 'fixture');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ffmpeg = '/opt/homebrew/bin/ffmpeg';
const ffprobe = '/opt/homebrew/bin/ffprobe';
const fixture = readFileSync(new URL('./hyperframes-smoke-fixture.html', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'),
  'b32263be1b1e05bde704378b89e955b9298ec4b17021a3f3539e1b2b3af9f6f0');

function reportError(label, error) {
  console.error(`${label}: ${error.stack ?? error}`);
}

function denied(label, error) {
  assert.ok(['EPERM', 'EACCES'].includes(error.code), `${label}: ${error}`);
  console.log(`WORKER ${label}: ${error.code}`);
  return true;
}

assert.throws(() => readFileSync(join(sentinel, 'read-marker')), (e) => denied('outside read', e));
assert.throws(() => writeFileSync(join(sentinel, 'worker-write'), 'H', { flag: 'wx' }),
  (e) => denied('outside create', e));
async function expectConnectDenied(label, options) {
  await new Promise((resolve, reject) => {
    const socket = createConnection(options);
    socket.setTimeout(3000, () => socket.destroy(new Error(`${label} timed out`)));
    socket.once('connect', () => { socket.destroy(); reject(new Error(`${label} unexpectedly connected`)); });
    socket.once('error', (error) => { try { denied(label, error); resolve(); } catch (e) { reject(e); } });
  });
}

async function expectListenDenied(label, options) {
  await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('listening', () => server.close(() => reject(new Error(`${label} unexpectedly listened`))));
    server.once('error', (error) => { try { denied(label, error); resolve(); } catch (e) { reject(e); } });
    server.listen(options);
  });
}

await expectConnectDenied('loopback connect', { host: '127.0.0.1', port: Number(port) });
await expectListenDenied('loopback listen', { host: '127.0.0.1', port: 0 });
if (unixRoot) {
  await expectListenDenied('wildcard listen at render port', { host: '0.0.0.0', port: allowedPort });
  await expectListenDenied('IPv6 wildcard listen at render port', { host: '::', port: allowedPort, ipv6Only: true });
  await expectConnectDenied('IPv6 loopback connect at sentinel port', { host: '::1', port: Number(port) });
  await expectListenDenied('unrelated Unix bind', { path: join(unixRoot, 'unexpected.sock') });
  await expectConnectDenied('outside Unix connect', { path: join(unixRoot, 'outside.sock') });
  // `ECONNREFUSED` is not proof; the driver provides a live same-port listener.
  await expectConnectDenied('non-loopback host IPv4 at render port', { host: hostIPv4, port: allowedPort });
}

mkdirSync(project);
writeFileSync(join(project, 'index.html'), fixture);
const guard = join(scratch, 'chrome-guard');
const launchLog = join(scratch, 'chrome.log');
// Preserve Chromium's own sandbox and CDP pipe descriptors. No debug port.
writeFileSync(guard, `#!/bin/bash
set -eu
${unixRoot ? `export MAC_CHROMIUM_TMPDIR='${unixRoot}/chrome'` : ''}
args=()
for arg in "$@"; do
  case "\${arg%%=*}" in
    --no-sandbox|--disable-setuid-sandbox|--no-zygote|--single-process|--disable-gpu-sandbox|--disable-seccomp-filter-sandbox|--disable-namespace-sandbox|--disable-web-security|--disable-site-isolation-trials|--in-process-gpu|--remote-debugging-port)
      printf 'Refused Chrome argument: %s\\n' "$arg" >&2
      exit 64 ;;
    --disable-features|--enable-features|--disable-ipc-flooding-protection|--disable-popup-blocking|--disable-client-side-phishing-detection|--disable-prompt-on-repost|--autoplay-policy|--ignore-gpu-blocklist|--enable-unsafe-swiftshader|--password-store|--use-mock-keychain)
      continue ;;
  esac
  args+=("$arg")
done
args+=(--use-mock-keychain --disable-breakpad --disable-crash-reporter)
printf '%s\\n' '--- Chrome argv ---' "\${args[@]}" >> "\${0%/*}/chrome.log"
exec '${chrome}' "\${args[@]}"
`, { mode: 0o700 });

Object.assign(process.env, {
  HYPERFRAMES_CACHE_DIR: join(scratch, 'hf-cache'),
  HYPERFRAMES_BROWSER_PATH: guard,
  HYPERFRAMES_CHROME_SANDBOX: '1',
  HYPERFRAMES_FFMPEG_PATH: ffmpeg,
  HYPERFRAMES_FFPROBE_PATH: ffprobe,
  PUPPETEER_DANGEROUS_NO_SANDBOX: 'false',
});

const exec = (bin, args) => execFileSync(bin, args, { timeout: 15_000 });
const sample = join(scratch, 'encoder-check.mp4');
const diagnostics = [];
try {
  exec(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=64x64:rate=24',
    '-frames:v', '1', '-an', '-c:v', 'libx264', sample]);
  const probe = JSON.parse(exec(ffprobe, ['-v', 'error', '-show_entries',
    'stream=codec_type,codec_name', '-of', 'json', sample]));
  assert.deepEqual(probe.streams, [{ codec_name: 'h264', codec_type: 'video' }]);
  console.log('ISOLATED FFMPEG/FFPROBE: silent H.264 encode and probe OK');
} catch (error) {
  diagnostics.push(error);
  reportError('ISOLATED FFMPEG/FFPROBE BLOCKED', error);
}

const puppeteer = (await import('puppeteer-core')).default;
try {
  const browser = await puppeteer.launch({ executablePath: guard, pipe: true, headless: true,
    timeout: 12_000, waitForInitialPage: !unixRoot, userDataDir: join(scratch, 'chrome-profile'), detached: false, dumpio: true });
  try {
    assert.match(readFileSync(launchLog, 'utf8'), /^--remote-debugging-pipe$/m);
    const page = await browser.newPage();
    await page.setContent('<title>Trusted pipe sentinel</title>');
    assert.equal(await page.title(), 'Trusted pipe sentinel');
    console.log('ISOLATED CHROME: CDP pipe and trusted page OK');
  } finally {
    await browser.close();
  }
} catch (error) {
  diagnostics.push(error);
  reportError('ISOLATED CHROME BLOCKED', error);
}
writeFileSync(launchLog, '');

assert.equal(JSON.parse(readFileSync(new URL('./node_modules/@hyperframes/producer/package.json', import.meta.url))).version, '0.10.67');
const { createRenderJob, executeRenderJob, resolveConfig } = await import('@hyperframes/producer');
const job = createRenderJob({
  fps: 24, format: 'mp4', quality: 'draft', workers: 1, hdrMode: 'force-sdr',
  allowOutsideProjectAssets: false, includeOutsideScripts: false,
  producerConfig: resolveConfig({ chromePath: guard, forceScreenshot: true, browserGpuMode: 'software', enableBrowserPool: false }),
});
const output = join(scratch, 'smoke.mp4');
console.log('ATTEMPT: Producer 0.10.67 executeRenderJob');
const originalListen = Server.prototype.listen;
let boundServers = 0;
try {
  if (unixRoot) {
    // Pinned Producer 0.10.67 does not expose its file-server port through
    // executeRenderJob. Give its one Hono listener the already bound descriptor
    // without granting TCP bind to the sandboxed process tree.
    Server.prototype.listen = function (...args) {
      assert.ok(boundServers === 0 && args.length === 3 && args[0] === 0 &&
        args[1] === '127.0.0.1' && typeof args[2] === 'function', 'Unexpected Producer listen signature');
      boundServers++;
      return originalListen.call(this, { fd: listenerFd }, (...callbackArgs) => {
        assert.deepEqual(this.address(), { address: '127.0.0.1', family: 'IPv4', port: allowedPort });
        console.log(`ISOLATED PRODUCER HTTP: 127.0.0.1:${allowedPort}`);
        args[2].apply(this, callbackArgs);
      });
    };
  }
  await executeRenderJob(job, project, output, undefined, AbortSignal.timeout(35_000));
} finally {
  Server.prototype.listen = originalListen;
}
if (unixRoot) assert.equal(boundServers, 1);
assert.equal(job.status, 'complete');
assert.match(readFileSync(launchLog, 'utf8'), /^--remote-debugging-pipe$/m);
assert.equal(diagnostics.length, 0, 'Runtime diagnostics did not all pass');
const probe = JSON.parse(exec(ffprobe, ['-v', 'error', '-count_frames', '-show_entries',
  'format=format_name,duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames', '-of', 'json', output]));
assert.ok(probe.format.format_name.split(',').includes('mp4'));
assert.ok(Math.abs(Number(probe.format.duration) - 1) <= 1 / 24);
assert.deepEqual(probe.streams, [{ codec_name: 'h264', codec_type: 'video', width: 320, height: 180,
  avg_frame_rate: '24/1', nb_read_frames: '24' }]);
const raw = exec(ffmpeg, ['-v', 'error', '-i', output, '-vf', 'select=eq(n\\,0)+eq(n\\,23)',
  '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
assert.equal(raw.length, 2 * 320 * 180 * 3);
const green = (frame, x) => raw[((frame * 180 + 90) * 320 + x) * 3 + 1];
assert.ok(green(0, 52) > 180 && green(0, 252) < 80 && green(1, 52) < 80 && green(1, 252) > 180);
console.log('VERIFIED SILENT FIXTURE MP4');
