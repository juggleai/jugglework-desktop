import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('MeetingWindowTracker display queries only synthetic window and display metadata', { skip: process.platform !== 'darwin' }, async (t) => {
  const output = mkdtempSync(join(tmpdir(), 'meeting-tracker-display-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const fixture = join(output, 'fixture.o');
  const tracker = join(output, 'MeetingWindowTracker');
  const file = path => fileURLToPath(new URL(path, import.meta.url));
  for (const args of [
    ['clang', '-c', file('./MeetingWindowTrackerDisplayFixture.c'), '-o', fixture],
    ['swiftc', '-O', file('../MeetingWindowTracker.swift'), fixture, '-o', tracker],
  ]) {
    const result = spawnSync('xcrun', args, { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  }

  const cases = [
    ['largest overlap beats the first intersecting display', '10', { displayId: 42 }],
    ['area beats width or the position of the window center', '17', { displayId: 90 }],
    ['window wholly on a display at negative coordinates', '11', { displayId: 42 }],
    ['edge contact alone is not overlap', '12', null],
    ['equal positive areas select the lower display ID', '13', { displayId: 42 }],
    ['empty window bounds', '14', null],
    ['no matching window in the query result', '15', null],
    ['no window metadata returned', '99', null],
    ['CG display enumeration fails', '16', null, { MEETING_TRACKER_FIXTURE_NO_DISPLAYS: '1' }],
  ];
  for (const [name, id, expected, env] of cases) {
    await t.test(name, () => {
      const result = spawnSync(tracker, ['display', id], { encoding: 'utf8', env: env ?? {}, timeout: 5_000 });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, `${JSON.stringify(expected)}\n`);
    });
  }

  await t.test('non-decimal, zero, overflowing, missing and extra arguments are usage errors', () => {
    for (const args of [['+10'], ['0xA'], ['0'], ['4294967296'], [], ['10', 'extra']]) {
      const result = spawnSync(tracker, ['display', ...args], { encoding: 'utf8', env: {}, timeout: 5_000 });
      assert.ifError(result.error);
      assert.equal(result.status, 2, result.stderr);
      assert.equal(result.stdout, '');
    }
  });
});
