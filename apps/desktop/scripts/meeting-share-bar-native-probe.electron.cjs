const { app, BrowserWindow, screen, session } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { buttonPoint, caseIssues, contains, nativeResult, parseArgs, restoredBounds } = require('./meeting-share-bar-native-probe.model.cjs');

const targetRole = process.env.JW_SHARE_PROBE_TARGET === '1';
const root = process.env.JW_SHARE_PROBE_ROOT;
const options = parseArgs(process.argv.slice(2).filter(arg => !arg.startsWith('--user-data-dir=')));
const profile = root && join(root, targetRole ? 'target' : 'probe');
if (!profile || !options?.visible || typeof process.send !== 'function' ||
    app.commandLine.getSwitchValue('user-data-dir') !== profile) {
  app.exit(2);
  return;
}

app.setName(targetRole ? 'Share Bar Probe Target' : 'Share Bar Native Probe');
app.setPath('appData', profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setAppLogsPath(join(profile, 'logs'));
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {});

const emit = record => { if (process.connected) process.send({ record }, () => {}); };
const mac = process.platform === 'darwin';
const platform = process.platform;
const sameDisplay = (bounds, display) => screen.getDisplayMatching(bounds).id === display.id;
const windows = [];
let targetProcess;
let stopping = false;
let activeHelper;
let fixtureSession;

async function stop(code, error) {
  if (stopping) return;
  stopping = true;
  clearTimeout(deadline);
  if (error && !targetRole) emit({ error });
  for (const win of windows) if (!win.isDestroyed()) win.destroy(); // full closes before mini, disposing the controller
  activeHelper?.kill();
  if (targetProcess && targetProcess.exitCode === null && targetProcess.signalCode === null) {
    const exited = new Promise(resolve => targetProcess.once('exit', resolve));
    if (targetProcess.connected) targetProcess.disconnect();
    if (!await Promise.race([exited.then(() => true), delay(1_000, false)])) {
      targetProcess.kill();
      await Promise.race([exited, delay(500)]);
    }
  }
  if (!process.connected) { app.exit(code); return; }
  const forceExit = setTimeout(() => app.exit(code), 500);
  // Flush the preceding IPC records before Electron exits (including on Windows GUI builds).
  process.send({ finished: true }, () => { clearTimeout(forceExit); app.exit(code); });
}

process.on('disconnect', () => void stop(targetRole ? 0 : 1, 'supervisor-disconnected'));
process.on('message', message => { if (!targetRole && message?.stop === true) void stop(1, 'probe-interrupted'); });
process.on('SIGINT', () => void stop(1, 'probe-interrupted'));
process.on('SIGTERM', () => void stop(1, 'probe-interrupted'));
const deadline = setTimeout(() => void stop(1, 'probe-timeout'), 60_000);

const base = { show: false, webPreferences: { sandbox: true, contextIsolation: true,
  nodeIntegration: false, backgroundThrottling: false } };
const barPage = `<title>Share Bar Probe</title><style>
  html,body { margin:0; height:100%; overflow:hidden; background:#164055; color:white; font:15px system-ui; }
  body { display:flex; align-items:center; justify-content:center; }
  button { -webkit-app-region:no-drag; height:40px; padding:0 22px; font:inherit; }
</style><button id="probe" type="button">Probe button (no action)</button>`;

