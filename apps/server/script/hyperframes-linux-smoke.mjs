// Trusted repository fixture only. Run under the Docker boundary documented in the README.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';

// stdout is reserved for the verified MP4.
console.log = console.error;
assert.equal(process.platform, 'linux');
assert.equal(process.getuid(), 65534);
assert.equal(process.argv.length, 2);
const status = readFileSync('/proc/self/status', 'utf8');
assert.match(status, /^NoNewPrivs:\s+1$/m);
assert.match(status, /^Seccomp:\s+2$/m);
assert.match(status, /^CapBnd:\s+0000000000040000$/m); // SYS_CHROOT only
assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
await new Promise((resolve, reject) => {
  const socket = createConnection({ host: '192.0.2.1', port: 9 }); // RFC 5737, no external target
  socket.setTimeout(1500, () => socket.destroy(new Error('No immediate network denial')));
  socket.once('connect', () => { socket.destroy(); reject(new Error('Unexpected external route')); });
  socket.once('error', (error) => error.code === 'ENETUNREACH' ? resolve() : reject(error));
});
assert.throws(() => readFileSync('/outside-sentinel/read-marker'), { code: 'EACCES' });
assert.throws(() => writeFileSync('/outside-sentinel/worker-write', 'H', { flag: 'wx' }),
  { code: 'EACCES' });
assert.throws(() => writeFileSync('/opt/hyperframes-smoke/worker-write', 'H', { flag: 'wx' }),
  { code: 'EROFS' });
console.error('BOUNDARY: only lo; non-loopback ENETUNREACH; sentinel read/create EACCES; image write EROFS');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fixture = readFileSync(new URL('./hyperframes-smoke-fixture.html', import.meta.url));
assert.equal(sha256(fixture), 'b32263be1b1e05bde704378b89e955b9298ec4b17021a3f3539e1b2b3af9f6f0');
assert.equal(JSON.parse(readFileSync(new URL('./node_modules/@hyperframes/producer/package.json', import.meta.url))).version, '0.10.67');
const scratch = mkdtempSync('/tmp/hf-');
try {
  const project = join(scratch, 'fixture');
  mkdirSync(project);
  writeFileSync(join(project, 'index.html'), fixture);
  const guard = join(scratch, 'chrome-guard');
  const launchLog = join(scratch, 'chrome.log');
  writeFileSync(guard, `#!/bin/bash
set -eu
args=()
for arg in "$@"; do
  case "\${arg%%=*}" in
    --no-sandbox|--disable-setuid-sandbox|--no-zygote|--single-process|--disable-gpu-sandbox|--disable-seccomp-filter-sandbox|--disable-namespace-sandbox|--disable-web-security|--disable-site-isolation-trials|--in-process-gpu|--remote-debugging-port)
      printf 'Refused Chrome argument: %s\\n' "$arg" >> "\${0%/*}/chrome.log"
      exit 64 ;;
    --disable-features|--enable-features|--disable-ipc-flooding-protection|--disable-popup-blocking|--disable-client-side-phishing-detection|--disable-prompt-on-repost|--autoplay-policy|--ignore-gpu-blocklist|--enable-unsafe-swiftshader|--password-store|--use-mock-keychain)
      continue ;;
  esac
  args+=("$arg")
done
printf '%s\\n' '--- Chromium argv ---' "\${args[@]}" >> "\${0%/*}/chrome.log"
exec /usr/bin/chromium "\${args[@]}"
`, { mode: 0o700 });

  Object.assign(process.env, {
    HOME: scratch, TMPDIR: scratch, XDG_CONFIG_HOME: join(scratch, 'config'),
    HYPERFRAMES_CACHE_DIR: join(scratch, 'cache'), HYPERFRAMES_BROWSER_PATH: guard,
    HYPERFRAMES_CHROME_SANDBOX: '1', PUPPETEER_DANGEROUS_NO_SANDBOX: 'false',
    HYPERFRAMES_FFMPEG_PATH: '/usr/bin/ffmpeg', HYPERFRAMES_FFPROBE_PATH: '/usr/bin/ffprobe',
  });

  const { createRenderJob, executeRenderJob, resolveConfig } = await import('@hyperframes/producer');
  const job = createRenderJob({
    fps: 24, format: 'mp4', quality: 'draft', workers: 1, hdrMode: 'force-sdr',
    allowOutsideProjectAssets: false, includeOutsideScripts: false,
    producerConfig: resolveConfig({ chromePath: guard, forceScreenshot: true,
      browserGpuMode: 'software', enableBrowserPool: false }),
  });
  const output = join(scratch, 'smoke.mp4');
  try {
    await executeRenderJob(job, project, output, undefined, AbortSignal.timeout(40_000));
  } finally {
    const launches = readFileSync(launchLog, 'utf8');
    assert.match(launches, /^--remote-debugging-pipe$/m);
    assert.doesNotMatch(launches, /^Refused Chrome argument:/m);
  }
  assert.equal(job.status, 'complete');
  const exec = (bin, args) => execFileSync(bin, args, { timeout: 15_000 });
  const probe = JSON.parse(exec('/usr/bin/ffprobe', ['-v', 'error', '-count_frames', '-show_entries',
    'format=format_name,duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames', '-of', 'json', output]));
  assert.ok(probe.format.format_name.split(',').includes('mp4'));
  assert.ok(Math.abs(Number(probe.format.duration) - 1) <= 1 / 24);
  assert.deepEqual(probe.streams, [{ codec_name: 'h264', codec_type: 'video', width: 320, height: 180,
    avg_frame_rate: '24/1', nb_read_frames: '24' }]);
  const raw = exec('/usr/bin/ffmpeg', ['-v', 'error', '-i', output, '-vf', 'select=eq(n\\,0)+eq(n\\,23)',
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  assert.equal(raw.length, 2 * 320 * 180 * 3);
  const green = (frame, x) => raw[((frame * 180 + 90) * 320 + x) * 3 + 1];
  assert.ok(green(0, 52) > 180 && green(0, 252) < 80 && green(1, 52) < 80 && green(1, 252) > 180);
  const bytes = readFileSync(output);
  process.stdout.write(bytes);
  console.error(`VERIFIED SILENT FIXTURE MP4: ${bytes.length} bytes sha256=${sha256(bytes)}`, probe);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
