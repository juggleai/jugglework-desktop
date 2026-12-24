// Trusted source staged in tmpfs inside the pinned, mount-free dev container.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';

const MiB = 1024 * 1024;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const textFile = /\.(?:html|css|js|mjs|json|svg)$/i;
const decoder = new TextDecoder('utf-8', { fatal: true });
const probePage = Buffer.from('<!doctype html><html><body><main data-composition-id="probe" data-width="64" data-height="64" data-duration="0.5" data-no-timeline style="width:64px;height:64px;background:#183279"></main></body></html>');

function boundary() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'arm64');
  assert.equal(process.getuid(), 65534);
  assert.equal(process.getgid(), 65534);
  const status = readFileSync('/proc/self/status', 'utf8');
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  assert.match(status, /^Seccomp:\s+2$/m);
  assert.match(status, /^CapBnd:\s+0000000000040000$/m); // SYS_CHROOT only
  assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8').split('\n').map(line => line.split(' '));
  assert.ok(mounts.some(row => row[4] === '/' && row[5].split(',').includes('ro')));
  assert.ok(mounts.some(row => row[4] === '/tmp' && row[row.indexOf('-') + 1] === 'tmpfs'));
  for (const [file, expected] of Object.entries({ 'cpu.max': '200000 100000', 'memory.max': '2147483648',
    'memory.swap.max': '0', 'pids.max': '192' })) {
    assert.equal(readFileSync(`/sys/fs/cgroup/${file}`, 'utf8').trim(), expected);
  }
  const producer = JSON.parse(readFileSync('./node_modules/@hyperframes/producer/package.json', 'utf8'));
  assert.equal(producer.version, '0.10.67');
}

async function readPacket() {
  const chunks = [];
  let wireBytes = 0, sourceBytes = 0;
  for await (const chunk of process.stdin) {
    wireBytes += chunk.length;
    assert.ok(wireBytes <= 1.5 * MiB, 'Wire input limit');
    chunks.push(chunk);
  }
  const packet = JSON.parse(decoder.decode(Buffer.concat(chunks, wireBytes)));
  assert.ok(packet && Object.keys(packet).length === 2 && packet.version === 1 && Array.isArray(packet.files) &&
    packet.files.length > 0 && packet.files.length <= 32, 'Invalid source packet');
  const names = new Map();
  const files = packet.files.map(file => {
    assert.ok(file && Object.keys(file).length === 2 && typeof file.path === 'string' && file.path.length <= 240 &&
      textFile.test(file.path) && typeof file.base64 === 'string' && file.base64.length <= 4 * Math.ceil(256 * 1024 / 3));
    let spelling = '';
    const parts = file.path.split('/');
    for (const [index, part] of parts.entries()) {
      assert.ok(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}$/.test(part) && !/[^A-Za-z0-9._-]/.test(part) &&
        !part.endsWith('.') && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
      spelling = spelling ? `${spelling}/${part}` : part;
      const key = spelling.toLowerCase();
      const leaf = index === parts.length - 1;
      const prev = names.get(key);
      assert.ok(!prev || (prev.spelling === spelling && !prev.leaf && !leaf), 'Conflicting source path');
      names.set(key, { spelling, leaf });
    }
    const bytes = Buffer.from(file.base64, 'base64');
    assert.ok(bytes.length <= 256 * 1024 && (sourceBytes += bytes.length) <= MiB &&
      bytes.toString('base64') === file.base64, 'Invalid source bytes');
    decoder.decode(bytes);
    return { path: file.path, bytes };
  });
  assert.ok(files.some(file => file.path === 'index.html' && file.bytes.length > 0), 'Missing index.html');
  return files;
}

function chromeGuard(path) {
  // Same sandbox and debugging-pipe guard as the verified Linux fixture.
  writeFileSync(path, `#!/bin/bash
set -eu
args=()
pipe=0
for arg in "$@"; do
  case "\${arg%%=*}" in
    --no-sandbox|--disable-setuid-sandbox|--no-zygote|--single-process|--disable-gpu-sandbox|--disable-seccomp-filter-sandbox|--disable-namespace-sandbox|--disable-web-security|--disable-site-isolation-trials|--in-process-gpu|--remote-debugging-port)
      exit 64 ;;
    --disable-features|--enable-features|--disable-ipc-flooding-protection|--disable-popup-blocking|--disable-client-side-phishing-detection|--disable-prompt-on-repost|--autoplay-policy|--ignore-gpu-blocklist|--enable-unsafe-swiftshader|--password-store|--use-mock-keychain)
      continue ;;
  esac
  if [[ "$arg" == --remote-debugging-pipe ]]; then pipe=1; fi
  args+=("$arg")
done
if [[ "$pipe" == 1 ]]; then : > "\${0%/*}/chrome-pipe"; fi
exec /usr/bin/chromium "\${args[@]}"
`, { flag: 'wx', mode: 0o700 });
}

