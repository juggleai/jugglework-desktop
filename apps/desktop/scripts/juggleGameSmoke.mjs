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
import { createGameWorkspaceRouter } from "../electron/gameWorkspaceRouter.mjs";
import { createGameTemplateCache } from "../electron/gameTemplateCache.mjs";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import { store } from "../../../scripts/game-templates/store.mjs";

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
    const zip = store(new Map([["index.html", Buffer.from('<title>Cloud fixture</title><button onclick="this.textContent=42">Run</button>')], ["game.json", Buffer.from('{}')], ["NOTICE.txt", Buffer.from('Test fixture')]]));
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const sample = { id:'cloud-test', title:'Cloud fixture', description:'Test', genre:'puzzle', orientation:'landscape', kind:'template', license:'MIT', logic:false, version:'v1', bytes:zip.length, sha256:createHash('sha256').update(zip).digest('hex') };
    const payload = Buffer.from(JSON.stringify({ schemaVersion:1, revision:1, templates:[sample], revoked:[] }));
    const catalog = JSON.stringify({ payload:payload.toString('base64'), signature:sign(null,payload,privateKey).toString('base64') });
    let downloads = 0;
    const server = createServer((req,res) => {
      if (req.url === '/catalog') return res.end(catalog);
      if (req.url !== `/packs/${sample.sha256}.zip`) return res.writeHead(404).end();
      downloads++; res.end(zip);
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    const config = { baseUrl:`http://127.0.0.1:${server.address().port}`, publicKey, cacheDir:path.join(dir,'cache') };
    let cache = createGameTemplateCache(config);
    const cloud = createGameWorkspaceRouter({ runtime, templateCache:()=>cache, ensure:async()=> 'other', indexRoot:()=>path.join(dir,'cloud-index'), chooseDirectory:async()=>other });
    await cloud.open('cloud','local',lease);
    try {
      assert.equal((await cloud.act(lease,{kind:'remote-catalog'})).templates[0].id, sample.id);
      assert.equal(downloads,0);
      await assert.rejects(cloud.act(lease,{kind:'remix',verifiedTemplate:{}}));
      await cloud.act(lease,{kind:'try-template',templateId:sample.id,version:sample.version});
      const wc = webContents.getAllWebContents().find(w=>w.getURL().includes('.jugglegame.invalid/'));
      assert.equal(await wc.executeJavaScript(`document.querySelector('button').click();document.querySelector('button').textContent`),'42');
      assert.equal(downloads,1);
    } finally { server.closeAllConnections(); server.close(); }
    cache = createGameTemplateCache(config);
    await cloud.act(lease,{kind:'remote-catalog'});
    const copy = await cloud.act(lease,{kind:'create-workspace',version:sample.version,draft:{kind:'remix',title:'Offline',templateId:sample.id}});
    assert.equal(copy.project.remixOf,sample.id);
    runtime.close(lease);
    await rm(config.cacheDir,{recursive:true,force:true});
    await cloud.open('cloud','local',lease);
    assert.equal((await cloud.act(lease,{kind:'open',id:copy.project.id})).project.id,copy.project.id);
    runtime.close(lease);
    await rm(path.join(other,'JuggleGame'),{recursive:true,force:true});
    console.log('PASS signed remote preview, offline creation and cache-independent reopen');
    let choice = null;
    const router = createGameWorkspaceRouter({ runtime, ensure: async () => "other", indexRoot: () => path.join(dir, "index"), chooseDirectory: async () => choice });
    const create = { kind: "create-workspace", draft: { kind: "remix", templateId: "tidebreaker", title: "Directory smoke" } };
    await router.open("source", "local", lease);
    assert.equal((await router.act(lease, create)).canceled, true);
    choice = other;
    const created = await router.act(lease, create);
    assert.equal(created.gameWorkspaceId, "other");
    const bound = await router.act(lease, { kind: "bind", id: created.project.id, revision: created.project.revision, sessionId: "ses_smokeGame123456789" });
    assert.equal(bound.project.sessionId, "ses_smokeGame123456789");
    const second = await router.act(lease, { kind: "bind", id: created.project.id, revision: bound.project.revision, sessionId: "ses_secondGame123456" });
    assert.deepEqual(second.project.sessionIds, [bound.project.sessionId, second.project.sessionId]);
    assert.equal((await router.open("different", "local", lease)).projects.length, 0);
    assert.equal((await router.open("source", "local", lease)).projects.length, 1);
    const reopened = await router.act(lease, { kind: "open", id: created.project.id });
    assert.deepEqual(reopened.project.sessionIds, second.project.sessionIds);
    assert.equal(reopened.project.workspacePath, other);
    assert.equal(reopened.workspaceRoot, other);
    runtime.close(lease);
    await rm(path.join(other, "JuggleGame"), { recursive: true, force: true });
    console.log("PASS workspace picker cancellation, game session binding and isolated reopen");
    assert.equal((await runtime.open("local", lease)).projects.length, 0);
    console.log("Cold service start (ms):", Math.round(performance.now() - started));
    await runtime.act(lease, { kind: "try-template", templateId: "tidebreaker" });
    const trial = webContents.getAllWebContents().find(wc => wc.getURL().includes(".jugglegame.invalid/"));
    assert.ok(trial);
    assert.equal(await trial.executeJavaScript("document.title"), "Tidebreaker");
    assert.equal((await runtime.act(lease, { kind: "templates" })).projects.length, 0);
    await runtime.act(lease, { kind: "stop-template" });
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
