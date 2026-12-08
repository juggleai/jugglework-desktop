// Standalone Electron geometry comparison. Does not load JuggleWork or capture the screen.
const { app, BrowserWindow, screen } = require('electron');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const profile = mkdtempSync(join(tmpdir(), 'jw-annotation-bounds-'));
app.setPath('userData', profile);
app.on('window-all-closed', () => {});
const emit = record => console.log(JSON.stringify(record));
const close = win => { if (win && !win.isDestroyed()) win.destroy(); };

async function probe(display, reapply) {
  const common = {
    show: false, frame: false, hasShadow: false, skipTaskbar: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, transparent: true,
    backgroundColor: '#00000000', focusable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  };
  const samples = [];
  const canvas = new BrowserWindow({ ...common, ...display.bounds, enableLargerThanScreen: true });
  let toolbar;
  const sample = (phase, viewport) => samples.push({ phase, bounds: canvas.getBounds(),
    content: canvas.getContentBounds(), zoom: canvas.webContents.getZoomFactor(), ...(viewport ? { viewport } : {}) });
  const viewport = () => canvas.webContents.executeJavaScript('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');
  try {
    sample('constructed');
    const area = display.workArea;
    const width = Math.min(600, area.width);
    toolbar = new BrowserWindow({ ...common, x: Math.round(area.x + (area.width - width) / 2),
      y: area.y + 12, width, height: 52, ...(process.platform === 'win32' ? { parent: canvas } : {}) });
    toolbar.setContentProtection(true);
    canvas.setAlwaysOnTop(true, 'screen-saver');
    toolbar.setAlwaysOnTop(true, 'screen-saver', 1);
    canvas.setIgnoreMouseEvents(true, { forward: true });
    toolbar.setIgnoreMouseEvents(true);
    const blank = 'data:text/html,<!doctype html><title>Annotation geometry probe</title>';
    await Promise.all([canvas.loadURL(blank), toolbar.loadURL(blank)]);
    sample('loaded-hidden', await viewport());
    if (reapply) {
      canvas.setBounds(display.bounds);
      sample('reapplied-hidden');
    }
    toolbar.setFocusable(true);
    canvas.showInactive();
    toolbar.showInactive();
    if (process.platform !== 'darwin') canvas.blur();
    toolbar.moveTop();
    await delay(250);
    sample('shown', await viewport());
    return { mode: reapply ? 'explicit-setBounds' : 'baseline', samples };
  } finally {
    close(toolbar);
    close(canvas);
  }
}

const deadline = setTimeout(() => { emit({ error: 'geometry-probe-timeout' }); app.exit(1); }, 15_000);
app.whenReady().then(async () => {
  app.dock?.hide();
  // Coordinates select the display; do not print any identifier or monitor name.
  const origin = process.argv.find(arg => /^--display-origin=-?\d+,-?\d+$/.test(arg))?.split('=')[1];
  const display = origin ? screen.getAllDisplays().find(d => `${d.bounds.x},${d.bounds.y}` === origin) : screen.getPrimaryDisplay();
  if (!display) { emit({ error: 'display-not-found' }); return 1; }
  emit({ platform: process.platform, electron: process.versions.electron,
    display: { bounds: display.bounds, workArea: display.workArea, scaleFactor: display.scaleFactor },
    cases: [await probe(display, false), await probe(display, true)] });
  return 0;
}).then(code => { clearTimeout(deadline); app.exit(code); }, () => {
  clearTimeout(deadline);
  emit({ error: 'geometry-probe-failed' });
  app.exit(1);
});