async function createWindow(options, html) {
  const win = new BrowserWindow({ ...base, ...options, webPreferences: { ...base.webPreferences, session: fixtureSession } });
  windows.push(win);
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>${html}`));
  return win;
}

function changeFullscreen(win, enabled) {
  if (win.isFullScreen() === enabled) return Promise.resolve();
  const event = enabled ? 'enter-full-screen' : 'leave-full-screen';
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); win.removeListener(event, finish); resolve(); };
    // On timeout the sampling step reports the observed mode, not the requested one.
    const timer = setTimeout(finish, 3_000);
    win.once(event, finish);
    win.setFullScreen(enabled);
  });
}

function windowState(win) {
  return { bounds: win.getBounds(), visible: win.isVisible(), minimized: win.isMinimized(),
    maximized: win.isMaximized(), fullscreen: win.isFullScreen(), focused: win.isFocused(),
    alwaysOnTop: win.isAlwaysOnTop() };
}

function nativeId(win) {
  if (mac) return /^window:(\d+):\d+$/.exec(win.getMediaSourceId())?.[1]; // own CGWindowID; no capture API
  const handle = win.getNativeWindowHandle();
  return handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
}

async function runTarget() {
  const win = await createWindow({ title: 'Share Bar Probe Target', width: 300, height: 200 },
    '<title>Share Bar Probe Target</title><style>body{background:#eac886;font:16px system-ui}</style>' +
    '<p>Synthetic ordinary window — no meeting or media.</p>' +
    (options.firstClick ? '<p>After the terminal prints <b>firstClick: waiting</b>, click the blue fixture bar’s button once.</p>' : ''));
  win.on('closed', () => void stop(0));
  process.on('message', async message => {
    try {
      switch (message?.command) {
        case 'show-inactive': win.setBounds(message.bounds); win.showInactive(); break;
        case 'foreground': win.show(); win.focus(); break;
        case 'maximize': win.maximize(); break;
        case 'unmaximize': win.unmaximize(); break;
        case 'fullscreen': await changeFullscreen(win, true); break;
        case 'windowed': await changeFullscreen(win, false); break;
        case 'read': break;
        default: return;
      }
      process.send({ seq: message.seq, ...(message.command === 'read' ? { state: windowState(win) } : {}) });
    } catch { if (process.connected) process.send({ seq: message?.seq, failed: true }); }
  });
  process.send({ ready: true, id: nativeId(win) });
}

function connectTarget() {
  targetProcess = spawn(process.execPath, [__filename, `--user-data-dir=${join(root, 'target')}`, '--allow-visible',
    ...(options.firstClick ? ['--first-click'] : [])], {
    env: { ...process.env, JW_SHARE_PROBE_TARGET: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const child = targetProcess;
  child.on('error', () => void stop(1, 'target-launch-failed'));
  child.on('exit', () => void stop(1, 'target-exited-early'));
  let seq = 0;
  const exchange = (accept, request) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.off('message', receive); reject(new Error('target-ipc')); }, 5_000);
    const receive = message => {
      if (!accept(message)) return;
      clearTimeout(timer);
      child.off('message', receive);
      if (message.failed) reject(new Error('target-ipc'));
      else resolve(message);
    };
    child.on('message', receive);
    if (request) child.send(request, error => {
      if (!error) return;
      clearTimeout(timer);
      child.off('message', receive);
      reject(new Error('target-ipc'));
    });
  });
  return { ready: exchange(message => message?.ready), pid: child.pid, send(command, bounds) {
    const n = ++seq;
    return exchange(message => message?.seq === n, { seq: n, command, bounds });
  } };
}

async function sampleNative(bar, target, targetId, point) {
  const barId = nativeId(bar);
  if (!barId || !targetId) return { status: 'unavailable', reason: 'native-window-id-unavailable' };
  const binary = mac ? process.env.JW_SHARE_PROBE_MAC_HELPER :
    process.env.SystemRoot && join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (!binary) return { status: 'unavailable', reason: 'native-helper-unavailable' };
  const args = mac ? [] : ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', join(__dirname, 'meeting-share-bar-native-probe.ps1')];
  const nativePoint = !mac && point ? screen.dipToScreenPoint(point) : point;
  args.push(barId, String(process.pid), targetId, String(target.pid),
    nativePoint ? '1' : '0', String(nativePoint?.x ?? 0), String(nativePoint?.y ?? 0));
  return new Promise(resolve => {
    activeHelper = execFile(binary, args, { windowsHide: true, timeout: 4_000, maxBuffer: 4_096 }, (error, stdout) => {
      activeHelper = undefined;
      if (error) { resolve({ status: 'unavailable', reason: 'native-helper-failed-or-blocked' }); return; }
      try { resolve(nativeResult(platform, JSON.parse(stdout))); }
      catch { resolve({ status: 'unavailable', reason: 'invalid-native-result' }); }
    });
  });
}

async function runProbe() {
  const { installMeetingCompactWindow } = await import('../electron/meeting-compact-window.mjs');
  const display = options.origin ? screen.getAllDisplays().find(d => `${d.bounds.x},${d.bounds.y}` === options.origin) :
    screen.getPrimaryDisplay();
  if (!display || display.workArea.width < 340 || display.workArea.height < 220) return stop(2, 'display-unavailable-or-too-small');
  const { workArea } = display;
  emit({ probe: 'meeting-share-bar-native', platform, arch: process.arch, electron: process.versions.electron,
    display: { bounds: display.bounds, workArea, scaleFactor: display.scaleFactor }, acceptFirstMouse: !!options.acceptFirstMouse });

  const anchor = { x: workArea.x + 16, y: workArea.y + 16, width: 300, height: 180 };
  const main = await createWindow({ ...anchor, title: 'Share Bar Probe Focus Anchor' },
    '<title>Share Bar Probe Focus Anchor</title><p>Synthetic focus anchor. Close to stop the probe.</p>');
  const full = await createWindow({ ...anchor }, '<title>Share Bar Probe Full Placeholder</title>');
  const bar = await createWindow({ width: 260, height: 82, minWidth: 260, minHeight: 82, frame: false,
    resizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
    roundedCorners: true, backgroundColor: '#ffffff', ...(options.acceptFirstMouse ? { acceptFirstMouse: true } : {}) }, barPage);
  main.on('closed', () => void stop(1, 'anchor-closed'));
  let barFocusEvents = 0;
  bar.on('focus', () => barFocusEvents++);
  await bar.webContents.executeJavaScript(`(() => {
    const button = document.getElementById('probe');
    window.probeButtonEvents = { pointerdown: 0, click: 0 };
    for (const type of ['pointerdown', 'click']) button.addEventListener(type, event => {
      if (event.isTrusted && event.button === 0 &&
          (type === 'pointerdown' ? event.pointerType === 'mouse' : event.detail > 0)) window.probeButtonEvents[type]++;
    });
  })()`);
  const controller = installMeetingCompactWindow(main, full, bar, bounds => screen.getDisplayMatching(bounds).workArea, {
    screen, getDisplays: () => screen.getAllDisplays(), getDisplay: id => screen.getAllDisplays().find(d => d.id === id),
  });
  main.show();
  full.show();
  controller.markReady();
  controller.setSharing(true, { kind: 'screen', displayId: display.id }); // synthetic placement signal only
  main.show();
  // Start the child from our visible focus anchor. If the OS still declines activation later,
  // record the failed precondition rather than overriding OS foreground rules.
  const target = connectTarget();
  const { id: targetId } = await target.ready;

  const cases = [];
  async function observe(phase) {
    const targetState = (await target.send('read')).state;
    const button = await bar.webContents.executeJavaScript(`(() => {
      const el = document.getElementById('probe'), r = el.getBoundingClientRect();
      const x = Math.floor(r.x + r.width / 2), y = Math.floor(r.y + r.height / 2);
      return { x, y, width: innerWidth, height: innerHeight, hit: document.elementFromPoint(x, y) === el };
    })()`);
    const barState = windowState(bar);
    const point = buttonPoint(bar.getContentBounds(), button, bar.webContents.getZoomFactor());
    const record = { phase, bar: { ...barState, onSelectedDisplay: sameDisplay(barState.bounds, display),
      contentProtected: bar.isContentProtected(), domButtonAtCenter: button.hit, buttonPointDIP: point },
    target: { ...targetState, onSelectedDisplay: sameDisplay(targetState.bounds, display),
      overlapsButton: contains(targetState.bounds, point) }, anchorFocused: main.isFocused(),
    native: await sampleNative(bar, target, targetId, point) };
    record.setupIssues = caseIssues(phase, record);
    cases.push(record);
    emit(record);
    return record;
  }

  await target.send('show-inactive', restoredBounds(workArea));
  await delay(550);
  await observe('restored-inactive');
  await target.send('foreground');
  await delay(550);
  await observe('restored-foreground');
  await target.send('maximize'); // ordinary Windows Maximize / macOS Zoom, not fullscreen
  await delay(700);
  await observe('maximized-foreground');
  main.show();
  main.focus();
  await delay(550);
  await observe('maximized-inactive');
  await target.send('foreground');
  await delay(550);
  const before = await observe('maximized-refocused');

  if (options.firstClick) {
    if (before.setupIssues.length || !before.bar.visible || !before.bar.buttonPointDIP) {
      emit({ firstClick: { status: 'skipped', reason: 'click-preconditions-not-met' } });
    } else {
      const readButton = () => bar.webContents.executeJavaScript('({...window.probeButtonEvents})');
      const start = await readButton();
      const startFocus = barFocusEvents;
      emit({ firstClick: { status: 'waiting', seconds: 12, instruction: 'Click the fixture Probe button once with a physical mouse. Do not retry or click other windows.' } });
      await delay(12_000);
      const end = await readButton();
      emit({ firstClick: { status: 'observed', trustedPointerdowns: end.pointerdown - start.pointerdown,
        trustedClicks: end.click - start.click, barFocusEvents: barFocusEvents - startFocus, barFocusedAfter: bar.isFocused() } });
    }
  }

  await target.send('unmaximize');
  await target.send('foreground');
  await delay(700);
  await observe('restored-again-foreground');
  if (options.fullscreen) {
    await target.send('fullscreen');
    await delay(550);
    await observe('mac-fullscreen-foreground');
    await target.send('windowed');
  }
  const ordinary = cases.filter(record => record.phase !== 'mac-fullscreen-foreground');
  const setupComplete = ordinary.every(record => !record.setupIssues.length);
  const nativeAvailableForAllOrdinaryCases = ordinary.every(record => record.native.status === 'ok');
  const nativeOrderKnownForAllOrdinaryCases = ordinary.every(record => record.native.zOrder && record.native.zOrder !== 'unknown');
  const fullscreen = cases.find(record => record.phase === 'mac-fullscreen-foreground');
  emit({ summary: { setupComplete, nativeAvailableForAllOrdinaryCases, nativeOrderKnownForAllOrdinaryCases,
    macFullscreenSetupComplete: fullscreen ? !fullscreen.setupIssues.length : null, phases: cases.length } });
  return stop(setupComplete ? 0 : 1);
}

app.whenReady().then(() => {
  if (stopping) return;
  fixtureSession = session.fromPartition('share-bar-native-probe'); // no persist: prefix
  fixtureSession.setPermissionCheckHandler(() => false);
  fixtureSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  fixtureSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('data:') }));
  return targetRole ? runTarget() : runProbe();
}).catch(() => void stop(1, 'fixture-failed'));
