'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter, getEventListeners } = require('node:events');
const { Writable } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const limit = 16 * 1024 * 1024;
const { encodeFrames } = require('./hyperframes-electron-encode.cjs');

const frame = Buffer.alloc(16);
const options = {
  ffmpeg: path.resolve('mock encoder'), width: 2, height: 2,
  duration: 1 / 24, capture: write => write(frame, 0),
};
const hang = () => new Promise(() => {});

function mockEncoder(t, write = (_, __, cb) => setImmediate(cb)) {
  const child = new EventEmitter();
  child.stdin = new Writable({ highWaterMark: 1, write });
  child.kill = t.mock.fn(signal => {
    setImmediate(() => {
      assert.ok(fs.existsSync(child.output));
      child.reaped = true;
      child.emit('close', null, signal);
    });
    return true;
  });
  child.finish = (code, output) => {
    child.stdin.once('finish', () => {
      if (typeof output === 'number') fs.truncateSync(child.output, output);
      else fs.writeFileSync(child.output, output);
      child.emit('close', code, null);
    });
  };
  child.spawn = t.mock.method(childProcess, 'spawn', (_, args) => {
    child.output = args.at(-1);
    assert.ok(path.isAbsolute(child.output));
    const dir = path.dirname(child.output);
    t.after(() => assert.equal(fs.existsSync(dir), false));
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(child.output).mode & 0o777, 0o600);
    }
    return child;
  });
  return child;
}

function cleaned(child) {
  assert.equal(child.kill.mock.callCount(), 1);
  assert.equal(child.reaped, true);
  assert.ok(child.stdin.destroyed);
}

test('streams 24 frames under backpressure to a private, seekable, non-fragmented output', async t => {
  const seen = [];
  const child = mockEncoder(t, (data, _, cb) => setImmediate(() => {
    seen.push(data[0]);
    cb();
  }));
  child.finish(0, 'last');
  const result = await encodeFrames({ ...options, duration: 1, async capture(write) {
    fs.writeFileSync(child.output, 'partial');
    const buf = Buffer.alloc(16);
    for (let i = 0; i < 24; i++) {
      await write(buf.fill(i), i);
      assert.equal(seen[i], i);
    }
  } });
  assert.deepEqual(result, Buffer.from('last'));
  const [file, args, config] = child.spawn.mock.calls[0].arguments;
  assert.equal(file, options.ffmpeg);
  assert.equal(config.shell, false);
  assert.match(args.join(' '), /bgra -s:v 2x2 -framerate 24 -i pipe:0 -an/);
  assert.match(args.join(' '), /libx264 .*yuv420p -bf 0 -use_editlist 0 .* -f mp4 /);
  assert.doesNotMatch(args.join(' '), /pipe:1|frag_keyframe|empty_moov|default_base_moof/);
  assert.equal(args[args.indexOf('-fs') + 1], String(limit));
  assert.equal(config.stdio[1], 'ignore');
  assert.equal(child.kill.mock.callCount(), 0);
});

test('rejects invalid limits, relative path and pre-abort before spawn', async t => {
  const child = mockEncoder(t);
  for (const patch of [{ width: 1282 }, { height: 722 }, { width: 3 }, { height: 0 },
    { duration: NaN }, { duration: 0 }, { duration: 10.01 }, { ffmpeg: 'ffmpeg' },
    { signal: AbortSignal.abort() }]) {
    await assert.rejects(encodeFrames({ ...options, ...patch }));
  }
  assert.equal(child.spawn.mock.callCount(), 0);
});

for (const [name, capture, error] of [
  ['short buffer', write => write(frame.subarray(1), 0), /BGRA/],
  ['wrong index', write => write(frame, 1), /sequence/],
  ['missing frame', () => {}, /Expected/],
  ['extra frame', async write => { await write(frame, 0); await write(frame, 1); }, /sequence/],
  ['capture exception', () => { throw new Error('capture failed'); }, /capture failed/],
]) {
  test(`reaps child on ${name}`, async t => {
    const child = mockEncoder(t);
    await assert.rejects(encodeFrames({ ...options, capture }), error);
    cleaned(child);
  });
}

test('abort interrupts a blocked write and removes listener', async t => {
  const child = mockEncoder(t, () => {});
  const controller = new AbortController();
  const job = encodeFrames({ ...options, signal: controller.signal });
  controller.abort();
  await assert.rejects(job, { name: 'AbortError' });
  cleaned(child);
  assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
});

test('deadline covers stalled capture', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = mockEncoder(t);
  const job = encodeFrames({ ...options, capture: hang });
  t.mock.timers.tick(60_000);
  await assert.rejects(job, /timed out/);
  cleaned(child);
});

test('rejects oversized file during stalled capture', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const child = mockEncoder(t);
  const job = encodeFrames({ ...options, capture: hang });
  fs.truncateSync(child.output, limit + 1);
  t.mock.timers.tick(100);
  await assert.rejects(job, /16 MiB/);
  cleaned(child);
});

test('accepts exactly 16 MiB', async t => {
  mockEncoder(t).finish(0, limit);
  assert.equal((await encodeFrames(options)).length, limit);
});

test('rejects trailer overshoot before reading even after clean exit', async t => {
  mockEncoder(t).finish(0, limit + 1);
  const read = t.mock.method(fs, 'readSync');
  await assert.rejects(encodeFrames(options), /16 MiB/);
  assert.equal(read.mock.callCount(), 0);
});

test('cleans private directory on synchronous spawn failure', async t => {
  let dir;
  t.mock.method(childProcess, 'spawn', (_, args) => {
    dir = path.dirname(args.at(-1));
    throw new Error('spawn failed');
  });
  await assert.rejects(encodeFrames(options), /spawn failed/);
  assert.equal(fs.existsSync(dir), false);
});

test('never returns a short read', async t => {
  mockEncoder(t).finish(0, 'placeholder');
  t.mock.method(fs, 'readSync', () => 0);
  await assert.rejects(encodeFrames(options), /Incomplete/);
});

test('pipe failure during capture', async t => {
  const child = mockEncoder(t, (_, __, cb) => cb(new Error('EPIPE')));
  await assert.rejects(encodeFrames(options), /EPIPE/);
  cleaned(child);
});

test('rejects early exit even with output', async t => {
  const child = mockEncoder(t);
  const job = encodeFrames({ ...options, capture: hang });
  fs.writeFileSync(child.output, 'partial');
  child.emit('close', 0);
  await assert.rejects(job, /Incomplete/);
});

test('discards output on nonzero exit', async t => {
  const child = mockEncoder(t);
  child.finish(1, 'partial');
  await assert.rejects(encodeFrames(options), /exited: 1/);
});

test('rejects empty output on successful exit', async t => {
  const child = mockEncoder(t);
  child.finish(0, '');
  await assert.rejects(encodeFrames(options), /Incomplete/);
});
