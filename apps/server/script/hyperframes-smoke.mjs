// macOS: node apps/server/script/hyperframes-smoke.mjs
// Only the reviewed, repository-owned fixture is supported. Chrome's sandbox
// is not a host isolation boundary for rendering arbitrary HTML.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync, constants, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const version = '0.10.67';
const fps = 24;
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const fixture = readFileSync(new URL('./hyperframes-smoke-fixture.html', import.meta.url));
assert.equal(process.argv.length, 2, 'Usage: node apps/server/script/hyperframes-smoke.mjs (no inputs)');
assert.equal(process.platform, 'darwin', 'This smoke targets macOS with installed Google Chrome');
assert.notEqual(process.env.CODEX_SANDBOX, 'seatbelt', 'Producer 0.10.67 requests single-process Chrome under CODEX_SANDBOX=seatbelt; refusing');
assert.equal(createHash('sha256').update(fixture).digest('hex'),
  'b32263be1b1e05bde704378b89e955b9298ec4b17021a3f3539e1b2b3af9f6f0',
  'Smoke fixture changed: review it before updating the digest');

const findBinary = (name) => realpathSync(execFileSync('/usr/bin/which', [name], { encoding: 'utf8' }).trim());
const ffmpeg = findBinary('ffmpeg');
const ffprobe = findBinary('ffprobe');
const npm = findBinary('npm');
accessSync(chrome, constants.X_OK);
const temp = realpathSync(join(tmpdir(), 'opencode'));
assert.ok(statSync(temp).isDirectory(), `Expected the existing OpenCode temp directory: ${temp}`);
const runDir = mkdtempSync(join(temp, 'hyperframes-smoke-'));
const scratch = join(runDir, 'scratch');
mkdirSync(scratch);
console.log(`Smoke output directory: ${runDir}`);

try {
  // Use a fresh prefix, with no lifecycle scripts, Chromium download, or lockfile.
  execFileSync(process.execPath, [npm, 'install', '--prefix', scratch,
    '--ignore-scripts', '--no-package-lock', '--no-audit', '--no-fund',
    '--save-exact', '--cache', join(scratch, 'npm-cache'), `@hyperframes/producer@${version}`,
  ], { cwd: scratch, stdio: 'inherit', timeout: 120_000 });

  const project = join(scratch, 'fixture');
  mkdirSync(project);
  writeFileSync(join(project, 'index.html'), fixture);

  // Guard the actual exec, including Producer's direct startup probes and
  // retries, after Puppeteer has merged in its default arguments. The shim
  // uses exec so Chrome retains the CDP pipe FDs and receives shutdown signals.
  const guard = join(scratch, 'chrome-guard');
  const launchLog = join(runDir, 'chrome-launch.log');
  const shellQuote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  writeFileSync(guard, `#!/bin/bash
set -eu
args=()
for arg in "$@"; do
  case "\${arg%%=*}" in
    --no-sandbox|--disable-setuid-sandbox|--no-zygote|--single-process|--disable-gpu-sandbox|--disable-seccomp-filter-sandbox|--disable-namespace-sandbox|--disable-web-security|--disable-site-isolation-trials|--in-process-gpu|--remote-debugging-port)
      printf 'Refused Chrome argument: %s\\n' "$arg" | /usr/bin/tee -a ${shellQuote(launchLog)} >&2
      exit 64 ;;
    --disable-features|--disable-ipc-flooding-protection|--disable-popup-blocking|--disable-client-side-phishing-detection|--disable-prompt-on-repost|--autoplay-policy|--ignore-gpu-blocklist|--enable-unsafe-swiftshader)
      # Keep Chrome defaults, including site/iframe isolation and IPC limits.
      continue ;;
  esac
  args+=("$arg")
done
printf '%s\\n' '--- Chrome argv ---' "\${args[@]}" >> ${shellQuote(launchLog)}
exec ${shellQuote(chrome)} "\${args[@]}"
`, { mode: 0o700 });

  // Pin the installed binaries; keep Producer/Chrome temporary files with the run.
  Object.assign(process.env, {
    TMPDIR: scratch,
    HYPERFRAMES_CACHE_DIR: join(scratch, 'hf-cache'),
    HYPERFRAMES_BROWSER_PATH: guard,
    HYPERFRAMES_CHROME_SANDBOX: '1',
    HYPERFRAMES_FFMPEG_PATH: ffmpeg,
    HYPERFRAMES_FFPROBE_PATH: ffprobe,
    PUPPETEER_DANGEROUS_NO_SANDBOX: 'false',
  });
  const require = createRequire(join(scratch, 'package.json'));
  const producer = '@hyperframes/producer';
  const pkg = JSON.parse(readFileSync(join(scratch, 'node_modules', producer, 'package.json'), 'utf8'));
  assert.equal(pkg.version, version);
  console.log(`${producer}@${pkg.version}; ${execFileSync(chrome, ['--version'], { encoding: 'utf8' }).trim()}`);
  const { createRenderJob, executeRenderJob, resolveConfig } = await import(pathToFileURL(require.resolve(producer)));
  const job = createRenderJob({
    fps, format: 'mp4', quality: 'draft', workers: 1, hdrMode: 'force-sdr',
    allowOutsideProjectAssets: false, includeOutsideScripts: false,
    producerConfig: resolveConfig({ chromePath: guard, forceScreenshot: true, browserGpuMode: 'software', enableBrowserPool: false }),
  });
  const output = join(runDir, 'smoke.mp4');
  await executeRenderJob(job, project, output, undefined, AbortSignal.timeout(90_000));
  assert.equal(job.status, 'complete');
  const launches = readFileSync(launchLog, 'utf8');
  assert.match(launches, /^--remote-debugging-pipe$/m, 'Expected an actual Chrome capture launch via CDP pipe');
  assert.doesNotMatch(launches, /^Refused Chrome argument:/m);

  const probe = JSON.parse(execFileSync(ffprobe, [
    '-v', 'error', '-count_frames', '-show_entries',
    'format=format_name,duration,size:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames',
    '-of', 'json', output,
  ], { encoding: 'utf8', timeout: 15_000 }));
  assert.ok(probe.format.format_name.split(',').includes('mp4'));
  assert.ok(Math.abs(Number(probe.format.duration) - 1) <= 1 / fps);
  assert.ok(Number(probe.format.size) > 0);
  assert.deepEqual(probe.streams, [{
    codec_name: 'h264', codec_type: 'video', width: 320, height: 180,
    avg_frame_rate: `${fps}/1`, nb_read_frames: String(fps),
  }]);

  // Metadata alone could pass with a blank/frozen render. Sample the turquoise
  // tile at its starting and ending locations in the decoded first/last frame.
  const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', output,
    '-vf', `select=eq(n\\,0)+eq(n\\,${fps - 1})`, '-fps_mode', 'passthrough',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { timeout: 15_000 });
  assert.equal(raw.length, 2 * 320 * 180 * 3);
  const green = (frame, x) => raw[((frame * 180 + 90) * 320 + x) * 3 + 1];
  assert.ok(green(0, 52) > 180 && green(0, 252) < 80 &&
    green(1, 52) < 80 && green(1, 252) > 180, 'Decoded frames did not show the expected tile movement');
  writeFileSync(join(runDir, 'ffprobe.json'), `${JSON.stringify(probe, null, 2)}\n`);
  console.log(JSON.stringify(probe, null, 2));
  console.log(`PASS: ${output} (silent; tile movement verified)`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
