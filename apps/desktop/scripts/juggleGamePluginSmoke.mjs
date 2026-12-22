// Isolated signed-package smoke, including the authenticated tool transport.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { app, BrowserWindow, session, webContents } from "electron";
import { zipSync } from "fflate";
import { legacyProject } from "../../../modules/juggleGame/legacyProject.fixture.mjs";
import { createDesktopPluginCatalog } from "../electron/desktopPluginCatalog.mjs";
import { createDesktopPluginRegistry } from "../electron/desktopPluginRegistry.mjs";
import { juggleGamePluginId as id, juggleGameReleaseFiles, prepareJuggleGameInstallation,
  resolveInstalledJuggleGame } from "../electron/juggleGamePlugin.mjs";
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";
import { createJuggleGameToolRequest } from "../electron/juggleGameService.mjs";
import { createGameInitializer } from "../electron/gameInitialize.mjs";
import { createUiControlServer } from "../electron/ui-control-server.mjs";
import { inventoryJuggleGamePackage, juggleGameSkillPath, packageJuggleGame } from "./juggleGamePackage.mjs";

const temporary = await realpath(mkdtempSync(path.join(tmpdir(), "jugglegame-plugin-smoke-")));
app.setPath("userData", temporary);
app.on("window-all-closed", () => {});
const workspace = path.join(temporary, "workspace");
const packages = path.join(temporary, "plugins");
const bundled = path.join(temporary, "built-resources");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const toolSmoke = fileURLToPath(new URL("./juggleGameInstalledToolsSmoke.ts", import.meta.url));
const origin = "https://jugglegame-catalog.invalid";
const publisher = "jugglework";
const target = `${process.platform}-${process.arch}`;
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const registry = createDesktopPluginRegistry(packages, { prepareInstallation: prepareJuggleGameInstallation });
const resolve = () => resolveInstalledJuggleGame({ registry, target, trustedPublicKey: publicKey });
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const allow = async () => {};
let feed;
const catalog = createDesktopPluginCatalog({ catalogUrl: `${origin}/catalog.json`, trustedPublicKey: publicKey,
  target, registry, requiresRuntimeProof: value => value === id,
  async fetcher(url) {
    assert.equal(url.origin, origin);
    assert.ok(feed.has(url.pathname));
    return new Response(feed.get(url.pathname));
  },
});

function publish(version, assets, { wrongKey = false } = {}) {
  const archive = Buffer.from(zipSync(assets));
  const files = Object.entries(assets).map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: digest(bytes) }));
  const manifest = Buffer.from(JSON.stringify({ schemaVersion: 1, publisher, id, target, version, bytes: archive.length,
    sha256: digest(archive), unpackedBytes: files.reduce((sum, file) => sum + file.bytes, 0), files }));
  feed = new Map([
    ["/catalog.json", JSON.stringify({ schemaVersion: 1, entries: [{ id, target, version, name: "Game Workshop",
      archive: `${origin}/package.zip`, manifest: `${origin}/release.json`, signature: `${origin}/release.sig` }] })],
    ["/package.zip", archive], ["/release.json", manifest],
    ["/release.sig", sign(null, manifest, wrongKey ? generateKeyPairSync("ed25519").privateKey : privateKey)],
  ]);
}

const sessionId = "ses_pluginSmoke123456";
const toolRequest = createJuggleGameToolRequest({ resolveInstalledService: resolve,
  resolveWorkspace: async root => root === workspace ? workspace : undefined });
const control = createUiControlServer({ appName: "Game Workshop smoke", appIdentifier: "jugglegame-smoke",
  juggleGameRequest: body => { assert.equal(body.action, "service"); return toolRequest.request(body); } });
async function checkTools(project, mode = "installed") {
  const { stdout } = await promisify(execFile)("bun", [toolSmoke, workspace, sessionId, project.id, project.revision, mode], {
    timeout: 15_000,
    env: { PATH: process.env.PATH, JUGGLEWORK_GAME_RUNTIME: "downloaded",
      JUGGLEWORK_UI_CONTROL_DISCOVERY: path.join(temporary, "jugglework-ui-control.json"),
      JUGGLEWORK_NODE_RUNTIME: process.execPath, JUGGLEWORK_JUGGLEGAME_SERVICE: path.join(bundled, "service.mjs") },
  });
  assert.match(stdout, mode === "installed" ? /PASS installed desktop tool path/ : /PASS removed desktop service unavailable/);
  console.log(stdout.trim());
}