function verifyOutput(output, width, height) {
  const size = statSync(output).size;
  assert.ok(size >= 16 && size <= 16 * MiB, 'MP4 size');
  const probe = spawnSync('/usr/bin/ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-count_frames',
    '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames',
    '-of', 'json', output], { timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 });
  assert.ok(!probe.error && probe.status === 0 && probe.stderr.length === 0, 'MP4 probe failed');
  const { format, streams } = JSON.parse(probe.stdout);
  assert.ok(format.format_name.split(',').includes('mp4') && streams.length === 1, 'Expected one MP4 stream');
  const [stream] = streams;
  const frames = Number(stream.nb_read_frames);
  const duration = Number(format.duration);
  assert.ok(stream.codec_type === 'video' && stream.codec_name === 'h264' &&
    stream.width === width && stream.height === height && stream.avg_frame_rate === '24/1' &&
    Number.isSafeInteger(frames) && frames >= 1 && frames <= 240 && Math.abs(duration - frames / 24) < 0.002,
  'Expected silent H.264 at 24 fps and at most 240 frames');
  const bytes = readFileSync(output);
  assert.ok(bytes.length === size && bytes.toString('ascii', 4, 8) === 'ftyp');
  return bytes;
}

async function render(files) {
  const { parseHTML } = await import('linkedom');
  let width, height;
  for (const { path, bytes } of files) {
    if (!/\.(html|svg)$/i.test(path)) continue;
    const { document } = parseHTML(decoder.decode(bytes));
    // Scope the dev adapter to visual source. The actual MP4 stream check, not
    // markup inspection, enforces silence even for dynamically created elements.
    assert.ok(!document.querySelector('audio, video'), 'Audio/video markup is unsupported');
    if (path !== 'index.html') continue;
    const root = document.querySelector('[data-composition-id]');
    assert.ok(root, 'Missing composition root');
    width = Number(root.getAttribute('data-width'));
    height = Number(root.getAttribute('data-height'));
    const duration = Number(root.getAttribute('data-duration'));
    assert.ok([width, height].every(n => Number.isInteger(n) && n >= 2 && n <= 1280 && n % 2 === 0) &&
      width * height <= 1280 * 720 && Number.isFinite(duration) && duration >= 1 / 24 && duration <= 10,
    'Expected declared even canvas and finite duration within dev limits');
  }

  const scratch = mkdtempSync('/tmp/hf-render-');
  try {
    const project = join(scratch, 'source');
    for (const { path, bytes } of files) {
      const target = join(project, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
    }
    const guard = join(scratch, 'chrome-guard');
    chromeGuard(guard);
    Object.assign(process.env, {
      HOME: scratch, TMPDIR: scratch, XDG_CONFIG_HOME: join(scratch, 'config'),
      HYPERFRAMES_CACHE_DIR: join(scratch, 'cache'), HYPERFRAMES_BROWSER_PATH: guard,
      HYPERFRAMES_CHROME_SANDBOX: '1', PUPPETEER_DANGEROUS_NO_SANDBOX: 'false',
      HYPERFRAMES_FFMPEG_PATH: '/usr/bin/ffmpeg', HYPERFRAMES_FFPROBE_PATH: '/usr/bin/ffprobe',
    });
    const { createRenderJob, executeRenderJob, resolveConfig } = await import('@hyperframes/producer');
    const job = createRenderJob({
      fps: 24, format: 'mp4', quality: 'draft', workers: 1, hdrMode: 'force-sdr', strictness: 'strict',
      allowOutsideProjectAssets: false, includeOutsideScripts: false, maxRenderMs: 50_000,
      expectedOutputDimensions: { width, height },
      producerConfig: resolveConfig({ chromePath: guard, forceScreenshot: true,
        browserGpuMode: 'software', enableBrowserPool: false }),
    });
    const output = join(scratch, 'render.mp4');
    await executeRenderJob(job, project, output);
    assert.equal(job.status, 'complete');
    assert.ok(statSync(join(scratch, 'chrome-pipe')).isFile(), 'Chromium did not use the CDP pipe');
    return verifyOutput(output, width, height);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Reserve the original stdout for the protocol; library/logging output goes to stderr.
const send = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
try {
  const mode = process.argv[2];
  assert.ok(process.argv.length === 3 && ['preflight', 'render'].includes(mode));
  boundary();
  const bytes = await render(mode === 'preflight' ? [{ path: 'index.html', bytes: probePage }] : await readPacket());
  if (mode === 'preflight') send('HFREADY/1\n');
  else {
    send(`HFMP4/1 ${bytes.length} ${sha256(bytes)}\n`);
    await new Promise((resolve, reject) => send(bytes, error => error ? reject(error) : resolve()));
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
