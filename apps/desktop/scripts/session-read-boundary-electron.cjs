const { app, BrowserWindow, ipcMain } = require("electron");
const assert = require("node:assert/strict");
const { readFileSync, writeFileSync } = require("node:fs");
const { connect } = require("node:net");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const dir = process.cwd();
const { url, baseUrl, clientToken, workspaceId, sessionId, title, prompt, answer } = JSON.parse(readFileSync(join(dir, "input.json")));
assert.equal(process.versions.electron, "44.0.0");
const denied = error => ["EPERM", "EACCES"].includes(error?.code);
assert.ok(process.env.JW_TEST_V2_DENIED_READ);
assert.throws(() => readFileSync(process.env.JW_TEST_V2_DENIED_READ), denied);
for (const name of ["home", "appData", "userData", "sessionData", "crashDumps"]) app.setPath(name, join(dir, name));
app.setAppLogsPath(join(dir, "logs"));
app.setActivationPolicy("prohibited");
app.disableHardwareAcceleration();

async function until(label, probe, timeout) {
  const end = Date.now() + timeout;
  do {
    const result = await probe();
    if (result) return result;
    await delay(25);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${label}`);
}

async function run() {
  await new Promise((resolve, reject) => {
    const socket = connect({ host: "203.0.113.1", port: 443, timeout: 3000 });
    socket.once("connect", () => { socket.destroy(); reject(new Error("Electron escaped the outer network sandbox")); });
    socket.once("timeout", () => { socket.destroy(); reject(new Error("No native egress denial from Electron")); });
    socket.once("error", error => { if (denied(error)) resolve(); else reject(error); });
  });
  console.info("PASS Electron Main inherited macOS sandbox: external TCP and file canary denied");
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: {
    preload: join(__dirname, "session-read-boundary-preload.cjs"), partition: "session-read-boundary",
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } });
  const wc = win.webContents;
  const workspace = `${baseUrl}/workspace/${encodeURIComponent(workspaceId)}`;
  const capability = `${workspace}/session-read-capabilities`;
  const snapshot = `${workspace}/sessions/${encodeURIComponent(sessionId)}/snapshot?limit=100`;
  const allowed = new Set([`GET ${url}`, `GET ${url}renderer.js`, `OPTIONS ${capability}`, `OPTIONS ${snapshot}`,
    `GET ${capability}`, `GET ${snapshot}`]);
  const blocked = [], reads = [];
  wc.session.webRequest.onBeforeRequest((r, done) => {
    const key = `${r.method} ${r.url}`;
    if (!allowed.has(key)) blocked.push(r.resourceType);
    done({ cancel: !allowed.has(key) });
  });
  wc.session.webRequest.onCompleted(r => {
    if (r.method === "GET" && [capability, snapshot].includes(r.url)) reads.push({ url: r.url, status: r.statusCode, cached: r.fromCache });
  });
  wc.session.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  wc.session.setPermissionCheckHandler(() => false);
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", e => e.preventDefault());
  wc.on("preload-error", (_e, _path, error) => { console.error(error); app.exit(1); });
  wc.on("render-process-gone", (_e, detail) => { console.error("Fixture renderer exited:", detail.reason); app.exit(1); });
  let infoReads = 0;
  ipcMain.handle("fixture:session-read-server-info", (event, ...args) => {
    assert.equal(event.sender, wc);
    assert.equal(event.senderFrame, wc.mainFrame);
    assert.equal(event.senderFrame.url, url);
    assert.deepEqual(args, []);
    infoReads++;
    return { running: true, baseUrl, clientToken };
  });
  await win.loadURL(url);
  const evaluate = js => wc.executeJavaScript(js);
  assert.equal(await evaluate(`typeof require + '/' + typeof process`), "undefined/undefined");
  await evaluate(`window.mountSessionReadBoundary(${JSON.stringify({ workspaceId, sessionId })})`);
  const inspect = () => evaluate(`(() => {
    const view = document.querySelector('section[aria-label="Read-only session"]');
    return { title: view?.querySelector('h1')?.textContent, status: view?.querySelector('[role="status"]')?.textContent,
      rows: Array.from(view?.querySelectorAll('ol > li') ?? [], li => Array.from(li.children, p => p.textContent)),
      alert: document.querySelector('[role="alert"]')?.textContent, controls: document.querySelectorAll('button, textarea, [contenteditable]').length };
  })()`);
  const waitForStatus = status => until(`rendered ${status}`, async () => {
    const state = await inspect();
    assert.equal(state.alert, undefined, `Unexpected read boundary alert while waiting for ${status}`);
    return state.status === status && state;
  }, 8000);
  const busy = await waitForStatus("busy");
  assert.equal(busy.title, title);
  assert.deepEqual(busy.rows[0], ["User", prompt]);
  assert.ok(!busy.rows.flat().includes(answer));
  assert.equal(busy.controls, 0);
  const busyReads = reads.filter(r => r.url === snapshot).length;
  assert.ok(busyReads >= 1);
  writeFileSync(join(dir, "busy"), "busy"); // Host may now release the held model response.

  const checkIdle = state => assert.deepEqual(state, {
    title, status: "idle", rows: [["User", prompt], ["Assistant", answer]], alert: undefined, controls: 0,
  });
  checkIdle(await waitForStatus("idle"));
  const idleReads = reads.length;
  assert.ok(reads.filter(r => r.url === snapshot).length > busyReads);
  await until("repeat poll", () => reads.length > idleReads, 5000);
  // Allow Chromium to deliver the completed response and React to commit it.
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  checkIdle(await inspect());
  assert.equal(infoReads, 1);
  assert.deepEqual(blocked, []);
  assert.deepEqual(reads, [{ url: capability, status: 200, cached: false },
    ...Array.from({ length: reads.length - 1 }, () => ({ url: snapshot, status: 200, cached: false }))]);
  writeFileSync(join(dir, "result.json"), JSON.stringify({ electron: process.versions.electron, snapshots: reads.length - 1 }));
  win.destroy();
  app.exit(0);
}
run().catch(error => { console.error(error); app.exit(1); });
