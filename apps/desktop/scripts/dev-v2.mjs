// Interactive local launcher for the packaged single-input acceptance surface.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { acceptanceEnv, sandboxProfile } from './production-main-acceptance.mjs';
import { reapProcessGroup } from './real-engine-acceptance-helpers.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scripts, '../../..');
const pin = '52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815';
const sandbox = '/usr/bin/sandbox-exec';
const bundleName = 'JuggleWork Isolation Candidate';
const buildProfile = '(version 1) (allow default) (deny network*)';

export async function resolveCandidate(temp, override) {
  const filename = override ?? path.join(temp, 'opencode/opencode-v2.5.0-darwin-arm64/opencode');
  if (!path.isAbsolute(filename)) throw new Error('JUGGLEWORK_DEV_V2_BINARY must be an absolute path.');
  const candidate = await realpath(filename).catch(() => null);
  if (!candidate || !(await stat(candidate)).isFile()) {
    throw new Error(`OpenCode v2.5.0 candidate missing: ${filename}. Set JUGGLEWORK_DEV_V2_BINARY to the absolute path of the extracted official macOS arm64 binary.`);
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(candidate)) hash.update(chunk);
  if (hash.digest('hex') !== pin) throw new Error(`OpenCode v2.5.0 SHA-256 mismatch: ${filename}`);
  return candidate;
}

function start(command, args, options) {
  const child = spawn(command, args, { ...options, detached: true });
  // Track failures as values: a service can exit before its consumer is ready.
  const exit = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  child.stdin?.on('error', () => {});
  return { child, exit };
}

async function stop(job, graceful = () => job.child.kill('SIGTERM')) {
  if (!job?.child.pid) return false;
  graceful();
  const timer = new AbortController();
  try {
    const forced = await Promise.race([job.exit.then(() => false), delay(6000, true, { signal: timer.signal })]);
    const remaining = reapProcessGroup(job.child.pid);
    await job.exit;
    return forced || remaining;
  } finally { timer.abort(); }
}

const failure = (label, result) => new Error(`${label} failed (${result.error?.code ?? result.signal ?? result.code}).`);

export function windowLaunch(root, app, handoff, realHome) {
  const slot = path.join(path.dirname(handoff), 'opencode-v2-managed');
  const profile = sandboxProfile(root, realHome, app) +
    `\n(deny file-read* (subpath ${JSON.stringify(slot + '/host')}) (subpath ${JSON.stringify(slot + '/runtime/db')}))`;
  const env = acceptanceEnv(root, 0);
  delete env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT;
  delete env.NODE_EXTRA_CA_CERTS;
  return {
    args: ['-p', profile, path.join(app, 'Contents/MacOS', bundleName), '--no-sandbox', '--no-proxy-server',
      '--disable-gpu', `--user-data-dir=${path.join(root, 'input-profile')}`],
    env: { ...env, JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF: handoff },
  };
}

