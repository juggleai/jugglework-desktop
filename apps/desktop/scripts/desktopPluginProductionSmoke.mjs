// From the repo root: pnpm --dir apps/desktop exec electron scripts/desktopPluginProductionSmoke.mjs
// Live, opt-in acceptance test. Only catalog/CDN reads; all installs and runtime data are temporary.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, ipcMain, session, webContents } from "electron";
import { legacyProject } from "../../../modules/juggleGame/legacyProject.fixture.mjs";
import { prepareCodeReviewInstallation, registerCodeReviewPlugin } from "../electron/codeReviewPlugin.mjs";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN } from "../electron/desktopPluginCatalog.mjs";
import { createDesktopPluginHost } from "../electron/desktopPluginHost.mjs";
import { createDesktopPluginRegistry } from "../electron/desktopPluginRegistry.mjs";
import { prepareJuggleGameInstallation, resolveInstalledJuggleGame } from "../electron/juggleGamePlugin.mjs";
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";
import { createJuggleGameToolRequest } from "../electron/juggleGameService.mjs";
import { prepareToonFactoryInstallation, resolveInstalledToonFactory } from "../electron/toonFactoryPlugin.mjs";
import { createToonFactoryRuntime } from "../electron/toonFactoryRuntime.mjs";

const catalogUrl = "https://work.jugglework.cn/jwork/api/v1/desktop-plugins";
const trustedPublicKey = readFileSync(new URL("../electron/desktop-plugin-release-public.pem", import.meta.url));
const target = `${process.platform}-${process.arch}`;
const publisher = "jugglework";
const workspaceId = "production-smoke";
const temporary = realpathSync(mkdtempSync(path.join(tmpdir(), "desktop-plugin-production-smoke-")));
app.setPath("userData", temporary);
app.setPath("sessionData", temporary);
app.on("window-all-closed", () => {});

const prepare = new Map([
  ["code-review", prepareCodeReviewInstallation],
  ["jugglegame", prepareJuggleGameInstallation],
  ["toon-factory", prepareToonFactoryInstallation],
]);
const registryRoot = path.join(temporary, "registry");
const registry = createDesktopPluginRegistry(registryRoot, {
  prepareInstallation: (directory, input) => prepare.get(input.expected.id)(directory, input),
});
const trust = { registry, target, trustedPublicKey };
const deadline = AbortSignal.timeout(240_000);
const catalog = createDesktopPluginCatalog({ ...trust, catalogUrl, downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN,
  requiresRuntimeProof: id => prepare.has(id),
  async fetcher(url, options) {
    assert.ok(url.href === catalogUrl || url.origin === OFFICIAL_DESKTOP_PLUGIN_CDN, `Unexpected smoke URL: ${url}`);
    assert.equal(options.redirect, "error");
    try {
      const response = await fetch(url, { ...options, method: "GET", credentials: "omit",
        signal: AbortSignal.any([options.signal, deadline]) });
      console.log(`GET ${url.href} -> ${response.status}`);
      return response;
    } catch (error) {
      throw new Error(`GET ${url.href} failed`, { cause: error });
    }
  },
});

async function rejectInvalidProof(installation, check, expected) {
  const proof = path.join(installation.directory, ".runtime-proof", "release.sig");
  const signature = await readFile(proof);
  assert.equal(signature.length, 64);
  const changed = Buffer.from(signature);
  changed[0] ^= 1;
  await writeFile(proof, changed);
  try { await assert.rejects(check, expected); }
  finally { await writeFile(proof, signature); }
}

