'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FPS = 24;
const MAX_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

// Trusted process only. The caller verifies the executable and awaits each write.
async function encodeFrames({ ffmpeg, width, height, duration, signal, capture }) {
  if (!path.isAbsolute(ffmpeg) || typeof capture !== 'function') {
    throw new TypeError('Expected absolute ffmpeg path and capture function');
  }
  const valid = (n, max) => Number.isInteger(n) && n > 0 && n <= max && n % 2 === 0;
  if (!valid(width, 1280) || !valid(height, 720)) {
    throw new RangeError('Expected positive even dimensions up to 1280x720');
  }
  if (!Number.isFinite(duration) || duration <= 0 || duration > 10) {
    throw new RangeError('Expected duration in (0, 10] seconds');
  }
  signal?.throwIfAborted();
  const count = Math.ceil(duration * FPS);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperframes-'));
  try {
    const output = path.join(dir, 'output.mp4');
    const fd = fs.openSync(output, 'wx+', 0o600);
    try {
      await encodeToFile({ ffmpeg, width, height, count, capture, signal, output, fd });
      signal?.throwIfAborted();
      // -fs may overshoot by a packet and the MP4 trailer. Check before allocating.
      const size = checkedSize(fd);
      if (!size) throw new Error('Incomplete ffmpeg output');
      const result = Buffer.alloc(size);
      for (let offset = 0; offset < size;) {
        const n = fs.readSync(fd, result, offset, size - offset, offset);
        if (!n) throw new Error('Incomplete ffmpeg output');
        offset += n;
      }
      if (checkedSize(fd) !== size) throw new Error('Changed ffmpeg output');
      return result;
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function checkedSize(fd) {
  const { size } = fs.fstatSync(fd);
  if (size > MAX_BYTES) throw new RangeError('MP4 exceeds 16 MiB');
  return size;
}

async function encodeToFile({ ffmpeg, width, height, count, capture, signal, output, fd }) {
  // The host accepts neither edit lists (edts) nor reordered samples (ctts).
  const child = childProcess.spawn(ffmpeg, [
    '-nostdin', '-v', 'error', '-xerror', '-f', 'rawvideo', '-pix_fmt', 'bgra',
    '-s:v', `${width}x${height}`, '-framerate', String(FPS), '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-bf', '0', '-use_editlist', '0', '-fs', String(MAX_BYTES), '-f', 'mp4', '-y', output,
  ], { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });

  let next = 0;
  let writing = false;
  let ended = false;
  let closed = false;
  let failure;
  let rejectJob;
  const failed = new Promise((_, reject) => { rejectJob = reject; });
  function fail(error) {
    if (failure) return;
    failure = error || new Error('Encoding failed');
    rejectJob(failure);
  }
  const onAbort = () => fail(signal.reason);
  const done = new Promise(resolve => {
    child.once('close', (code, reason) => {
      closed = true;
      if (code !== 0 || reason) fail(new Error(`ffmpeg exited: ${reason || code}`));
      else if (!ended || !child.stdin.writableFinished) fail(new Error('Incomplete ffmpeg output'));
      resolve();
    });
  });
  child.on('error', fail);
  child.stdin.on('error', fail);

  async function writeFrame(frame, index) {
    if (failure) throw failure;
    if (ended || writing || index !== next || next >= count ||
        !Buffer.isBuffer(frame) || frame.length !== width * height * 4) {
      const error = new Error(`Invalid BGRA frame or sequence at ${next}`);
      fail(error);
      throw error;
    }
    writing = true;
    // Wait for the write callback even when write() returns true: capture may reuse frame.
    await new Promise((resolve, reject) => {
      child.stdin.write(frame, error => error ? reject(error) : resolve());
    });
    writing = false;
    next++;
  }

  async function feed() {
    await capture(writeFrame);
    if (failure) throw failure;
    if (writing || next !== count) throw new Error(`Expected ${count} frames, received ${next}`);
    ended = true;
    child.stdin.end();
    await done;
  }

  const timer = setTimeout(() => fail(new Error('Encoding timed out')), TIMEOUT_MS);
  const monitor = setInterval(() => {
    try { checkedSize(fd); } catch (error) { fail(error); }
  }, 100);
  try {
    signal?.addEventListener('abort', onAbort, { once: true });
    await Promise.race([failed, feed()]);
    if (failure) throw failure;
  } finally {
    clearInterval(monitor);
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    ended = true;
    if (!closed) {
      child.stdin.destroy();
      child.kill('SIGKILL');
      await done;
    }
  }
}

module.exports = { encodeFrames };
