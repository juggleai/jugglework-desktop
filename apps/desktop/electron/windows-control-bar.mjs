const labels = new Map([['notepad', '记事本'], ['paint', '画图'], ['mspaint', '画图'], ['calculator','计算器']]);
const timeoutMs = 3000;

function page(label, total) {
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>
      body { margin:0; height:100vh; display:flex; align-items:center; justify-content:center;
        gap:8px; background:#172033; color:white; font:14px 'Microsoft YaHei',sans-serif;
        user-select:none; overflow:hidden; white-space:nowrap }
      output { font:14px monospace; color:#a6e6ff }
      button { font:inherit; color:white; background:#354962; border:none; border-radius:5px;
        padding:5px 11px; cursor:pointer }
      #stop { background:#bb263c } button:hover { filter:brightness(1.25) }
    </style><body>${label}<output>0/${total}</output>
    <button id="pause">暂停</button><button id="take">接管</button><button id="stop">停止</button></body></html>`;
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

// This runs only in an isolated world. No page scripts, IPC, URL or title commands.
function install() {
  const buttons = ['pause', 'take', 'stop'].map(id => document.getElementById(id));
  let pending, wake;
  globalThis.nextClick = () => new Promise(resolve => {
    if (pending) {
      resolve(pending);
      pending = undefined;
    } else wake = resolve;
  });
  for (const button of buttons) {
    button.addEventListener('click', event => {
      if (!event.isTrusted || event.button !== 0 || !navigator.userActivation.isActive) return;
      // Coalesce repeated pauses, never overwrite a stop.
      if (pending !== 'stop') pending = button.id === 'stop' ? 'stop' : 'pause';
      if (wake) {
        wake(pending);
        pending = wake = undefined;
      }
    });
  }
  return true;
}

export function createControlBar({ BrowserWindow, screen, onPause, onStop }) {
  let current;

  function finish(session, notify) {
    if (!session || current !== session) return;
    current = undefined;
    clearTimeout(session.timer);
    session.reject(new Error('CONTROL_BAR_CLOSED'));
    try {
      if (session.win && !session.win.isDestroyed()) session.win.destroy();
    } finally {
      if (notify) onStop();
    }
  }

  async function listen(s) {
    while (current === s) {
      const action = await s.run('globalThis.nextClick()');
      if (current !== s) return;
      if (action !== 'pause') return s.stop();
      // Don't block the stop button on an asynchronous pause handler.
      Promise.resolve(onPause()).catch(s.stop);
    }
  }

  async function refresh(s) {
    s.updating = true;
    try {
      while (current === s && s.displayed !== s.verified) {
        const value = s.verified;
        s.timer = setTimeout(s.stop, timeoutMs);
        const text = `${value}/${s.total}`;
        if (await s.run(`document.querySelector('output').textContent = '${text}'`) !== text) return s.stop();
        clearTimeout(s.timer);
        s.displayed = value;
      }
    } catch {
      s.stop();
    } finally {
      s.updating = false;
    }
  }

  async function show(app, total) {
    if (current) throw new Error('CONTROL_BAR_BUSY');
    const label = typeof app === 'string' && labels.get(app.toLowerCase());
    if (!label || !Number.isSafeInteger(total) || total < 1 || total > 999999) {
      throw new Error('CONTROL_BAR_INVALID_INPUT');
    }
    const s = current = { total, verified: 0, displayed: 0 };
    s.stop = () => finish(s, true);
    const cancelled = new Promise((_, reject) => { s.reject = reject; });
    s.timer = setTimeout(s.stop, timeoutMs);

    async function open() {
      const area = screen.getPrimaryDisplay().workArea;
      const width = 360, height = 40;
      if (area.width < width || area.height < height) throw new Error('CONTROL_BAR_NO_SPACE');
      const win = s.win = new BrowserWindow({
        x: area.x + Math.floor((area.width - width) / 2), y: area.y, width, height,
        show: false, focusable: false, frame: false, skipTaskbar: true, alwaysOnTop: true,
        resizable: false, movable: false, minimizable: false, maximizable: false,
        fullscreenable: false, hasShadow: false, backgroundColor: '#172033',
        webPreferences: {
          sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
          webviewTag: false, devTools: false, navigateOnDragDrop: false,
        },
      });
      const wc = win.webContents;
      for (const event of ['closed', 'unresponsive', 'hide']) win.once(event, s.stop);
      for (const event of ['destroyed', 'render-process-gone', 'did-fail-load']) wc.once(event, s.stop);
      for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
        wc.on(event, e => e.preventDefault());
      }
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      const url = page(label, total);
      s.run = code => wc.executeJavaScriptInIsolatedWorld(1001, [{ code }], false);
      await win.loadURL(url);
      if (current !== s || wc.getURL() !== url) throw new Error('CONTROL_BAR_LOAD_FAILED');
      wc.once('did-start-navigation', s.stop);
      if (await s.run(`(${install})()`) !== true || current !== s) throw new Error('CONTROL_BAR_INIT_FAILED');
      listen(s).catch(s.stop);
      win.showInactive();
      if (!win.isVisible() || current !== s) throw new Error('CONTROL_BAR_NOT_VISIBLE');
      clearTimeout(s.timer);
      s.ready = true;
      if (s.verified) void refresh(s);
    }
    try {
      await Promise.race([cancelled, open()]);
    } catch (error) {
      s.stop();
      throw error;
    }
  }

  function progress(verified) {
    const s = current;
    if (!s || !Number.isSafeInteger(verified) || verified <= s.verified || verified > s.total) return;
    s.verified = verified;
    if (s.ready && !s.updating) void refresh(s);
  }

  return { show, progress, close: () => finish(current, false) };
}
