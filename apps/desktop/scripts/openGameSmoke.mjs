import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, webContents } from "electron";
import { createOpenGameRuntime } from "../electron/openGameRuntime.mjs";

async function run() {
  app.on("window-all-closed", () => {});
  const dir = mkdtempSync(path.join(tmpdir(), "jw-opengame-smoke-"));
  mkdirSync(path.join(dir, "profile", "Shared Dictionary", "cache"), { recursive: true });
  app.setPath("userData", path.join(dir, "profile"));
  await app.whenReady();
  const win = new BrowserWindow({ show: true });
  await win.loadURL("data:text/html,<title>OpenGame smoke</title>");
  win.show();
  const other = path.join(dir, "other");
  await mkdir(other);
  const runtime = createOpenGameRuntime({ getWindow: () => win, resolveWorkspace: async id => id === "other" ? other : dir,
    moduleRoot: fileURLToPath(new URL("../resources/openGame/", import.meta.url)) });
  const lease = randomUUID();
  try {
    const started = performance.now();
    assert.equal((await runtime.open("local", lease)).projects.length, 0);
    console.log("Cold service start (ms):", Math.round(performance.now() - started));
    const { project } = await runtime.act(lease, { kind: "remix", title: "Tidebreaker smoke" });
    runtime.layout(lease, { x: 0, y: 0, width: 800, height: 600 });
    const game = webContents.getAllWebContents().find(wc => wc.getURL().includes(".opengame.invalid/"));
    assert.ok(game);
    game.setBackgroundThrottling(false); // Run the animation check even on an occluded CI desktop.
    const inspect = js => game.executeJavaScript(js);
    for (let i = 0; i < 50 && await inspect("document.body.dataset.state") === "loading"; i++) await delay(60);
    assert.equal(await inspect("typeof window.__JUGGLEWORK_ELECTRON__"), "undefined");
    assert.equal(await inspect("typeof window.require"), "undefined");
    assert.equal(await inspect("OG_TUNE.speed"), 1);
    assert.equal(await inspect("document.body.dataset.state"), "title");
    await game.executeJavaScript('document.querySelector("#sound").click()', true);
    assert.equal(await inspect('document.querySelector("#sound").getAttribute("aria-pressed")'), "true");
    await inspect('document.querySelector("#start").click()');
    assert.equal(await inspect("document.body.dataset.state"), "playing");
    const timer = await inspect('document.querySelector("#time").textContent');
    for (let i = 0; i < 30 && await inspect('document.querySelector("#time").textContent') === timer; i++) await delay(100);
    assert.notEqual(await inspect('document.querySelector("#time").textContent'), timer);
    game.focus();
    game.sendInputEvent({ type: "keyDown", keyCode: "P" });
    game.sendInputEvent({ type: "keyUp", keyCode: "P" });
    await delay(100);
    assert.equal(await inspect("document.body.dataset.state"), "paused");
    await runtime.act(lease, { kind: "tune", id: project.id, speed: 1.6, revision: project.revision });
    assert.equal(await inspect("OG_TUNE.speed"), 1.6);
    await assert.rejects(runtime.act(lease, { kind: "tune", id: project.id, speed: 1.1, revision: project.revision }), /重新打开/);
    const zipPath = path.join(dir, "game.zip");
    const showSaveDialog = dialog.showSaveDialog;
    try {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: zipPath });
      assert.equal((await runtime.act(lease, { kind: "export", id: project.id })).exported, true);
    } finally { dialog.showSaveDialog = showSaveDialog; }
    const unpacked = path.join(dir, "unpacked");
    for (const [name, data] of Object.entries(unzipSync(await readFile(zipPath)))) {
      const dest = path.join(unpacked, name);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, data);
    }
    const offline = new BrowserWindow({ show: false, webPreferences: { partition: "opengame-export-smoke", sandbox: true } });
    offline.webContents.session.webRequest.onBeforeRequest((d, reply) => reply({ cancel: /^(?:https?|wss?):/.test(d.url) }));
    await offline.loadFile(path.join(unpacked, "index.html"));
    assert.equal(await offline.webContents.executeJavaScript("OG_TUNE.speed"), 1.6);
    await offline.webContents.executeJavaScript('document.querySelector("#start").click()');
    assert.equal(await offline.webContents.executeJavaScript("document.body.dataset.state"), "playing");
    offline.destroy();
    runtime.close(lease);
    await assert.rejects(runtime.act(lease, { kind: "open", id: project.id }));
    const next = randomUUID();
    assert.equal((await runtime.open("local", next)).projects[0].speed, 1.6);
    assert.equal(JSON.parse(await readFile(path.join(dir, "OpenGame/games", project.id, "game.json"))).remixState.params.speed, 1.6);
    const otherLease = randomUUID();
    assert.equal((await runtime.open("other", otherLease)).projects.length, 0);
    await assert.rejects(runtime.act(otherLease, { kind: "open", id: project.id }));
    console.log("PASS OpenGame workspace isolation, remix, sandbox, gameplay, keyboard pause, revision conflict, offline ZIP playback and restart");
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally { runtime.close(); win.destroy(); await rm(dir, { recursive: true, force: true, maxRetries: 4 }); app.exit(process.exitCode ?? 0); }
}
void run().catch(error => { console.error(error); app.exit(1); });
