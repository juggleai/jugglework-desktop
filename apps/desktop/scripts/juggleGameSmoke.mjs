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
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";

async function run() {
  app.on("window-all-closed", () => {});
  // Never let a stuck renderer hang CI: fail loudly after the budget instead.
  const watchdog = setTimeout(() => { console.error("FAIL smoke timed out"); app.exit(1); }, 180_000);
  watchdog.unref();
  const dir = mkdtempSync(path.join(tmpdir(), "jw-jugglegame-smoke-"));
  mkdirSync(path.join(dir, "profile", "Shared Dictionary", "cache"), { recursive: true });
  app.setPath("userData", path.join(dir, "profile"));
  await app.whenReady();
  const win = new BrowserWindow({ show: true });
  await win.loadURL("data:text/html,<title>JuggleGame smoke</title>");
  win.show();
  const other = path.join(dir, "other");
  await mkdir(other);
  const runtime = createJuggleGameRuntime({ getWindow: () => win, resolveWorkspace: async id => id === "other" ? other : dir,
    moduleRoot: fileURLToPath(new URL("../resources/juggleGame/", import.meta.url)) });
  const lease = randomUUID();
  try {
    const started = performance.now();
    assert.equal((await runtime.open("local", lease)).projects.length, 0);
    console.log("Cold service start (ms):", Math.round(performance.now() - started));
    const { project } = await runtime.act(lease, { kind: "remix", title: "Tidebreaker smoke" });
    runtime.layout(lease, { x: 0, y: 0, width: 800, height: 600 });
    const game = webContents.getAllWebContents().find(wc => wc.getURL().includes(".jugglegame.invalid/"));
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
    const tuned = await runtime.act(lease, { kind: "tune", id: project.id, speed: 1.6, revision: project.revision });
    assert.equal(await inspect("OG_TUNE.speed"), 1.6);
    await assert.rejects(runtime.act(lease, { kind: "tune", id: project.id, speed: 1.1, revision: project.revision }), /重新打开/);
    const zipPath = path.join(dir, "game.zip");
    const showSaveDialog = dialog.showSaveDialog;
    try {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: zipPath });
      assert.equal((await runtime.act(lease, { kind: "export", id: project.id, revision: tuned.project.revision })).exported, true);
    } finally { dialog.showSaveDialog = showSaveDialog; }
    const unpacked = path.join(dir, "unpacked");
    for (const [name, data] of Object.entries(unzipSync(await readFile(zipPath)))) {
      const dest = path.join(unpacked, name);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, data);
    }
    const offline = new BrowserWindow({ show: false, webPreferences: { partition: "jugglegame-export-smoke", sandbox: true } });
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
    assert.equal(JSON.parse(await readFile(path.join(dir, "JuggleGame/games", project.id, "game.json"))).remixState.params.speed, 1.6);
    const otherLease = randomUUID();
    assert.equal((await runtime.open("other", otherLease)).projects.length, 0);
    await assert.rejects(runtime.act(otherLease, { kind: "open", id: project.id }));

    // A second template proves the library is not hardcoded to a single game.
    // Opening another workspace replaced the current context, so reopen ours.
    const again = randomUUID();
    await runtime.open("local", again);
    console.log("step: template library");
    const library = await runtime.act(again, { kind: "templates" });
    assert.deepEqual(library.templates.map(entry => entry.id).sort(), ["arcade-2d", "arkanoid-blocks", "tidebreaker", "tilt-temple"]);
    assert.equal(library.templates.find(entry => entry.id === "arcade-2d").kind, "kit");
    console.log("step: remix tilt-temple");
    const temple = (await runtime.act(again, { kind: "remix", title: "Tilt Temple smoke", templateId: "tilt-temple" })).project;
    assert.equal(temple.remixOf, "tilt-temple");
    let templeView;
    for (let i = 0; i < 60 && !templeView; i++) {
      templeView = webContents.getAllWebContents().find(wc => wc.getURL().includes(temple.id));
      if (!templeView) await delay(100);
    }
    assert.ok(templeView, "tilt-temple sandbox did not open");
    templeView.setBackgroundThrottling(false);
    const inspectTemple = js => templeView.executeJavaScript(js);
    for (let i = 0; i < 50 && !(await inspectTemple("!!document.querySelector('canvas')")); i++) await delay(60);
    assert.equal(await inspectTemple("document.querySelector('canvas').width"), 450);
    assert.equal(await inspectTemple("typeof window.__omGame"), "object");
    assert.equal(await inspectTemple("typeof window.require"), "undefined");
    console.log("step: tilt-temple rendered");
    runtime.close(again);

    // The 2D scaffold must run too: it is the basis for creative builds.
    const scaffoldLease = randomUUID();
    await runtime.open("local", scaffoldLease);
    const scaffold = (await runtime.act(scaffoldLease, { kind: "remix", title: "2D 起点冒烟", templateId: "arcade-2d" })).project;
    assert.equal(scaffold.remixOf, "arcade-2d");
    let scaffoldView;
    for (let i = 0; i < 60 && !scaffoldView; i++) {
      scaffoldView = webContents.getAllWebContents().find(wc => wc.getURL().includes(scaffold.id));
      if (!scaffoldView) await delay(100);
    }
    assert.ok(scaffoldView, "arcade-2d sandbox did not open");
    scaffoldView.setBackgroundThrottling(false);
    const inspectScaffold = js => scaffoldView.executeJavaScript(js);
    for (let i = 0; i < 50 && !(await inspectScaffold("typeof window.__omGame")); i++) await delay(60);
    assert.equal(await inspectScaffold("typeof window.__omGame"), "object");
    assert.equal(await inspectScaffold("typeof window.fetch"), "function");
    assert.equal(await inspectScaffold("!!document.querySelector('#game')"), true);
    assert.ok((await inspectScaffold("document.querySelector('#card-title').textContent")).length > 0, "starter card was empty");
    console.log("step: arcade-2d rendered");
    runtime.close(scaffoldLease);
    console.log("PASS JuggleGame workspace isolation, remix, sandbox, gameplay, keyboard pause, revision conflict, offline ZIP playback, restart, second template and 2D scaffold");
  } catch (error) { console.error(error); process.exitCode = 1; }
  // A locked profile file is teardown noise, not a failed run: the assertions already decided.
  finally { runtime.close(); win.destroy(); await rm(dir, { recursive: true, force: true, maxRetries: 4 }).catch(() => {}); app.exit(process.exitCode ?? 0); }
}
void run().catch(error => { console.error(error); app.exit(1); });
