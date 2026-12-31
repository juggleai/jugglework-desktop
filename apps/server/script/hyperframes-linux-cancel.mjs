// From the repo root: node apps/server/script/hyperframes-linux-cancel.mjs /path/to/verified-seccomp.json [--manual]
// Default: inject the user-cancel action at the checkpoint. --manual: press Enter there.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, createWriteStream, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const image = 'sha256:705ced6b16477623dfb1d92bfe2d822fed7d151c4fee0e8fc6ba5b41605a319c';
const profileHash = 'cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849';
const fixtureHash = 'b32263be1b1e05bde704378b89e955b9298ec4b17021a3f3539e1b2b3af9f6f0';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const [profileArg, flag, ...extra] = process.argv.slice(2);
assert.ok(profileArg && (!flag || (flag === '--manual' && process.stdin.isTTY)) && !extra.length,
  'Usage: node hyperframes-linux-cancel.mjs VERIFIED_SECCOMP_JSON [--manual (TTY only)]');
const dir = dirname(fileURLToPath(import.meta.url));
const worker = join(dir, 'hyperframes-linux-cancel-worker.mjs');
const fixture = join(dir, 'hyperframes-smoke-fixture.html');
const profile = readFileSync(resolve(profileArg));
assert.equal(sha256(profile), profileHash);
assert.equal(sha256(readFileSync(fixture)), fixtureHash);
const docker = (...args) => execFileSync('docker', args, {
  encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
assert.equal(docker('image', 'inspect', '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', image), `${image} linux/arm64`);
assert.match(docker('version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'), /^linux\/arm64$/);

const run = mkdtempSync(join(tmpdir(), 'hf-linux-cancel-'));
const verifiedProfile = join(run, 'playwright-seccomp.json');
writeFileSync(verifiedProfile, profile, { flag: 'wx', mode: 0o600 });
console.log(`EVIDENCE_DIR ${run}`);
console.log(`PINNED image=${image} seccomp=${profileHash} fixture=${fixtureHash} engine=${docker('version', '--format', '{{.Server.Version}}')}`);

async function trial(mode) {
  const name = `hf-linux-cancel-${mode}-${randomUUID()}`;
  const partial = join(run, `${mode}.partial`);
  const published = join(run, `${mode}.mp4`);
  const log = openSync(join(run, `${mode}.log`), 'wx', 0o600);
  const args = ['create', '--pull=never', '--name', name, '--init', '--network=none', '--read-only',
    '--tmpfs', '/tmp:rw,nosuid,nodev,exec,size=512m', '--cap-drop=ALL', '--cap-add=SYS_CHROOT',
    '--security-opt=no-new-privileges', '--security-opt', `seccomp=${verifiedProfile}`, '--user', '65534:65534',
    '--mount', `type=bind,src=${worker},dst=/opt/hyperframes-smoke/hyperframes-linux-cancel-worker.mjs,readonly`,
    '--mount', `type=bind,src=${fixture},dst=/opt/hyperframes-smoke/hyperframes-smoke-fixture.html,readonly`,
    image, 'timeout', '-k', '5', '60', 'node', 'hyperframes-linux-cancel-worker.mjs', mode];
  let container, child, exited, staged, watchdog, manual, failure, checkpoint, verified, cancelledAt;
  const evidence = (line) => { writeFileSync(log, `${line}\n`); console.log(line); };
  const remove = () => {
    if (!container) return;
    docker('rm', '-f', container);
    assert.equal(docker('ps', '-aq', '--no-trunc', '--filter', `id=${container}`), '');
    evidence(`REMOVED mode=${mode} id=${container}`);
    container = undefined;
  };
  const cancel = (source) => {
    assert.ok(checkpoint && !cancelledAt);
    cancelledAt = performance.now(); // Latch cancellation before signaling; never clear it.
    assert.equal(existsSync(published), false);
    evidence(`USER_CANCEL source=${source} scope=container signal=SIGKILL id=${container}`);
    // Kill the container's PID namespace (including reparented Chromium helpers),
    // rather than just killing docker start, the worker, or its process group.
    assert.equal(docker('kill', '--signal=KILL', container), container);
  };
  const stopOnError = (error) => {
    failure ??= error;
    try { remove(); } catch (cleanupError) { console.error(cleanupError); }
    child?.kill('SIGKILL');
  };
  const interrupt = () => stopOnError(new Error('Host interrupted'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    evidence(`DOCKER ${JSON.stringify(['docker', ...args])}`);
    container = docker(...args);
    assert.match(container, /^[\da-f]{64}$/);
    child = spawn('docker', ['start', '-a', container], { stdio: ['ignore', 'pipe', 'pipe'] });
    exited = once(child, 'close');
    staged = pipeline(child.stdout, createWriteStream(partial, { flags: 'wx', mode: 0o600 }));
    const lines = createInterface({ input: child.stderr, crlfDelay: Infinity });
    lines.on('line', (line) => {
      writeFileSync(log, `${line}\n`);
      try {
        if (line.startsWith('VERIFIED ')) verified = JSON.parse(line.slice('VERIFIED '.length));
        if (!line.startsWith('CANCEL_READY ')) return;
        assert.equal(mode, 'cancel');
        assert.equal(checkpoint, undefined);
        checkpoint = JSON.parse(line.slice('CANCEL_READY '.length));
        console.log(line);
        const top = docker('top', container, '-eo', 'pid,ppid,stat,comm');
        evidence(`DOCKER_TOP before cancellation\n${top}`);
        for (const comm of [checkpoint.worker.comm, 'chromium', 'ffmpeg']) {
          assert.ok(top.split('\n').slice(1).some((row) => row.trim().split(/\s+/).at(-1) === comm));
        }
        if (flag === '--manual') {
          manual = createInterface({ input: process.stdin, output: process.stdout });
          console.log('按 Enter 取消当前渲染（30 秒检查点超时）。');
          manual.once('line', () => {
            try { cancel('enter'); } catch (error) { stopOnError(error); }
            finally { manual.close(); }
          });
          manual.once('SIGINT', interrupt);
        } else {
          cancel('scripted-checkpoint');
        }
      } catch (error) {
        stopOnError(error);
      }
    });
    watchdog = setTimeout(() => stopOnError(new Error('Host deadline exceeded')), 75_000);
    const [[code, signal]] = await Promise.all([exited, staged]);
    if (failure) throw failure;
    assert.equal(signal, null);
    const state = JSON.parse(docker('inspect', '--format', '{{json .State}}', container));
    assert.equal(state.Status, 'exited');
    assert.equal(state.Running, false);
    assert.equal(state.Pid, 0);
    assert.equal(state.OOMKilled, false);
    assert.equal(state.Error, '');
    const expectedExit = mode === 'cancel' ? 137 : 0;
    if (mode === 'cancel') assert.ok(cancelledAt, `Exited ${code} without a user-cancel request; see ${join(run, 'cancel.log')}`);
    assert.equal(code, expectedExit);
    assert.equal(state.ExitCode, expectedExit);
    evidence(`EXIT mode=${mode} state=${state.Status} pid=${state.Pid} code=${code} oom=${state.OOMKilled}` +
      (cancelledAt ? ` elapsed_ms=${Math.round(performance.now() - cancelledAt)}` : ''));
    if (mode === 'cancel') {
      assert.throws(() => docker('top', container, '-eo', 'pid,ppid,stat,comm'),
        (error) => error.status === 1 && /container .+ is not running/i.test(error.stderr));
      evidence('DOCKER_TOP after cancellation: daemon reports container is not running');
    }
    remove();

    const bytes = readFileSync(partial);
    if (mode === 'cancel') {
      assert.equal(verified, undefined);
      assert.equal(bytes.length, 0, 'Worker exposed bytes from a cancelled render');
      rmSync(partial);
      assert.equal(readdirSync(run).some((file) => file.startsWith('cancel.') && file !== 'cancel.log'), false);
      evidence('CANCELLED: stdout_bytes=0 published=false staging_removed=true');
    } else {
      assert.ok(!cancelledAt && verified && bytes.length > 0);
      assert.equal(bytes.length, verified.bytes);
      assert.equal(sha256(bytes), verified.sha256);
      renameSync(partial, published); // Publish only exact verified bytes, after clean teardown.
      evidence(`CONTROL_PUBLISHED bytes=${bytes.length} sha256=${verified.sha256} path=${published}`);
    }
  } finally {
    clearTimeout(watchdog);
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    manual?.close();
    try { remove(); } finally {
      child?.kill('SIGKILL');
      await Promise.allSettled([exited, staged]);
      rmSync(partial, { force: true });
      closeSync(log);
    }
  }
}

await trial('control');
await trial('cancel');
console.log(`PASS scope=container producer_abort_signal=false evidence=${run}`);