async function run() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('The v2 desktop launcher requires native macOS arm64. Use pnpm dev:v1 for the legacy launcher.');
  if (process.argv.length !== 2) throw new Error('Usage: pnpm dev (optional JUGGLEWORK_DEV_V2_BINARY=/absolute/path/to/opencode).');
  const interrupted = new AbortController();
  const sigint = () => { process.exitCode = 130; interrupted.abort(); };
  const sigterm = () => { process.exitCode = 143; interrupted.abort(); };
  process.on('SIGINT', sigint);
  process.on('SIGTERM', sigterm);
  let root, build, host, desktop;
  try {
    const realHome = await realpath(homedir());
    const temp = await realpath(execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', env: {} }).trim());
    const binary = await resolveCandidate(temp, process.env.JUGGLEWORK_DEV_V2_BINARY);
    interrupted.signal.throwIfAborted();
    root = await mkdtemp(path.join(temp, 'jw-packaged-v2-'));
    for (const dir of ['home','tmp','config','data','cache','state']) await mkdir(path.join(root, dir), { mode: 0o700 });
    const env = acceptanceEnv(root, 0);
    delete env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT;
    const buildEnv = { PATH: process.env.PATH, HOME: env.HOME, CFFIXED_USER_HOME: env.HOME, TMPDIR: env.TMPDIR,
      XDG_CONFIG_HOME: env.XDG_CONFIG_HOME, XDG_CACHE_HOME: env.XDG_CACHE_HOME, JUGGLEWORK_ELECTRON_BUILD: '1', CI: '1' };
    const step = async (label, command, args, { cwd = repo, capture = false } = {}) => {
      interrupted.signal.throwIfAborted();
      build = start(sandbox, ['-p', buildProfile, command, ...args], {
        cwd, env: buildEnv, stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
      });
      let stdout = '';
      const output = capture && new Promise(resolve => {
        build.child.stdout.on('data', chunk => { stdout += chunk; });
        build.child.stdout.once('close', resolve);
      });
      const signal = AbortSignal.any([interrupted.signal, AbortSignal.timeout(300000)]);
      const result = await waitFor(build.exit, signal);
      if (result.code !== 0) throw failure(label, result);
      if (reapProcessGroup(build.child.pid)) throw new Error(`${label} left subprocesses.`);
      await output;
      build = undefined;
      return stdout.trim();
    };
    console.info('[dev:v2] Building the isolated desktop locally (no downloads)…');
    // Build just the existing renderer pipeline and its shared contracts, not electron-build's legacy sidecars/release steps.
    const dist = path.join(root, 'renderer');
    // Invoke installed tools directly: a Corepack shim in the disposable HOME would try to bootstrap pnpm.
    const types = path.join(repo, 'packages/types');
    await step('Shared contracts build (requires installed workspace dependencies)', path.join(types, 'node_modules/.bin/tsup'), [], { cwd: types });
    await step('Electron renderer build', process.execPath, ['--input-type=module', '-e',
      'import { build } from "vite"; await build({ envFile: false, logLevel: "warn", build: { outDir: process.argv[1], emptyOutDir: true } });',
      dist], { cwd: path.join(repo, 'apps/app') });
    const app = await step('Isolated app build (requires local Bun and Electron)', '/bin/bash', [path.join(scripts, 'build-v2-macos-acceptance-app.sh'), binary, dist, root], { capture: true });
    const runDir = await mkdtemp(path.join(root, 'jw-v2-run-'));
    const server = path.join(app, 'Contents/Resources/sidecars/verified-workspace-server');
    host = start(server, ['provision'], { cwd: runDir, env, stdio: ['pipe', 'pipe', 'ignore'] });
    let ready;
    const records = new Promise(resolve => { ready = resolve; });
    let modelCalls;
    const lines = createInterface({ input: host.child.stdout });
    const drained = new Promise(resolve => lines.once('close', resolve));
    // Private stdio protocol only: never forward the capability token to the terminal.
    lines.on('line', line => {
      let record;
      try { record = JSON.parse(line); } catch { return; }
      if (Number.isInteger(record?.port) && record.port > 0 && record.port <= 65535 &&
          record.workspaceId === 'verified-input' && typeof record.collaboratorToken === 'string') ready(record);
      if (Number.isInteger(record?.modelCalls)) modelCalls = record.modelCalls;
    });
    const hostExit = host.exit.then(result => { throw failure('Verified Server', result); });
    const info = await waitFor(Promise.race([records, hostExit]), AbortSignal.any([interrupted.signal, AbortSignal.timeout(60000)]));
    const { port, workspaceId, collaboratorToken } = info;
    const signal = AbortSignal.any([interrupted.signal, AbortSignal.timeout(15000)]);
    // Direct loopback, without inherited proxy or redirect settings.
    const response = await createSession(info, signal);
    if (response.status !== 201) throw new Error(`Could not create isolated session (HTTP ${response.status}).`);
    const sessionId = response.body?.item?.id;
    if (typeof sessionId !== 'string' || !/^ses_[\w-]+$/.test(sessionId)) throw new Error('Invalid isolated session ID.');
    const handoff = path.join(runDir, 'host-state/verified-input-handoff.json');
    await writeFile(handoff, JSON.stringify({ port, workspaceId, collaboratorToken, sessionId }), { mode: 0o600, flag: 'wx' });
    interrupted.signal.throwIfAborted();
    const launch = windowLaunch(root, app, handoff, realHome);
    desktop = start(sandbox, launch.args, { cwd: root, env: launch.env, stdio: ['ignore', 'ignore', 'inherit'] });
    console.info(`[dev:v2] Verified OpenCode 2.5.0 is running (SHA-256 ${pin}).`);
    console.info('[dev:v2] Isolated single-turn window / local mock model: type "Synthetic isolated input" and click Send once. Close the window or press Ctrl+C to stop.');
    const result = await waitFor(Promise.race([desktop.exit, hostExit]), interrupted.signal);
    if (result.code !== 0) throw failure('Isolated desktop', result);
    if (await stop(host, () => host.child.stdin.end())) throw new Error('Verified Server required forced shutdown.');
    const stopped = await host.exit;
    if (stopped.code !== 0) throw failure('Verified Server shutdown', stopped);
    await drained;
    if (modelCalls !== 0 && modelCalls !== 1) throw new Error('Missing or invalid mock model call count.');
    console.info(`[dev:v2] Local mock model calls: ${modelCalls}.`);
    host = undefined;
  } catch (error) {
    if (!interrupted.signal.aborted) throw error;
  } finally {
    try {
      try { await Promise.all([stop(build), stop(desktop)]); }
      finally { await stop(host, () => host.child.stdin.end()); }
    } finally {
      if (root) {
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
        console.info('[dev:v2] Temporary app, profile and Server state removed.');
      }
      process.off('SIGINT', sigint);
      process.off('SIGTERM', sigterm);
    }
  }
}

async function waitFor(promise, signal) {
  signal.throwIfAborted();
  let abort;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', abort); }
}

function createSession({ port, workspaceId, collaboratorToken }, signal) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ title: 'Single input' });
    request({ hostname: '127.0.0.1', port, method: 'POST', agent: false, signal,
      path: `/workspace/${workspaceId}/sessions`, headers: { authorization: `Bearer ${collaboratorToken}`,
        'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, async response => {
      try {
        let raw = '';
        for await (const chunk of response.setEncoding('utf8')) {
          raw += chunk;
          if (raw.length > 16384) throw new Error('Unexpected isolated session response size.');
        }
        resolve({ status: response.statusCode, body: response.statusCode === 201 ? JSON.parse(raw) : null });
      } catch (error) { reject(error); }
    }).once('error', reject).end(payload);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await run(); }
  catch (error) { console.error(`[dev:v2] ${error.message}`); process.exitCode ||= 1; }
}