let runtime, win;
async function drain() {
  if (!runtime) return;
  const view = webContents.getAllWebContents().find(contents => contents.getURL().includes(".jugglegame.invalid/"));
  const destroyed = view && new Promise(resolve => view.once("destroyed", resolve));
  await Promise.all([runtime.drain(), destroyed]);
  runtime = undefined;
}

async function smoke() {
  await control.start();
  await mkdir(workspace);
  await packageJuggleGame({ source: path.resolve(desktop, "../../modules/juggleGame"), output: bundled });
  const assets = Object.fromEntries(await Promise.all(juggleGameReleaseFiles.map(async name =>
    [name, await readFile(name === "SKILL.md" ? juggleGameSkillPath(desktop) : path.join(bundled, name))])));
  const directRoot = path.join(temporary, "direct");
  await mkdir(directRoot);
  process.env.JUGGLEWORK_DEV_MODE = "1";
  const initialize = createGameInitializer({ userDataDir: temporary, moduleRoot: bundled,
    resolveInstalledService: resolve, resolveLocal: async root => ({ workspaceType: "local", id: "direct", path: root }),
    publish: async () => {} });
  const initInput = { root: directRoot, sessionId, brief: "Downloaded workshop game" };
  win = new BrowserWindow({ show: false });
  await win.loadURL("data:text/html,<title>Game Workshop package smoke</title>");
  const open = async (expectedIds) => {
    const lease = randomUUID();
    runtime = createJuggleGameRuntime({ getWindow: () => win, moduleRoot: bundled,
      resolveInstalledService: resolve, resolveWorkspace: async workspaceId => {
      assert.equal(workspaceId, "local");
      return workspace;
    } });
    assert.deepEqual((await runtime.open("local", lease)).projects.map(project => project.id), expectedIds);
    return lease;
  };
  let legacy;
  const preview = async (lease) => {
    const { project } = await runtime.act(lease, legacy);
    const view = webContents.getAllWebContents().find(contents => contents.getURL().includes(`${legacy.id}.jugglegame.invalid/`));
    assert.ok(view, "real Electron game preview did not load");
    assert.notEqual(view.session, session.defaultSession);
    assert.equal(view.session.isPersistent(), false);
    assert.deepEqual(await view.executeJavaScript(`[typeof window.__omGame, !!document.querySelector('#game'),
      typeof require, typeof window.__JUGGLEWORK_ELECTRON__]`), ["object", true, "undefined", "undefined"]);
    assert.equal(await view.executeJavaScript("document.querySelector('#start').click(); document.querySelector('#card').hidden", true), true);
    return project;
  };

  // Leave a healthy bundled package on disk throughout: it must never satisfy dev calls.
  await assert.rejects(open([]), { code: "GAME_PLUGIN_NOT_INSTALLED" });
  await assert.rejects(initialize(initInput), { code: "GAME_PLUGIN_NOT_INSTALLED" });
  assert.deepEqual(await readdir(directRoot), []);
  await assert.rejects(toolRequest.request({ root: workspace, input: { operation: { kind: "list" } } }), { code: "GAME_PLUGIN_NOT_INSTALLED" });
  publish("1.0.0", assets);
  await catalog.install(id, "1.0.0", allow);
  assert.equal((await catalog.list()).entries[0].installedVersion, "1.0.0");
  const first = await resolve();
  assert.equal(first.version, "1.0.0");
  assert.deepEqual(await readFile(path.join(first.directory, "SKILL.md")), assets["SKILL.md"]);
  assert.equal((await initialize(initInput)).created, true);
  const lease = await open([]);
  legacy = await legacyProject(workspace, "arcade-2d");
  const original = await preview(lease);
  const { project } = await runtime.act(lease, { kind: "bind", id: original.id, revision: original.revision, sessionId });
  assert.equal(project.sessionId, sessionId);
  const serviceOpen = input => toolRequest.request({ root: workspace,
    input: { sessionId, operation: { kind: "open", id: project.id }, ...input } });
  assert.equal((await serviceOpen({})).project.id, project.id);
  await assert.rejects(serviceOpen({ sessionId: "ses_another1234" }), { code: "GAME_PROJECT_NOT_BOUND" });
  await checkTools(project);
  const snapshot = () => inventoryJuggleGamePackage(workspace);
  const workspaceData = await snapshot();
  assert.ok(Object.keys(workspaceData).some(name => name.endsWith("/game.json")));
  const evidencePath = `JuggleGame/games/${legacy.id}/.jugglework-evidence.json`;
  const stableEvidence = async () => {
    const data = JSON.parse(await readFile(path.join(workspace, evidencePath), "utf8"));
    // A normal open (including get_game) reruns validation and refreshes this timestamp.
    delete data.validate.at;
    return data;
  };
  const evidence = await stableEvidence();

  publish("1.1.0", assets, { wrongKey: true });
  await assert.rejects(catalog.install(id, "1.1.0", allow), /signature/);
  publish("1.1.0", { ...assets, "manifest.json": Buffer.from('{"version":2}') });
  await assert.rejects(catalog.install(id, "1.1.0", allow), /INVALID_RESOURCES/);
  assert.equal((await resolve()).directory, first.directory);
  assert.equal((await preview(lease)).revision, project.revision);

  // Drain the utility process and preview before catalog collection of the superseded directory.
  await drain();
  const beforeUpgrade = await snapshot();
  publish("1.1.0", assets);
  await catalog.install(id, "1.1.0", allow);
  assert.equal((await catalog.list()).entries[0].installedVersion, "1.1.0");
  const second = await resolve();
  assert.equal(second.version, "1.1.0");
  assert.notEqual(first.directory, second.directory);
  await assert.rejects(readFile(first.servicePath), { code: "ENOENT" });
  assert.deepEqual(await snapshot(), beforeUpgrade);
  assert.equal((await preview(await open([legacy.id]))).revision, project.revision);
  await checkTools(project);
  const beforeUninstall = await snapshot();
  assert.deepEqual({ ...beforeUninstall, [evidencePath]: workspaceData[evidencePath] }, workspaceData);
  assert.deepEqual(await stableEvidence(), evidence);

  await drain();
  const proof = path.join(second.directory, ".runtime-proof", "release.sig");
  const signature = await readFile(proof);
  await writeFile(proof, Buffer.alloc(signature.length));
  await assert.rejects(serviceOpen({}), { code: "GAME_PLUGIN_INVALID_PACKAGE" });
  await writeFile(proof, signature);
  await writeFile(second.servicePath, "tampered");
  await assert.rejects(resolve, /ASSET_MISMATCH/);
  await assert.rejects(open([legacy.id]), { code: "GAME_PLUGIN_INVALID_PACKAGE" });
  await assert.rejects(serviceOpen({}), { code: "GAME_PLUGIN_INVALID_PACKAGE" });
  await catalog.uninstall(id, allow);
  assert.equal((await catalog.list()).entries[0].installedVersion, null);
  await assert.rejects(resolve, { code: "GAME_PLUGIN_NOT_INSTALLED" });
  await assert.rejects(serviceOpen({}), { code: "GAME_PLUGIN_NOT_INSTALLED" });
  await assert.rejects(readFile(second.servicePath), { code: "ENOENT" });
  await checkTools(project, "removed");
  assert.deepEqual(await readdir(path.join(packages, "packages")), []);
  assert.deepEqual(await snapshot(), beforeUninstall);
  console.log("PASS Game Workshop signed install, Electron sandbox launch, upgrade, tamper rejection, uninstall and workspace persistence");
}

const watchdog = setTimeout(() => { console.error("Game Workshop plugin smoke timed out"); app.exit(1); }, 60_000);
void app.whenReady().then(async () => {
  let exit = 0;
  try { await smoke(); }
  catch (error) { console.error(error); exit = 1; }
  finally {
    await control.stop();
    await drain();
    if (win && !win.isDestroyed()) win.destroy();
    await rm(temporary, { recursive: true, force: true, maxRetries: 4 });
    clearTimeout(watchdog);
    app.exit(exit);
  }
}).catch(error => { console.error(error); app.exit(1); });
