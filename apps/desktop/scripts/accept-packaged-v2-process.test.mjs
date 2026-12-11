import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('Darwin evidence binds the mapped executable to a live child, not argv or a sibling tree', { skip: process.platform !== 'darwin' }, async () => {
  const script = fileURLToPath(new URL('./accept-packaged-v2-process.py', import.meta.url));
  const probe = (mode, pid, path) => JSON.parse(execFileSync('/usr/bin/python3', ['-I', script, mode, String(pid), path],
    { encoding: 'utf8', stdio: ['ignore','pipe','pipe'], timeout: 10000 }));
  const child = spawn('/bin/sleep', ['30'], { argv0: '/bin/ls' });
  const closed = once(child, 'close');
  try {
    const image = probe('descendant', process.pid, '/bin/sleep');
    assert.equal(image.pid, child.pid); assert.deepEqual(image, probe('self', child.pid, '/bin/sleep'));
    assert.equal(image.sha256, createHash('sha256').update(await readFile('/bin/sleep')).digest('hex'));
    assert.throws(() => probe('self', child.pid, '/bin/ls'));
    assert.throws(() => probe('descendant', child.pid, '/bin/sleep'));
  } finally { child.kill(); await closed; }
  assert.throws(() => probe('self', child.pid, '/bin/sleep'));
});
