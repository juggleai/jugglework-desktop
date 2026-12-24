'use strict';

// Runs only in the already loaded renderer. The sole variable in the script
// sent to Electron is the host's bounded integer frame counter.
async function seekFrame(index) {
  const seconds = index / 24;
  if (document.querySelector('audio,video')) throw new Error('Unsupported media');
  if (index === 0) await document.fonts?.ready;

  // @hyperframes/engine 0.10.67 services/frameCapture.js: the bridge owns
  // all animation clocks; do not also advance its GSAP or CSS children.
  if (window.__hf != null) {
    if (typeof window.__hf.seek !== 'function') throw new Error('HyperFrames not ready');
    await window.__hf.seek(seconds);
    await window.__hfWaitForSeekCompletion?.();
    await window.__hf.colorGrading?.waitForActiveLuts?.();
  } else if (window.__timelines && Object.keys(window.__timelines).length) {
    const id = document.querySelector('[data-composition-id]')?.getAttribute('data-composition-id');
    const root = id && Object.hasOwn(window.__timelines, id) && window.__timelines[id];
    if (!root || typeof root.pause !== 'function' || typeof root.seek !== 'function') {
      throw new Error('Missing seekable root timeline');
    }
    root.pause();
    // GSAP returns the paused timeline, a thenable that waits for playback end.
    root.seek(seconds, false);
  } else {
    const animations = document.getAnimations();
    if (!animations.length) throw new Error('No seekable animation');
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = seconds * 1000;
    }
  }
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  return true;
}

function bitmap(image, width, height) {
  if (image.isEmpty()) throw new Error('Empty capture');
  const size = image.getSize();
  if (size.width === width * 2 && size.height === height * 2) {
    image = image.resize({ width, height, quality: 'best' });
  }
  const actual = image.getSize();
  if (actual.width !== width || actual.height !== height) throw new Error('Unexpected capture size');
  // NativeImage dimensions can be logical points. Verify the physical BGRA
  // representation independently; never truncate a higher-density bitmap.
  const buffer = image.toBitmap({ scaleFactor: 1 });
  if (!Buffer.isBuffer(buffer) || buffer.length !== width * height * 4) {
    throw new Error('Invalid BGRA bitmap');
  }
  return buffer;
}

// The owner must dispose of the page on failure: an outstanding Electron
// operation or sink write cannot itself be interrupted by this module.
async function captureFrames(wc, { width, height, duration, signal, writeFrame, fps = 24 }) {
  // Same development budget as apps/server/script/hyperframes-docker-worker.mjs.
  if (![12, 24].includes(fps) || ![width, height].every(n => Number.isInteger(n) && n >= 2 && n <= 1280 && n % 2 === 0)
      || width * height > 1280 * 720 || !Number.isFinite(duration) || duration < 1 / 24 || duration > 10) {
    throw new RangeError('Invalid canvas or duration');
  }
  if (typeof wc?.executeJavaScript !== 'function' || typeof wc.capturePage !== 'function'
      || typeof writeFrame !== 'function' || (signal !== undefined && !(signal instanceof AbortSignal))) {
    throw new TypeError('Invalid capture arguments');
  }

  async function step(run) {
    signal?.throwIfAborted();
    if (wc.isDestroyed?.()) throw new Error('WebContents destroyed');
    let timer, abort;
    const stop = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Frame step timed out')), 10000);
      abort = () => reject(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
    });
    try {
      const result = await Promise.race([stop, run()]);
      signal?.throwIfAborted();
      return result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }

  // Sample [0, duration) without accumulating floating-point increments.
  let index = 0;
  for (; index / fps < duration; index++) {
    const tick = index * (24 / fps);
    const ready = await step(() => wc.executeJavaScript(`(${seekFrame})(${tick})`));
    if (ready !== true) throw new Error('Frame seek failed');
    const image = await step(() => wc.capturePage(undefined, { stayHidden: true }));
    const buffer = bitmap(image, width, height);
    await step(() => writeFrame(buffer, index));
  }
  return index;
}

module.exports = { captureFrames };
