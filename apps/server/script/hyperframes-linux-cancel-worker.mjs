// Trusted silent fixture only, under the pinned Docker boundary in the isolation README.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';

// stdout is a binary channel for complete, verified output only.
console.log = console.error;
const mode = process.argv[2];
assert.ok(['control', 'cancel'].includes(mode) && process.argv.length === 3);
assert.equal(process.platform, 'linux');
assert.equal(process.arch, 'arm64');
assert.equal(process.getuid(), 65534);
assert.equal(process.getgid(), 65534);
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
assert.throws(() => writeFileSync('/outside-sentinel/worker-write', 'H', { flag: 'wx' }), { code: 'EACCES' });
assert.throws(() => writeFileSync('/opt/hyperframes-smoke/worker-write', 'H', { flag: 'wx' }), { code: 'EROFS' });
console.error('BOUNDARY: only lo; non-loopback ENETUNREACH; sentinel read/create EACCES; image write EROFS');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fixture = readFileSync(new URL('./hyperframes-smoke-fixture.html', import.meta.url));
assert.equal(sha256(fixture), 'b32263be1b1e05bde704378b89e955b9298ec4b17021a3f3539e1b2b3af9f6f0');
assert.equal(JSON.parse(readFileSync(new URL('./node_modules/@hyperframes/producer/package.json', import.meta.url))).version, '0.10.67');

function processSnapshot() {
  const rows = [];
  for (const entry of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      const [, pid, comm, state, ppid] = /^(\d+) \((.*)\) (\w) (\d+) /.exec(readFileSync(`/proc/${entry}/stat`, 'utf8'));
      const argv = readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean);
      rows.push({ pid: Number(pid), ppid: Number(ppid), state, comm, argv });
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
    }
  }
  return rows;
}

const scratch = mkdtempSync('/tmp/hf-cancel-');
try {
  const project = join(scratch, 'fixture');
  mkdirSync(project);
  writeFileSync(join(project, 'index.html'), fixture);
  const guard = join(scratch, 'chrome-guard');
  const launchLog = join(scratch, 'chrome.log');
  // Same Chromium argument guard as the verified Linux smoke.
  writeFileSync(guard, `#!/bin/bash
set -eu
args=()
for arg in "$@"; do
  case "\${arg%%=*}" in
    --no-sandbox|--disable-setuid-sandbox|--no-zygote|--single-process|--disable-gpu-sandbox|--disable-seccomp-filter-sandbox|--disable-namespace-sandbox|--disable-web-security|--disable-site-isolation-trials|--in-process-gpu|--remote-debugging-port)
      printf 'Refused Chrome argument: %s\n' "$arg" >> "\${0%/*}/chrome.log"
      exit 64 ;;
    --disable-features|--enable-features|--disable-ipc-flooding-protection|--disable-popup-blocking|--disable-client-side-phishing-detection|--disable-prompt-on-repost|--autoplay-policy|--ignore-gpu-blocklist|--enable-unsafe-swiftshader|--password-store|--use-mock-keychain)
      continue ;;
  esac
  args+=("$arg")
done
printf '%s\n' '--- Chromium argv ---' "\${args[@]}" >> "\${0%/*}/chrome.log"
exec /usr/bin/chromium "\${args[@]}"
`, { mode: 0o700 });
  const checkLaunch = () => {
    const launches = readFileSync(launchLog, 'utf8');
    assert.match(launches, /^--remote-debugging-pipe$/m);
    assert.doesNotMatch(launches, /^Refused Chrome argument:/m);
  };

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
  const progress = (current, stage) => {
    const { done, total } = current.stageProgress ?? {};
    if (mode !== 'cancel' || !stage.startsWith('Streaming frame ') || !(done > 0 && done < total)) return;
    checkLaunch();
    assert.equal(existsSync(output), false);
    const rows = processSnapshot();
    const worker = rows.find(({ pid }) => pid === process.pid);
    const browser = rows.find(({ ppid, comm, argv, state }) => ppid === worker.pid && comm === 'chromium' &&
      state !== 'Z' && argv.includes('--remote-debugging-pipe'));
    const encoder = rows.find(({ ppid, comm, argv, state }) => ppid === worker.pid && comm === 'ffmpeg' &&
      state !== 'Z' && argv.includes('image2pipe') && argv.at(-1)?.endsWith('/video-only.mp4'));
    assert.ok(browser && encoder, 'Checkpoint requires live Producer Chromium and streaming FFmpeg children');
    const intermediateBytes = statSync(encoder.argv.at(-1), { throwIfNoEntry: false })?.size ?? null;
    const underBrowser = new Set([browser.pid]);
    for (let size = 0; size < underBrowser.size;) {
      size = underBrowser.size;
      for (const { pid, ppid } of rows) if (underBrowser.has(ppid)) underBrowser.add(pid);
    }
    const descendants = rows.filter(({ pid, comm, state }) => pid !== browser.pid && underBrowser.has(pid) &&
      comm === 'chromium' && state !== 'Z');
    assert.ok(descendants.length, `Checkpoint requires live Chromium descendants: ${JSON.stringify(rows.map(({ pid, ppid, comm, state }) => ({ pid, ppid, comm, state })))}`);
    const describe = ({ pid, ppid, comm, state }) => ({ pid, ppid, comm, state });
    writeFileSync(2, `CANCEL_READY ${JSON.stringify({ stage, done, total, worker: describe(worker),
      browser: describe(browser), descendants: descendants.map(describe), encoder: describe(encoder),
      intermediateBytes })}\n`);
    // Hold only this test worker at the progress checkpoint so the host cancels an
    // active render reproducibly. No children are stopped by this barrier.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
    throw new Error('Cancellation checkpoint expired without container termination');
  };
  await executeRenderJob(job, project, output, progress); // no Producer AbortSignal
  assert.equal(mode, 'control', 'Cancel run unexpectedly reached completion');
  checkLaunch();
  assert.equal(job.status, 'complete');
  const probe = JSON.parse(execFileSync('/usr/bin/ffprobe', ['-v', 'error', '-count_frames', '-show_entries',
    'format=format_name,duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames',
    '-of', 'json', output], { timeout: 10_000 }));
  assert.ok(probe.format.format_name.split(',').includes('mp4'));
  assert.equal(Number(probe.format.duration), 1);
  assert.deepEqual(probe.streams, [{ codec_name: 'h264', codec_type: 'video', width: 320, height: 180,
    avg_frame_rate: '24/1', nb_read_frames: '24' }]);
  const bytes = readFileSync(output);
  writeFileSync(2, `VERIFIED ${JSON.stringify({ bytes: bytes.length, sha256: sha256(bytes), probe })}\n`);
  process.stdout.write(bytes);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
