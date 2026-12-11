import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolveCandidate, windowLaunch } from './dev-v2.mjs';

test('root dev starts the full desktop; the isolated v2 launcher is opt-in', async () => {
  const { scripts } = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts.dev, 'JUGGLEWORK_DEV_MODE=1 JUGGLEWORK_VIDEO_GENERATION_ENABLED=${JUGGLEWORK_VIDEO_GENERATION_ENABLED:-1} JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT=${JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT:-9823} pnpm --filter @jugglework/desktop dev');
  assert.equal(scripts['dev:v1'], 'pnpm run dev');
  assert.equal(scripts['dev:v2:isolated'], 'node apps/desktop/scripts/dev-v2.mjs');
});

test('candidate lookup rejects missing or altered binaries and does not fall back from an override', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'jw-dev-v2-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filename = path.join(root, 'opencode/opencode-v2.5.0-darwin-arm64/opencode');
  await assert.rejects(resolveCandidate(root), /candidate missing: .*opencode-v2\.5\.0-darwin-arm64.*JUGGLEWORK_DEV_V2_BINARY/);
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, 'not the pinned binary');
  await assert.rejects(resolveCandidate(root), /SHA-256 mismatch/);
  await assert.rejects(resolveCandidate(root, path.join(root, 'absent')), /candidate missing: .*absent/);
  await assert.rejects(resolveCandidate(root, 'opencode'), /must be an absolute path/);
});

test('window uses disposable profile and does not inherit debug flags, proxies or ordinary state', t => {
  const dirty = { JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: '9823', ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--inspect', HTTP_PROXY: 'http://example.invalid', JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF: '/wrong' };
  for (const [key, value] of Object.entries(dirty)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const root = '/tmp/disposable', app = `${root}/Candidate.app`, handoff = `${root}/run/host-state/verified-input-handoff.json`;
  const { args, env } = windowLaunch(root, app, handoff, '/Users/example');
  for (const key of Object.keys(dirty)) assert.equal(env[key], undefined, key);
  assert.equal(env.HOME, `${root}/home`);
  assert.equal(env.TMPDIR, `${root}/tmp`);
  assert.equal(env.JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF, handoff);
  assert.ok(args.includes(`--user-data-dir=${root}/input-profile`));
  assert.ok(!args.some(arg => arg.startsWith('--remote-debugging')));
});
