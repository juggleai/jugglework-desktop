const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const test = require('node:test');
const entry = join(__dirname, 'meeting-share-bar-native-probe.cjs');
const run = (...args) => spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', timeout: 5_000 });

test('the Node entry does not launch Electron without explicit visible-run consent', () => {
  const result = run();
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).error, 'visible-consent-required');
});

test('help is available without launching Electron, and unknown arguments are not forwarded', () => {
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--allow-visible/);
  const invalid = run('--allow-visible', '--user-data-dir=existing');
  assert.equal(invalid.status, 2);
  assert.equal(JSON.parse(invalid.stdout).error, 'invalid-arguments');
  for (const args of [['constructor'], ['--accept-first-mouse'], ['--allow-visible', '--allow-visible']]) {
    const bad = run(...args);
    assert.equal(bad.status, 2);
    assert.equal(JSON.parse(bad.stdout).error, 'invalid-arguments');
  }
});

const model = () => require('./meeting-share-bar-native-probe.model.cjs');

test('button point uses content origin in DIPs and rejects a clipped or wrong DOM target', () => {
  const content = { x: -960, y: 690, width: 620, height: 56 };
  const button = { x: 310, y: 28, width: 560, height: 50, hit: true };
  assert.deepEqual(model().buttonPoint(content, button, 1), { x: -650, y: 718 });
  assert.equal(model().buttonPoint(content, button, 1.2), null);
  assert.equal(model().buttonPoint(content, { ...button, hit: false }, 1), null);
});

test('restored comparison window starts inside the selected work area and overlaps the expected button', () => {
  const area = { x: -1600, y: -100, width: 1600, height: 900 };
  const restored = model().restoredBounds(area);
  assert.deepEqual(restored, { x: -1290, y: 192, width: 980, height: 600 });
  assert.equal(model().contains(restored, { x: -800, y: 756 }), true);
  assert.equal(model().contains(restored, { x: -310, y: 756 }), false);
});

test('an observation is inconclusive if focus, overlap, placement, or window mode did not materialize', () => {
  const { caseIssues } = model();
  const state = {
    target: { alwaysOnTop: false, visible: true, minimized: false, onSelectedDisplay: true, overlapsButton: true,
      maximized: true, fullscreen: false, focused: true },
    bar: { visible: true, onSelectedDisplay: true, focused: false },
    anchorFocused: false,
    native: { status: 'ok', foreground: 'target' },
  };
  assert.deepEqual(caseIssues('maximized-foreground', state), []);
  assert.deepEqual(caseIssues('maximized-foreground', { ...state,
    target: { ...state.target, overlapsButton: false, onSelectedDisplay: false, maximized: false },
    native: { status: 'ok', foreground: 'neither' },
  }), ['different-display', 'no-button-overlap', 'wrong-window-mode', 'target-not-foreground']);
  assert.deepEqual(caseIssues('restored-inactive', { ...state, anchorFocused: true, target: { ...state.target, maximized: false } }),
    ['target-was-foreground']);
  assert.deepEqual(caseIssues('restored-inactive', { ...state, anchorFocused: false,
    target: { ...state.target, maximized: false, focused: false }, native: { status: 'ok', foreground: 'neither' },
  }), ['anchor-not-foreground']);
  assert.deepEqual(caseIssues('maximized-foreground', { ...state,
    bar: { ...state.bar, visible: false }, native: { status: 'unavailable' },
  }), []); // A hidden bar is a result, not a failed comparison setup.
});

test('only explicit native absence of the macOS target invalidates a same-display comparison', () => {
  const { caseIssues, nativeResult } = model();
  const state = {
    target: { alwaysOnTop: false, visible: true, minimized: false, onSelectedDisplay: true, overlapsButton: true,
      maximized: false, fullscreen: false, focused: false },
    bar: { visible: true, onSelectedDisplay: true, focused: false },
    anchorFocused: true,
  };
  for (const [label, barOnScreen, targetOnScreen, zOrder, frameCandidate, issues] of [
    ['both listed', true, true, 'bar-above-target', 'bar', []],
    ['target absent', true, false, 'unknown', 'unknown', ['target-not-visible']],
    ['target unknown', true, null, 'unknown', 'unknown', []],
    ['bar absent', false, true, 'unknown', 'unknown', []],
  ]) {
    const payload = { foreground: 'probe-app', barLayer: 3, targetLayer: targetOnScreen === null ? null : 0,
      barOnScreen, targetOnScreen, zOrder, frameCandidate };
    const native = nativeResult('darwin', payload);
    assert.deepEqual(native, { status: 'ok', ...payload }, label);
    assert.deepEqual(caseIssues('restored-inactive', { ...state, native }), issues, label);
  }
});

test('native payload only exposes allowlisted fields, and a mac frame result is not a hit test', () => {
  const { nativeResult } = model();
  const inputs = { foreground: 'target', zOrder: 'bar-above-target', hit: 'bar', targetTopmost: false,
    barTopmost: true, windowTitle: 'must never escape', pid: 999, barLayer: 3, targetLayer: 0,
    frameCandidate: 'bar' };
  assert.deepEqual(nativeResult('win32', inputs), { status: 'ok', foreground: 'target',
    zOrder: 'bar-above-target', hit: 'bar', targetTopmost: false, barTopmost: true });
  assert.deepEqual(nativeResult('darwin', { ...inputs, foreground: 'probe-app', barOnScreen: null, targetOnScreen: true }),
    { status: 'ok', foreground: 'probe-app', zOrder: 'bar-above-target', barLayer: 3, targetLayer: 0,
      barOnScreen: null, targetOnScreen: true, frameCandidate: 'bar' });
  assert.deepEqual(nativeResult('win32', { ...inputs, hit: 'foreign-window-id' }),
    { status: 'unavailable', reason: 'invalid-native-result' });
});