async function checkReview(installation) {
  const host = createDesktopPluginHost();
  const entryPath = path.join(temporary, "review-owner.html");
  const appUrl = pathToFileURL(entryPath).href;
  await writeFile(entryPath, "<!doctype html><title>Review smoke owner</title>");
  ipcMain.on("jugglework:desktop-bootstrap-sync", event => { event.returnValue = null; });
  const owner = new BrowserWindow({ show: false, webPreferences: {
    preload: fileURLToPath(new URL("../electron/preload.mjs", import.meta.url)),
    sandbox: false, contextIsolation: true, nodeIntegration: false,
  } });
  try {
    registerCodeReviewPlugin({ ...trust, ipcMain, host, getOwner: () => owner, getTrustKey: () => trustedPublicKey,
      readPolicy: async () => ({}), isTrustedAppUrl: url => url.split("#")[0] === appUrl,
      readWorkspaceState: async () => ({ selectedId: workspaceId, workspaces: [{ id: workspaceId, workspaceType: "local" }] }),
    });
    await owner.loadURL(`${appUrl}#/workspace/${workspaceId}/reviews`);
    const bridge = "window.__JUGGLEWORK_ELECTRON__";
    assert.equal(await owner.webContents.executeJavaScript(`${bridge}.codeReviewPluginAvailable(${JSON.stringify(workspaceId)})`), true);
    const item = { repository: "smoke/local", number: 1, title: "Production smoke review", author: "Smoke",
      state: "open", draft: false, relationship: "requested", updatedAge: "1m", summary: { description: "Local snapshot" } };
    const snapshot = { version: 1, items: [item, { ...item, number: 2, title: "Second smoke review" }] };
    const open = () => owner.webContents.executeJavaScript(`${bridge}.codeReviewPluginOpen(${JSON.stringify(workspaceId)},${JSON.stringify(snapshot)})`);
    await rejectInvalidProof(installation, open, /Invalid desktop plugin package: signature/);
    await open();
    const guest = webContents.getAllWebContents().find(contents => new URL(contents.getURL() || "about:blank").hostname.endsWith(".desktop-plugin.invalid"));
    assert.ok(guest, "Code Review guest did not load");
    assert.notEqual(guest.session, session.defaultSession);
    assert.equal(guest.session.isPersistent(), false);
    assert.deepEqual(await guest.executeJavaScript(`[document.querySelector('#summary h2')?.textContent,
      document.querySelector('.description')?.textContent, typeof require, typeof ${bridge}]`),
    [item.title, item.summary.description, "undefined", "undefined"]);
    assert.equal(await guest.executeJavaScript("document.querySelectorAll('button')[1].click(); document.querySelector('#summary h2').textContent"),
      snapshot.items[1].title);
  } finally {
    host.closeAll();
    owner.destroy();
  }
}

async function checkGame(installation) {
  const workspace = path.join(temporary, "game-workspace");
  await mkdir(workspace);
  const resolveInstalledService = async () => {
    const installed = await resolveInstalledJuggleGame(trust);
    assert.equal(installed.servicePath, path.join(installation.directory, "service.mjs"));
    return installed;
  };
  const tools = createJuggleGameToolRequest({ resolveInstalledService, resolveWorkspace: async root => root === workspace ? workspace : undefined });
  const owner = new BrowserWindow({ show: false });
  const runtime = createJuggleGameRuntime({ getWindow: () => owner, downloadedOnly: true,
    resolveWorkspace: async id => { assert.equal(id, workspaceId); return workspace; },
    resolveInstalledService,
  });
  try {
    const lease = randomUUID();
    const open = () => runtime.open(workspaceId, lease);
    await rejectInvalidProof(installation, open, { code: "GAME_PLUGIN_INVALID_PACKAGE" });
    // Let the installed service initialize the empty workspace before seeding a legacy game.
    assert.deepEqual((await open()).projects, []);
    const sample = await legacyProject(workspace, "arcade-2d");
    assert.equal((await runtime.act(lease, sample)).project.id, sample.id);
    const guest = webContents.getAllWebContents().find(contents => contents.getURL().startsWith(`https://${sample.id}.jugglegame.invalid/`));
    assert.ok(guest, "Game Workshop preview did not load");
    assert.notEqual(guest.session, session.defaultSession);
    assert.equal(guest.session.isPersistent(), false);
    assert.deepEqual(await guest.executeJavaScript(`[typeof window.__omGame, Boolean(document.querySelector('#game')),
      typeof require, typeof window.__JUGGLEWORK_ELECTRON__]`), ["object", true, "undefined", "undefined"]);
    assert.equal(await guest.executeJavaScript("document.querySelector('#start').click(); document.querySelector('#card').hidden", true), true);
    const toolResult = await tools.request({ root: workspace, input: { operation: { kind: "list" } } });
    assert.deepEqual(toolResult.projects.map(project => project.id), [sample.id]);
  } finally {
    try { await Promise.all([runtime.drain(), tools.drain()]); } finally { owner.destroy(); }
  }
}

