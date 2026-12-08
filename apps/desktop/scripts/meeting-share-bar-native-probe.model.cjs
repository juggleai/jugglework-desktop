function parseArgs(args) {
  const flags = new Map([['--allow-visible', 'visible'], ['--first-click', 'firstClick'],
    ['--mac-fullscreen', 'fullscreen'], ['--accept-first-mouse', 'acceptFirstMouse']]);
  const options = {};
  for (const arg of args) {
    const flag = flags.get(arg);
    if (flag && !options[flag]) options[flag] = true;
    else if (!options.origin && /^--display-origin=-?\d+,-?\d+$/.test(arg)) options.origin = arg.split('=')[1];
    else return null;
  }
  return !options.acceptFirstMouse || options.firstClick ? options : null;
}

function contains(rect, point) {
  return !!point && point.x >= rect.x && point.x < rect.x + rect.width &&
    point.y >= rect.y && point.y < rect.y + rect.height;
}

function restoredBounds(area) {
  const width = Math.min(980, area.width - 16);
  const height = Math.min(600, area.height - 16);
  return { x: area.x + Math.floor((area.width - width) / 2), y: area.y + area.height - height - 8, width, height };
}

function buttonPoint(content, button, zoom) {
  if (!button?.hit || zoom !== 1 || !contains(content, {
    x: content.x + button.x, y: content.y + button.y,
  }) || button.x < 0 || button.x >= button.width || button.y < 0 || button.y >= button.height) return null;
  return { x: content.x + Math.floor(button.x), y: content.y + Math.floor(button.y) };
}

function caseIssues(phase, { target, bar, native, anchorFocused }) {
  const issues = [];
  if (!target.visible || target.minimized || (native.status === 'ok' && native.targetOnScreen === false)) {
    issues.push('target-not-visible');
  }
  if (target.alwaysOnTop || native.targetTopmost || native.targetLayer > 0) issues.push('target-not-ordinary');
  if (!bar.onSelectedDisplay || !target.onSelectedDisplay) issues.push('different-display');
  if (!target.overlapsButton) issues.push('no-button-overlap');
  const fullscreen = phase === 'mac-fullscreen-foreground';
  if (target.fullscreen !== fullscreen || (!fullscreen && target.maximized !== phase.startsWith('maximized'))) {
    issues.push('wrong-window-mode');
  }
  const active = !phase.endsWith('-inactive');
  const nativeActive = native.status === 'ok' ? native.foreground === 'target' : target.focused;
  if (active && (!target.focused || !nativeActive || bar.focused || anchorFocused)) issues.push('target-not-foreground');
  if (!active && (target.focused || nativeActive)) issues.push('target-was-foreground');
  else if (!active && (!anchorFocused || bar.focused || native.foreground === 'bar')) issues.push('anchor-not-foreground');
  return issues;
}

function nativeResult(platform, value) {
  const invalid = { status: 'unavailable', reason: 'invalid-native-result' };
  if (!['target', platform === 'darwin' ? 'probe-app' : 'bar', 'neither'].includes(value?.foreground) ||
      !['bar-above-target', 'target-above-bar', 'unknown'].includes(value.zOrder)) return invalid;
  const base = { status: 'ok', foreground: value.foreground, zOrder: value.zOrder };
  if (platform === 'win32' && ['bar', 'target', 'other', 'none', 'not-sampled'].includes(value.hit) &&
      typeof value.targetTopmost === 'boolean' && typeof value.barTopmost === 'boolean') {
    return { ...base, hit: value.hit, targetTopmost: value.targetTopmost, barTopmost: value.barTopmost };
  }
  if (platform === 'darwin' && [value.barLayer, value.targetLayer].every(v => v === null || Number.isInteger(v)) &&
      [value.barOnScreen, value.targetOnScreen].every(v => v === null || typeof v === 'boolean') &&
      ['bar', 'target', 'neither', 'unknown', 'not-sampled'].includes(value.frameCandidate)) {
    return { ...base, barLayer: value.barLayer, targetLayer: value.targetLayer, barOnScreen: value.barOnScreen,
      targetOnScreen: value.targetOnScreen, frameCandidate: value.frameCandidate };
  }
  return invalid;
}

module.exports = { parseArgs, contains, restoredBounds, buttonPoint, caseIssues, nativeResult };
