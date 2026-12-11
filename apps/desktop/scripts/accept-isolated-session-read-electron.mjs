// Observer only: the production entry creates the window, preload and renderer.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const { app, BrowserWindow } = createRequire(import.meta.url)("electron");
const root = process.cwd();
const condition = process.argv.at(-1);
console.info(`STAGE Electron observer ${condition}`);
const denied = error => ["EPERM", "EACCES"].includes(error?.code);
assert.throws(() => readFileSync(path.join(root, "denied-read")), denied);
const windows = [], errors = [];
app.on("browser-window-created", (_event, win) => {
  windows.push(win);
  win.webContents.on("console-message", (_event, details) => {
    if (details.level === "error") { errors.push(details.message); console.info(details.message); }
  });
  win.webContents.on("did-finish-load", () => console.info("STAGE isolated document loaded"));
});
app.setActivationPolicy("prohibited");
app.disableHardwareAcceleration();
// Install the product profile paths before waiting on anything asynchronous.
const launching = import(pathToFileURL(path.join(root, "stage/desktop/electron/main.mjs")).href);
void launching.catch(error => { console.error(error.message); app.exit(1); });
await new Promise((resolve, reject) => {
  const socket = connect({ host: "203.0.113.1", port: 443, timeout: 2000 });
  socket.once("connect", () => { socket.destroy(); reject(Error("Electron escaped OS sandbox")); });
  socket.once("timeout", () => { socket.destroy(); reject(Error("No OS sandbox denial")); });
  socket.once("error", error => denied(error) ? resolve() : reject(error));
});
await launching;
console.info("STAGE production entry loaded");

async function observe() {
  await app.whenReady();
  console.info("STAGE Electron ready");
  for (let i = 0; i < 320 && !BrowserWindow.getAllWindows()[0]?.isVisible(); i++) await delay(50);
  const [win] = BrowserWindow.getAllWindows();
  assert.ok(win);
  assert.equal(win.isVisible(), true);
  const wc = win.webContents;
  const prefs = wc.getLastWebPreferences();
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(wc.session.isPersistent(), false);
  assert.ok(app.getPath("userData").startsWith(path.join(root, "tmp", "jugglework-session-read-")));
  assert.ok(wc.getURL().endsWith("/isolated-session-read.html"));
  assert.throws(() => readFileSync(path.join(root, "stage/desktop/electron/main-legacy.mjs")), denied);
  const inspect = () => wc.executeJavaScript(`(() => ({
    legacy: typeof window.__JUGGLEWORK_ELECTRON__, node: typeof require,
    bridge: Object.keys(window.__JUGGLEWORK_ISOLATED_SESSION_READ__ ?? {}).sort(),
    inputBridge: Object.keys(window.__JUGGLEWORK_ISOLATED_SESSION_INPUT__ ?? {}),
    ids: Array.from(document.querySelectorAll('ol > li'), row => row.dataset.messageId),
    state: document.querySelector('section[aria-label="Read-only session"] [role="status"]')?.textContent,
    rows: Array.from(document.querySelectorAll('ol > li'), row => Array.from(row.children, p => p.textContent)),
    alert: document.querySelector('[role="alert"]')?.textContent,
    controls: document.querySelectorAll('input, textarea, [contenteditable]').length,
    text: document.body.textContent,
  }))()`);
  async function wait(predicate) {
    for (let i = 0; i < 240; i++) {
      const state = await inspect();
      if (predicate(state)) return state;
      await delay(50);
    }
    throw Error("Isolated read view did not reach expected state");
  }
  if (condition === "success") {
    const busy = await wait(s => s.state === "busy" && s.rows.length >= 1);
    assert.deepEqual(busy.rows[0], ["User", "Synthetic isolated input"]);
    writeFileSync(path.join(root, "busy"), "busy");
  }
  const writing = condition === "verified-input", reopened = condition === "input-restart";
  if (writing) {
    await wait(s => s.controls === 1 && s.rows.length === 0 && s.state === "idle");
    await wc.executeJavaScript("document.querySelector('textarea').focus()");
    await wc.insertText("Synthetic isolated input");
    const point = await wc.executeJavaScript(`(() => { const r = document.querySelector('form button').getBoundingClientRect(); return { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2) }; })()`);
    for (let i = 0; i < 2; i++) for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
  }
  const history = writing || reopened || condition === "success" || condition === "verified-restart";
  const state = history ? await wait(s => s.state === "idle" && s.rows.length === 2) :
    condition === "empty" ? await wait(s => s.text.includes("This workspace is read-only")) : await wait(s => s.alert?.includes("Could not verify"));
  assert.equal(state.legacy, "undefined");
  assert.equal(state.node, "undefined");
  assert.deepEqual(state.bridge, ["capability", "failed", "ready", "snapshot", "target"]);
  assert.deepEqual(state.inputBridge, writing ? ["send"] : []);
  assert.equal(state.controls, writing ? 1 : 0);
  assert.equal(windows.length, 1);
  if (history) {
    if (writing || reopened || condition === "verified-restart") {
      const target = await wc.executeJavaScript("window.__JUGGLEWORK_ISOLATED_SESSION_READ__.target()");
      assert.equal(target.sessionId, readFileSync(path.join(root, "confirmed-id"), "utf8"));
    }
    assert.deepEqual(state.rows, [["User", "Synthetic isolated input"], ["Assistant", "Synthetic isolated answer"]]);
    if (writing || reopened) {
      assert.equal(new Set(state.ids).size, 2);
      for (const id of state.ids) assert.match(id, /^msg_[A-Za-z0-9_-]+$/);
      const file = path.join(root, "observed-message-ids");
      if (writing) writeFileSync(file, JSON.stringify(state.ids), { flag: "wx" });
      else assert.deepEqual(state.ids, JSON.parse(readFileSync(file, "utf8")));
    }
    assert.equal(state.alert, undefined);
    // A second poll must not add a duplicate row or reissue the prompt.
    await delay(3200);
    assert.deepEqual((await inspect()).rows, state.rows);
  } else {
    assert.equal(state.rows.length, 0);
    assert.equal(await wc.executeJavaScript("window.__JUGGLEWORK_ISOLATED_SESSION_READ__.snapshot().then(() => false, () => true)"), true);
  }
  assert.equal(errors.length, 0, "Unexpected renderer console error");
  writeFileSync(path.join(root, "observed"), condition);
  win.close();
}
// Electron waits for entry evaluation to finish before emitting ready.
void observe().catch(error => { console.error(error.message); app.exit(1); });
