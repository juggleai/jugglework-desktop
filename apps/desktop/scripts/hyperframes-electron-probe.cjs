// macOS development experiment only. Never accepts project HTML or user assets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');

async function driver() {
  assert.equal(process.platform, 'darwin');
  const electron = require('electron');
  const base = path.join(require('node:os').tmpdir(), 'opencode');
  const root = fs.mkdtempSync(path.join(base, 'electron-hf-'));
  const sentinel = path.join(root, 'sentinel');
  const hits = [];
  const server = require('node:http').createServer((req, res) => {
    hits.push(req.url);
    res.end('ok');
  });
  try {
    fs.writeFileSync(sentinel, 'control');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    for (const mode of ['control', 'restricted']) {
      const dir = path.join(root, mode);
      fs.mkdirSync(dir);
      const argv = [electron, `--user-data-dir=${dir}`, '--use-mock-keychain', __filename];
      if (mode === 'restricted') argv.splice(0,argv.length,require('./hyperframes-electron-helper.cjs').buildHelper(root,electron),'--preflight');
      if (mode === 'restricted' && process.argv.includes('--trace')) argv.unshift('/usr/bin/xcrun','lldb','-b','-o','run','-k','bt 12','-k','process kill','--');
      const child = require('node:child_process').spawn(argv.shift(), argv, {
        detached: true, stdio: ['ignore', 'inherit', 'inherit'],
        env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, HF_MODE: mode, HF_PORT: String(server.address().port), HF_FILE: sentinel },
      });
      const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; } };
      const deadline = setTimeout(kill, 25000);
      try { assert.deepEqual(await once(child, 'exit'), [0, null], mode); assert(!process.argv.includes('--trace') || mode === 'control','diagnostic only'); }
      finally { clearTimeout(deadline); if (child.pid) kill(); }
      assert.deepEqual(hits.slice().sort(), ['/control/browser', '/control/node']);
      assert.equal(fs.readFileSync(sentinel, 'utf8'), 'control');
    }
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function probe() {
  const { app, BrowserWindow, session } = require('electron');
  const { HF_MODE: mode, HF_PORT: port, HF_FILE: file } = process.env;
  assert.match(mode, /^(control|restricted)$/);
  assert.match(port, /^\d+$/);
  const restricted = mode === 'restricted';
  app.enableSandbox();
  await app.whenReady();
  const url = `http://127.0.0.1:${port}/${mode}`;
  const read = () => fs.readFileSync(file, 'utf8');
  if (restricted) assert.throws(read, { code: /^(EPERM|EACCES)$/ });
  else assert.equal(read(), 'control');
  const node = await new Promise(resolve => {
    require('node:http').get(url + '/node', res => { res.resume(); resolve(res.statusCode); }).on('error', e => resolve(e.code));
  });
  console.log({ mode, node });
  if (restricted) assert.match(node, /^(EPERM|EACCES)$/);
  else assert.equal(node, 200);
  const isolated = session.fromPartition('hf-probe', { cache: false });
  assert(!isolated.isPersistent());
  // No request interception here: exercise Chromium's network service itself.
  const browser = await isolated.fetch(url + '/browser').then(r => r.status, e => e.message);
  console.log({ mode, browser });
  // ERR_FAILED can mean that Chromium's network service crashed.
  if (restricted) assert.match(browser, /^net::ERR_(NETWORK_ACCESS_DENIED|ACCESS_DENIED)$/);
  else assert.equal(browser, 200);
  const win = new BrowserWindow({ show: false, width: 320, height: 180, useContentSize: true,
    webPreferences: { session: isolated, offscreen: true, sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false, devTools: false } });
  const wc = win.webContents;
  try {
    await wc.loadURL('data:text/html,' + encodeURIComponent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{animation:test 1s steps(1) paused both}@keyframes test{from{background:red}50%,to{background:blue}}</style>`));
    assert(await wc.executeJavaScript('typeof require === "undefined" && typeof process === "undefined"'));
    for (const t of [0, 750, 0]) {
      await wc.executeJavaScript(`document.getAnimations()[0].currentTime=${t}; new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))`);
      const frame = await wc.capturePage(undefined, { stayHidden: true });
      assert(!frame.isEmpty());
      const pixels = frame.toBitmap();
      assert.deepEqual([...pixels.subarray(0, 4)], t ? [255,0,0,255] : [0,0,255,255]);
    }
    console.log(mode, 'offscreen seek 0/750/0 ms OK');
    let count = 0;
    await require('./hyperframes-electron-frames.cjs').captureFrames(wc, {
      width:320,height:180,duration:1,signal:AbortSignal.timeout(10000),
      async writeFrame(pixels,index) {
        assert.equal(index,count++);
        assert.deepEqual([...pixels.subarray(0,4)],index >= 12 ? [255,0,0,255] : [0,0,255,255]);
      }
    });
    assert.equal(count,24);
    console.log(mode,'24 frames OK');
  } finally {
    const destroyed = once(wc, 'destroyed');
    win.destroy();
    await destroyed;
  }
  assert(wc.isDestroyed());
}

if (process.versions.electron) {
  const { app } = require('electron');
  app.on('window-all-closed', () => {});
  probe().then(() => app.exit(0), e => { console.error(e); app.exit(1); });
} else driver().catch(e => { console.error(e); process.exitCode = 1; });