async function checkToon(installation) {
  const resolve = async () => {
    const installed = await resolveInstalledToonFactory(trust);
    assert.equal(installed.root, installation.directory);
    assert.equal(installed.executablePath, path.join(installation.directory, process.platform === "win32" ? "bun.exe" : "bun"));
    return installed;
  };
  await rejectInvalidProof(installation, resolve, error => error.code === "TOON_FACTORY_PLUGIN_INVALID_PACKAGE" &&
    /Invalid desktop plugin package: signature/.test(error.cause?.message));
  // The real installed sidecar talks only to a local model-catalog fixture; no provider calls.
  const token = "production-smoke-local-only";
  const host = createServer((req, res) => {
    if (req.method !== "GET" || !req.url.endsWith("/models") || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ models: [
      { providerId: "smoke", providerLabel: "Smoke", modelId: "local-text", label: "Local text", type: "text", protocol: "openai-completions" },
    ] }));
  });
  const owner = new BrowserWindow({ show: false });
  const runtime = createToonFactoryRuntime({ app, getWindow: () => owner, resolveInstalledBundle: resolve,
    getAccess: () => ({ baseUrl: `http://127.0.0.1:${host.address().port}`, clientToken: token }),
  });
  try {
    host.listen(0, "127.0.0.1");
    await once(host, "listening");
    assert.deepEqual(await runtime.open(workspaceId), { running: true, workspaceId, error: null });
    assert.equal((await runtime.enter()).currentDirectory, null);
    const guest = owner.contentView.children[0]?.children[0]?.webContents;
    assert.ok(guest, "Toon Factory guest did not load");
    assert.notEqual(guest.session, session.defaultSession);
    const url = new URL(guest.getURL());
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal((await fetch(new URL("/health", url), { signal: AbortSignal.timeout(5000) })).status, 403);
    const ready = "location.hash === '#/home' && Boolean(document.querySelector('.home.managedHome .introduction .startHint'))";
    const until = Date.now() + 10_000;
    while (!(await guest.executeJavaScript(ready))) {
      if (Date.now() >= until) throw new Error("Toon Factory managed home did not render");
      await delay(100);
    }
    assert.deepEqual(await guest.executeJavaScript("[typeof require, typeof window.__JUGGLEWORK_ELECTRON__]"), ["undefined", "undefined"]);
    assert.deepEqual(await guest.executeJavaScript(`(async () => {
      const reply = await fetch('/api/settings/get', { headers: { 'x-toonflow-workspace': '1' } });
      const { data } = await reply.json();
      return [reply.status, data.juggleworkManaged, data.customProviders[0]?.models[0]?.id];
    })()`), [200, true, "local-text"]);
  } finally {
    try { await runtime.dispose(); }
    finally {
      owner.destroy();
      host.closeAllConnections();
      await new Promise(resolveClosed => host.close(resolveClosed));
    }
  }
}

const checks = new Map([["code-review", checkReview], ["jugglegame", checkGame], ["toon-factory", checkToon]]);
let phase = "Electron readiness";
const watchdog = setTimeout(() => {
  console.error(`Production plugin smoke timed out during ${phase}`);
  app.exit(1);
}, 300_000);
void app.whenReady().then(async () => {
  let exit = 0;
  try {
    phase = "catalog and empty registry";
    console.log(`Production desktop plugin smoke (${target}, Electron ${process.versions.electron})`);
    assert.deepEqual(await registry.list(), []);
    const listing = await catalog.list();
    assert.equal(listing.configured, true);
    const entries = new Map(listing.entries.map(entry => [entry.id, entry]));
    for (const [id, check] of checks) {
      try {
        phase = `${id}: signed installation`;
        const release = entries.get(id);
        assert.ok(release, `No live ${id} release for ${target}`);
        assert.equal(release.installedVersion, null);
        await catalog.install(id, release.version, async () => {});
        const installation = await registry.resolve(publisher, id);
        assert.equal(installation?.version, release.version);
        assert.equal(installation.runtimeReady, true);
        assert.equal(path.dirname(installation.directory), path.join(registryRoot, "packages"));
        console.log(`PASS ${id} ${installation.version}/${installation.target}: verified signed archive and inventory; runtimeReady (sha256=${installation.sha256})`);
        phase = `${id}: installed runtime`;
        await check(installation);
        console.log(`PASS ${id}: modified local proof rejected; restored release exercised in Electron`);
      } catch (error) {
        exit = 1;
        console.error(`FAIL ${phase}`, error);
      }
    }
    phase = "catalog installed-version readback";
    if (!exit) {
      assert.equal((await registry.list()).length, checks.size);
      const installed = (await catalog.list()).entries;
      for (const id of checks.keys()) assert.equal(installed.find(entry => entry.id === id)?.installedVersion, entries.get(id).version);
      for (const id of checks.keys()) {
        phase = `${id}: uninstall after runtime shutdown`;
        const { directory } = await registry.resolve(publisher, id);
        await catalog.uninstall(id, async () => {});
        assert.equal(await registry.resolve(publisher, id), null);
        await assert.rejects(lstat(directory), { code: "ENOENT" });
      }
      phase = "catalog readback after uninstall";
      assert.deepEqual(await registry.list(), []);
      const removed = (await catalog.list()).entries;
      for (const id of checks.keys()) assert.equal(removed.find(entry => entry.id === id)?.installedVersion, null);
      await assert.rejects(resolveInstalledJuggleGame(trust), { code: "GAME_PLUGIN_NOT_INSTALLED" });
      await assert.rejects(resolveInstalledToonFactory(trust), { code: "TOON_FACTORY_PLUGIN_NOT_INSTALLED" });
    }
  } catch (error) {
    exit = 1;
    console.error(`FAIL ${phase}`, error);
  } finally {
    phase = "temporary profile cleanup";
    try { await rm(temporary, { recursive: true, force: true, maxRetries: 4 }); }
    catch (error) { exit = 1; console.error(`FAIL ${phase}`, error); }
    clearTimeout(watchdog);
    if (!exit) console.log("PASS production desktop plugin smoke: 3/3 live installs, installed runtimes and uninstalls");
    app.exit(exit);
  }
});
