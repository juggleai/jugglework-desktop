import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readSync, rmSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { boundary, checkStatus } from './checks.mjs';
import { request, reply, maxOutput } from './protocol.mjs';

const guard = join(import.meta.dirname, 'chrome-guard');
const ffmpeg = '/usr/bin/ffmpeg', ffprobe = '/usr/bin/ffprobe';

function run(bin, args) {
  const result = spawnSync(bin, ['-v', 'error', ...args], {
    timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024,
  });
  assert(!result.error && result.status === 0 && !result.stderr.length);
  return result.stdout.toString('utf8');
}

async function probeBrowser(filters) {
  const { default: puppeteer } = await import('puppeteer-core');
  const browser = await puppeteer.launch({ executablePath: guard, pipe: true, headless: true,
    timeout: 10000, protocolTimeout: 10000 });
  try {
    const page = await browser.newPage();
    assert.equal(await page.evaluate(() => document.URL), 'about:blank');
    const session = await browser.target().createCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const renderers = processInfo.filter(p => p.type === 'renderer');
    assert(renderers.length > 0);
    for (const { id } of renderers) {
      assert(Number.isSafeInteger(id) && id > 0);
      const status = readFileSync(`/proc/${id}/status`, 'utf8');
      assert(checkStatus(status, true) > filters); // inherited service filter alone is insufficient
      assert.match(status, /^NSpid:\s+\d+\s+\d+/m);
    }
  } finally {
    await browser.close();
  }
}

function verify(output, width, height) {
  const stat = lstatSync(output);
  assert(stat.isFile() && stat.size >= 16 && stat.size <= maxOutput);
  const { format, streams } = JSON.parse(run(ffprobe, ['-protocol_whitelist', 'file', '-count_frames',
    '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames',
    '-of', 'json', output]));
  assert(format.format_name.split(',').includes('mp4') && streams.length === 1);
  const [s] = streams;
  const n = Number(s.nb_read_frames);
  assert(s.codec_type === 'video' && s.codec_name === 'h264' && s.width === width && s.height === height &&
    s.avg_frame_rate === '24/1' && Number.isSafeInteger(n) && n >= 1 && n <= 240 &&
    Math.abs(Number(format.duration) - n / 24) < 0.002);
  const bytes = readFileSync(output);
  assert(bytes.length === stat.size && bytes.toString('latin1', 4, 8) === 'ftyp');
  return bytes;
}

async function handle(msg, tmp, filters) {
  Object.assign(process.env, {
    HOME: tmp, TMPDIR: tmp, XDG_CONFIG_HOME: join(tmp, 'config'), XDG_CACHE_HOME: join(tmp, 'cache'),
    HYPERFRAMES_CACHE_DIR: join(tmp, 'hf'), HYPERFRAMES_BROWSER_PATH: guard,
    HYPERFRAMES_CHROME_SANDBOX: '1', PUPPETEER_DANGEROUS_NO_SANDBOX: 'false',
    HYPERFRAMES_FFMPEG_PATH: ffmpeg, HYPERFRAMES_FFPROBE_PATH: ffprobe,
  });
  const manifest = new URL('./node_modules/@hyperframes/producer/package.json', import.meta.url);
  assert.equal(JSON.parse(readFileSync(manifest)).version, '0.10.67');
  const { parseHTML } = await import('linkedom');
  const { createRenderJob, executeRenderJob, resolveConfig } = await import('@hyperframes/producer');
  for (const fn of [parseHTML, createRenderJob, executeRenderJob, resolveConfig]) assert.equal(typeof fn, 'function');
  assert.match(run(ffmpeg, ['-encoders']), /\blibx264\b/);
  assert.match(run(ffprobe, ['-version']), /^ffprobe version/);
  const marker = join(tmp, 'chrome-pipe');
  await probeBrowser(filters);
  unlinkSync(marker);
  if (msg.preflight) return Buffer.from(JSON.stringify({ protocol: 1, isolated: true,
    engine: 'chromium', network: 'none', sandbox: true }));

  const { document } = parseHTML(msg.html);
  assert(!document.querySelector('audio, video'));
  const root = document.querySelector('[data-composition-id]');
  const [width, height, duration] = ['width','height','duration'].map(k => Number(root.getAttribute(`data-${k}`)));
  assert([width,height].every(n => Number.isInteger(n) && n >= 2 && n <= 1280 && n % 2 === 0));
  assert(width * height <= 1280 * 720 && duration >= 1 / 24 && duration <= 10);
  const project = join(tmp, 'source'), output = join(tmp, 'render.mp4');
  mkdirSync(project);
  writeFileSync(join(project, 'index.html'), msg.html, { flag: 'wx', mode: 0o600 });
  const job = createRenderJob({
    fps: 24, format: 'mp4', quality: 'draft', workers: 1, hdrMode: 'force-sdr', strictness: 'strict',
    allowOutsideProjectAssets: false, includeOutsideScripts: false, maxRenderMs: 50000,
    expectedOutputDimensions: { width, height },
    producerConfig: resolveConfig({ chromePath: guard, forceScreenshot: true,
      browserGpuMode: 'software', enableBrowserPool: false }),
  });
  await executeRenderJob(job, project, output, undefined, AbortSignal.timeout(50000));
  assert.equal(job.status, 'complete');
  assert(lstatSync(marker).isFile());
  return verify(output, width, height);
}

async function main() {
  process.umask(0o077);
  const filters = boundary();
  const fd = openSync('/dev/virtio-ports/hyperframes', 'r+');
  try {
    assert(fstatSync(fd).isCharacterDevice());
    const msg = request(buf => readSync(fd, buf));
    const tmp = mkdtempSync('/tmp/hf-');
    let payload;
    try {
      payload = await handle(msg, tmp, filters);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    assert.equal(boundary(), filters);
    assert(!process.exitCode);
    reply(payload, buf => writeSync(fd, buf));
  } finally {
    closeSync(fd);
  }
}

try {
  await main();
} catch {
  process.exit(1);
}
