// Node-only supervisor. Even --help and invalid invocations must not start Electron.
const { spawn, spawnSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { parseArgs } = require('./meeting-share-bar-native-probe.model.cjs');
const emit = data => console.log(JSON.stringify(data));

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('node apps/desktop/scripts/meeting-share-bar-native-probe.cjs --allow-visible\n' +
      '  [--display-origin=x,y] [--first-click [--accept-first-mouse]] [--mac-fullscreen]\n' +
      'Opens and switches focus between fixture windows. See meeting-share-bar-native-probe.README.md.');
    return 0;
  }
  const options = parseArgs(args);
  if (!options) { emit({ error: 'invalid-arguments' }); return 2; }
  if (!options.visible) { emit({ error: 'visible-consent-required' }); return 2; }
  if (!['darwin', 'win32'].includes(process.platform) || (process.platform !== 'darwin' &&
      (options.fullscreen || options.acceptFirstMouse))) { emit({ error: 'unsupported-platform-or-option' }); return 2; }
  let electron;
  try {
    // Resolve the installed binary without importing Electron's downloader or honoring a dist override.
    electron = join(dirname(require.resolve('electron')), 'dist', process.platform === 'darwin' ?
      'Electron.app/Contents/MacOS/Electron' : 'electron.exe');
  } catch { /* missing local dev dependency */ }
  if (!electron || !existsSync(electron)) { emit({ error: 'electron-binary-unavailable' }); return 2; }

  const root = mkdtempSync(join(tmpdir(), 'jw-share-bar-probe-'));
  // Do not forward application, account, Chromium, or Node configuration.
  const env = Object.fromEntries(['PATH', 'HOME', 'SystemRoot', 'WINDIR',
    'USERPROFILE', 'LOCALAPPDATA', 'APPDATA'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  let result;
  let cleaned = true;
  try {
    for (const role of ['probe', 'target', 'tmp']) mkdirSync(join(root, role));
    env.TMPDIR = env.TEMP = env.TMP = join(root, 'tmp');
    if (process.platform === 'darwin' && spawnSync('/usr/bin/xcode-select', ['-p'], {
      env, stdio: 'ignore', timeout: 2_000,
    }).status === 0) {
      const compile = spawnSync('/usr/bin/xcrun', ['clang', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreGraphics',
        join(__dirname, 'meeting-share-bar-native-probe.m'), '-o', join(root, 'native-probe')],
      { env, stdio: 'ignore', timeout: 30_000 });
      if (compile.status === 0) env.JW_SHARE_PROBE_MAC_HELPER = join(root, 'native-probe');
    }
    result = await new Promise(resolve => {
      const child = spawn(electron, [join(__dirname, 'meeting-share-bar-native-probe.electron.cjs'),
        `--user-data-dir=${join(root, 'probe')}`, ...args], {
        env: { ...env, JW_SHARE_PROBE_ROOT: root }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      let reason;
      let force;
      let finished = false;
      const stop = why => {
        if (reason) return;
        reason = why;
        if (child.connected) child.send({ stop: true }, () => {});
        force = setTimeout(() => child.kill(), 4_000);
      };
      const onSignal = () => stop('interrupted');
      const deadline = setTimeout(() => stop('supervisor-timeout'), 70_000);
      process.on('SIGINT', onSignal);
      process.on('SIGTERM', onSignal);
      child.on('error', () => { reason ??= 'electron-launch-failed'; });
      child.on('message', message => {
        if (message?.record) emit(message.record);
        if (message?.finished === true) finished = true;
      });
      child.on('close', code => {
        clearTimeout(deadline);
        clearTimeout(force);
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        if (reason) emit({ error: reason });
        else if (code === null) emit({ error: 'electron-exited-by-signal' });
        else if (!finished) emit({ error: 'electron-exited-before-report' });
        resolve(reason || !finished ? 1 : (code ?? 1));
      });
    });
  } finally {
    try { rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); }
    catch { cleaned = false; }
    emit({ cleanup: { tempProfilesRemoved: cleaned } });
  }
  return cleaned ? result : 1;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => {
  emit({ error: 'probe-launcher-failed' });
  process.exitCode = 1;
});
