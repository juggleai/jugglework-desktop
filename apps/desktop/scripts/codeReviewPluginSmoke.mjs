import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipSync } from "fflate";
import { createDesktopPluginCatalog } from "../electron/desktopPluginCatalog.mjs";
import { createDesktopPluginHost } from "../electron/desktopPluginHost.mjs";
import { createDesktopPluginRegistry } from "../electron/desktopPluginRegistry.mjs";
import { prepareCodeReviewInstallation, prepareCompatibleCodeReviewInstallation, registerCodeReviewPlugin } from "../electron/codeReviewPlugin.mjs";
import { createCodeReviewWorkbenchHost } from "../electron/codeReviewWorkbenchHost.mjs";
import { registerCodeReviewWorkbenchIPC } from "../electron/codeReviewWorkbenchIPC.mjs";

const { app, BrowserWindow, ipcMain, session, webContents } = createRequire(import.meta.url)("electron");
const temporary = mkdtempSync(path.join(tmpdir(), "code-review-plugin-smoke-"));
app.setPath("userData", temporary);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const id = "code-review";
const publisher = "jugglework";
const target = `${process.platform}-${process.arch}`;
const origin = "https://code-review-catalog.invalid";
const feed = path.join(temporary, "feed");
const dist = fileURLToPath(new URL("../../../plugins/code-review/dist", import.meta.url));
const registry = createDesktopPluginRegistry(path.join(temporary, "plugins"), { prepareInstallation: prepareCodeReviewInstallation });
const host = createDesktopPluginHost();
let owner;
let selectedId = "alpha";
let policy = {};
const entryPath = path.join(temporary, "app.html");
const appUrl = pathToFileURL(entryPath).href;
const controller = registerCodeReviewPlugin({ ipcMain, getOwner: () => owner, registry, host, target,
  getTrustKey: () => publicKey, readPolicy: async () => policy,
  readWorkspaceState: async () => ({ selectedId, workspaces: [
    { id: "alpha", workspaceType: "local" }, { id: "beta", workspaceType: "local" },
    { id: "remote", workspaceType: "remote" }, { id: "hidden", workspaceType: "local", hidden: true },
  ] }), isTrustedAppUrl: url => url.split("#")[0] === appUrl,
});
const catalog = createDesktopPluginCatalog({ catalogUrl: `${origin}/catalog.json`, trustedPublicKey: publicKey,
  target, registry, requiresRuntimeProof: value => value === id, onChanged: () => controller.invalidate(),
  fetcher: async url => {
    assert.equal(url.origin, origin);
    assert.match(url.pathname, /^\/(catalog\.json|package\.zip|release\.json|release\.sig)$/);
    return new Response(await readFile(path.join(feed, url.pathname.slice(1))));
  },
});

async function publish(version, { invalid = false, invalidEntry = false } = {}) {
  const assets = Object.fromEntries(await Promise.all((await readdir(dist)).map(async name => [name, await readFile(path.join(dist, name))])));
  assets["index.html"] = Buffer.from(assets["index.html"].toString().replace("</header>", `<p id="release">${version}</p></header>`));
  if (invalidEntry) assets["index.html"] = Buffer.from("<html>No snapshot slot</html>");
  const archive = Buffer.from(zipSync(assets));
  const files = Object.entries(assets).map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: digest(bytes) }));
  const manifest = Buffer.from(JSON.stringify({ schemaVersion: 1, publisher, id, target, version, bytes: archive.length,
    sha256: digest(archive), unpackedBytes: files.reduce((total, file) => total + file.bytes, 0), files }));
  await Promise.all([
    writeFile(path.join(feed, "package.zip"), archive), writeFile(path.join(feed, "release.json"), manifest),
    writeFile(path.join(feed, "release.sig"), invalid ? Buffer.alloc(64) : sign(null, manifest, privateKey)),
    writeFile(path.join(feed, "catalog.json"), JSON.stringify({ schemaVersion: 1, entries: [{ id, name: "Code Review", target, version,
      archive: `${origin}/package.zip`, manifest: `${origin}/release.json`, signature: `${origin}/release.sig` }] })),
  ]);
}

const preload = fileURLToPath(new URL("../electron/preload.mjs", import.meta.url));
const run = source => owner.webContents.executeJavaScript(source);
const available = workspace => run(`window.__JUGGLEWORK_ELECTRON__.codeReviewPluginAvailable(${JSON.stringify(workspace)})`);
const item = { repository: "fixture/repo", number: 7, title: "Fixture review", author: "Example Author", state: "open",
  draft: false, relationship: "requested", updatedAge: "1m", summary: { description: "</script><h1 id=unexpected>Text only</h1>", token: "fake-secret" }, url: "https://fixture.invalid/private" };
const snapshot = { version: 1, items: [item, { ...item, number: 8, title: "Second review", summary: null }] };
const launch = (workspace, data = snapshot) => run(`window.__JUGGLEWORK_ELECTRON__.codeReviewPluginOpen(${JSON.stringify(workspace)},${JSON.stringify(data)})`);
const guests = () => webContents.getAllWebContents().filter(contents => contents.getURL().includes(".desktop-plugin.invalid/"));
const allow = async () => {};

async function smokeFullTransport() {
  const full = createDesktopPluginRegistry(path.join(temporary, "full"), { prepareInstallation: prepareCompatibleCodeReviewInstallation });
  const workbench = createCodeReviewWorkbenchHost({ host, registry: full, getTrustKey: () => publicKey, target });
  const bounds = { x: 60, y: 30, width: 550, height: 400 };
  await publish("1.0.0");
  const [legacyArchive, legacyManifest, legacySignature] = await Promise.all(["package.zip", "release.json", "release.sig"].map(name => readFile(path.join(feed, name))));
  await full.install({ archive: legacyArchive, expected: { publisher, id, target, version: "1.0.0" },
    manifestBytes: legacyManifest, signature: legacySignature, trustedPublicKey: publicKey });
  await assert.rejects(workbench.mount({ owner, bounds, assertScope() {}, dispatch: () => assert.fail("Legacy package acquired the full bridge") }),
    /UNSUPPORTED_REVIEW_BUNDLE/);
  const expected = { publisher, id, target, version: "2.0.0" };
  const build = fileURLToPath(new URL("../../../plugins/code-review/dist-workbench", import.meta.url));
  const paths = ["index.html", "review-plugin.json", ...(await readdir(path.join(build, "assets"))).map(name => `assets/${name}`)];
  const entries = Object.fromEntries(await Promise.all(paths.map(async name => [name, await readFile(path.join(build, name))])));
  const archive = Buffer.from(zipSync(entries));
  const files = Object.entries(entries).map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: digest(bytes) }));
  const manifestBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, ...expected, bytes: archive.length, sha256: digest(archive),
    unpackedBytes: files.reduce((n, file) => n + file.bytes, 0), files }));
  await full.install({ archive, expected, manifestBytes, signature: sign(null, manifestBytes, privateKey), trustedPublicKey: publicKey });
  const installed = await full.resolve(publisher, id);
  const installedIndex = path.join(installed.directory, "index.html");
  await writeFile(installedIndex, Buffer.alloc(entries["index.html"].length));
  await assert.rejects(workbench.mount({ owner, bounds, assertScope() {}, dispatch: () => assert.fail("Modified package acquired the full bridge") }),
    /ASSET_MISMATCH/);
  await writeFile(installedIndex, entries["index.html"]);
  let finishLookup;
  const pendingLookup = new Promise(resolve => { finishLookup = resolve; });
  const pendingHost = createCodeReviewWorkbenchHost({ host, registry: { resolve: () => pendingLookup }, getTrustKey: () => publicKey, target });
  const pending = pendingHost.mount({ owner, bounds, assertScope() {}, dispatch: () => assert.fail("Stale mount acquired the full bridge") });
  const navigation = once(owner.webContents, "did-navigate-in-page");
  await run(`location.hash = '#/workspace/alpha'`);
  await navigation;
  const returnNavigation = once(owner.webContents, "did-navigate-in-page");
  await run(`location.hash = '#/workspace/alpha/reviews'`);
  await returnNavigation;
  finishLookup(installed);
  await assert.rejects(pending, /REVIEW_CONTEXT_REVOKED/);
  let lifetime;
  let connectionSettingsRequests = 0;
  let scopeActive = true;
  const mounted = await workbench.mount({ owner, bounds,
    assertScope() { if (!scopeActive) throw new Error("FIXTURE_CONTEXT_REVOKED"); }, async dispatch(input, context) {
        context.assertCurrent();
        lifetime = context.signal;
        if (input.method === "bootstrap") return { workspaceId: "alpha", layout: { sidebarOpen: true, sidebarWidth: 256 } };
        if (input.method === "openConnection") {
          assert.deepEqual(input, { method: "openConnection" });
          connectionSettingsRequests++;
          return { ok: true };
        }
        if (input.method === "inbox") {
          assert.equal(connectionSettingsRequests, 1);
          const timestamp = "2026-01-01T00:00:00.000Z";
          return { schemaVersion: 1, items: [{ id: "fixture-pr", provider: "github", hostname: "github.com",
            repository: { id: "fixture-repo", owner: "fixture", name: "repo", fullName: "fixture/repo" }, number: 7,
            title: "Signed workbench fixture pull request", url: "https://github.com/fixture/repo/pull/7",
            author: { login: "fixture" }, state: "open", draft: false, relationships: ["authored"],
            reviewDecision: "none", headRevision: "a".repeat(40), updatedAt: timestamp, labels: [] }],
            nextCursor: null, snapshotAt: timestamp, source: { provider: "github", connectionId: "fixture", connectionName: "GitHub" },
            cache: { source: "provider", fetchedAt: timestamp, stale: false } };
        }
        assert.deepEqual(input, { method: "connection" });
        return { schemaVersion: 1, provider: "github", state: connectionSettingsRequests ? "ready" : "not_connected", connectionId: "fixture" };
    } });
  try {
    assert.equal(mounted.window, owner);
    const views = owner.contentView.children;
    const view = views.find(candidate => candidate.webContents === mounted.contents);
    assert.deepEqual(view?.getBounds(), { x: 60, y: 30, width: 550, height: 400 });
    mounted.setBounds({ x: 75, y: 45, width: 500, height: 350 });
    assert.deepEqual(view.getBounds(), { x: 75, y: 45, width: 500, height: 350 });
    assert.throws(() => mounted.setBounds({ x: -1, y: 0, width: 20, height: 20 }), /INVALID_BOUNDS/);
    const result = await mounted.contents.executeJavaScript(`new Promise(resolve => {
      const read = () => ({
        setup: Array.from(document.querySelectorAll('[data-testid="review-github-setup"] button')).some(button =>
          ['Open Connect settings','打开连接设置'].includes(button.textContent.trim()) && !button.disabled),
        desktop: typeof window.__JUGGLEWORK_ELECTRON__, version: window.juggleworkCodeReview?.version,
      });
      const started = Date.now();
      const timer = setInterval(() => { const result = read(); if (result.setup || Date.now() - started > 6000) {
        clearInterval(timer); resolve(result);
      } }, 50);
    })`);
    assert.deepEqual(result, { setup: true, desktop: "undefined", version: 2 });
    await mounted.contents.executeJavaScript(`Array.from(document.querySelectorAll('[data-testid="review-github-setup"] button'))
      .find(button => ['Open Connect settings','打开连接设置'].includes(button.textContent.trim())).click()`);
    const inboxRendered = await mounted.contents.executeJavaScript(`new Promise(resolve => {
      const started = Date.now();
      const timer = setInterval(() => {
        const found = document.querySelector('[data-testid="review-workbench"]')?.textContent.includes('Signed workbench fixture pull request');
        if (found || Date.now() - started > 6000) { clearInterval(timer); resolve(Boolean(found)); }
      }, 50);
    })`);
    assert.equal(connectionSettingsRequests, 1);
    assert.equal(inboxRendered, true);
    scopeActive = false;
    const rejected = await mounted.contents.executeJavaScript(`window.juggleworkCodeReview.request({method:'openConnection'})
      .then(() => false, () => true)`);
    assert.equal(rejected, true);
    assert.equal(connectionSettingsRequests, 1);
    await owner.webContents.executeJavaScript(`location.hash = '#/workspace/alpha'`);
    for (let i = 0; i < 40 && !lifetime?.aborted; i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(lifetime?.aborted, true);
    assert.equal(owner.isDestroyed(), false);
    assert.ok(!owner.contentView.children.includes(view));
    await owner.webContents.executeJavaScript(`location.hash = '#/workspace/alpha/reviews'`);
    console.log("PASS signed installed React workbench mounts in the owner, renders the fixture inbox, and revokes on route departure");
  } finally { workbench.invalidate(); }
  assert.equal(lifetime?.aborted, true);
  const ipc = registerCodeReviewWorkbenchIPC({ ipcMain, workbench, getOwner: () => owner,
    isTrustedAppUrl: url => url.split("#")[0] === appUrl,
    readWorkspaceState: async () => ({ selectedId, workspaces: [{ id: "alpha", workspaceType: "local" }] }),
    readPolicy: async () => policy, isBlocked: () => false });
  try {
    const mountId = "01234567-89ab-4def-8123-456789abcdef";
    const input = { mountId, workspaceId: "alpha", reviewId: null, bounds, layout: { sidebarOpen: true, sidebarWidth: 256 } };
    await assert.rejects(run(`window.__JUGGLEWORK_ELECTRON__.codeReviewWorkbenchMount(${JSON.stringify({ ...input, workspaceId: "beta" })})`), /REVIEW_CONTEXT_REVOKED/);
    await run(`(() => {
      const bridge = window.__JUGGLEWORK_ELECTRON__;
      window.fixtureRequestCount = 0;
      window.fixtureUnsubscribe = bridge.codeReviewWorkbenchOnRequest(({mountId, requestId, input}) => {
        if (input.method !== 'connection') return;
        window.fixtureRequestCount++;
        void bridge.codeReviewWorkbenchReply({mountId, requestId, result: {schemaVersion:1,provider:'github',state:'not_connected'}});
      });
      return bridge.codeReviewWorkbenchMount(${JSON.stringify(input)});
    })()`);
    const guest = guests()[0];
    assert.ok(guest);
    assert.equal(await guest.executeJavaScript(`window.juggleworkCodeReview.request({method:'connection'}).then(value => value.state)`), "not_connected");
    assert.ok(await run(`window.fixtureRequestCount >= 1`));
    assert.equal(await guest.executeJavaScript(`document.querySelector('[data-app-secondary-sidebar-top-controls], [data-app-inset-surface]') === null`), true);
    await run(`window.__JUGGLEWORK_ELECTRON__.codeReviewWorkbenchBounds(${JSON.stringify(mountId)}, {x:10,y:20,width:300,height:200}, {sidebarOpen:false,sidebarWidth:224})`);
    assert.deepEqual(await guest.executeJavaScript(`new Promise(resolve => window.juggleworkCodeReview.onLayout(resolve))`), { sidebarOpen: false, sidebarWidth: 224 });
    assert.deepEqual(owner.contentView.children.find(view => view.webContents === guest)?.getBounds(), { x: 10, y: 20, width: 300, height: 200 });
    await run(`window.fixtureUnsubscribe(); window.__JUGGLEWORK_ELECTRON__.codeReviewWorkbenchClose(${JSON.stringify(mountId)})`);
    assert.equal(owner.contentView.children.some(view => view.webContents === guest), false);
    console.log("PASS desktop preload mounts and closes signed workbench; scoped request round-trips to owner");
  } finally { ipc.invalidate(); }
}
let phase = "app readiness";
const timeout = setTimeout(() => { console.error(`Code Review plugin smoke timed out: ${phase}`); app.exit(1); }, 20_000);
async function smoke() {
  phase = "load fixture host";
  await mkdir(feed);
  await writeFile(entryPath, "<!doctype html><title>Review host fixture</title>");
  ipcMain.on("jugglework:desktop-bootstrap-sync", event => { event.returnValue = null; });
  owner = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: false, contextIsolation: true, nodeIntegration: false } });
  await owner.loadURL(`${appUrl}#/workspace/alpha/reviews`);
  phase = "installed full-format fixture transport";
  await smokeFullTransport();
  phase = "install and scope checks";
  await publish("1.0.0");
  assert.equal(await available("alpha"), false);
  await catalog.install(id, "1.0.0", allow);
  assert.equal((await catalog.list()).entries[0].installedVersion, "1.0.0");
  assert.equal(await available("alpha"), true);
  assert.equal(await available("beta"), false);
  await assert.rejects(launch("beta"), /WORKSPACE_DENIED/);
  await assert.rejects(launch("alpha", { version: 1, items: [{}] }), /INVALID_SNAPSHOT/);
  for (const candidate of ["beta", "remote", "hidden"]) {
    selectedId = candidate === "beta" ? "alpha" : candidate;
    await owner.loadURL(`${appUrl}#/workspace/${candidate}/reviews`);
    assert.equal(await available(candidate), false);
  }
  phase = "valid review route with a stale desktop selection";
  selectedId = "alpha";
  await owner.loadURL(`${appUrl}#/workspace/beta/reviews`);
  assert.equal(await available("beta"), false);
  await assert.rejects(launch("beta"), /WORKSPACE_DENIED/);
  await controller.changeContext(async () => { selectedId = "beta"; });
  assert.equal(await available("beta"), true);
  await launch("beta");
  assert.equal(guests().length, 1);
  controller.invalidate();
  selectedId = "alpha";
  await owner.loadURL(`${appUrl}#/workspace/alpha/reviews`);
  policy = { allowBuiltInExtensions: false };
  await assert.rejects(launch("alpha"), /WORKSPACE_DENIED/);
  policy = {};
  const foreign = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: false } });
  await foreign.loadURL(`${appUrl}#/workspace/alpha/reviews`);
  assert.equal(await foreign.webContents.executeJavaScript('window.__JUGGLEWORK_ELECTRON__.codeReviewPluginAvailable("alpha")'), false);
  foreign.destroy();

  phase = "launch and guest checks";
  await launch("alpha");
  assert.equal(guests().length, 1);
  const [first] = guests();
  assert.notEqual(first.session, session.defaultSession);
  assert.equal(first.session.isPersistent(), false);
  const evaluate = code => first.executeJavaScript(code);
  assert.equal(await evaluate(`document.querySelector('#release').textContent`), "1.0.0");
  assert.equal(await evaluate(`document.querySelector('#summary h2').textContent`), item.title);
  assert.equal(await evaluate(`document.querySelector('.description').textContent`), item.summary.description);
  assert.equal(await evaluate(`Boolean(document.querySelector('#unexpected'))`), false);
  assert.equal(await evaluate(`document.querySelector('#review-snapshot').textContent.includes('fake-secret') || document.querySelector('#review-snapshot').textContent.includes('fixture.invalid')`), false);
  assert.deepEqual(await evaluate(`[typeof require, typeof process, typeof window.__JUGGLEWORK_ELECTRON__]`), ["undefined", "undefined", "undefined"]);
  assert.equal(await evaluate(`window.open('about:blank') === null`, true), true);
  assert.equal(await evaluate(`fetch('https://offline-test.invalid/').then(() => false, () => true)`), true);
  assert.equal(await evaluate(`document.querySelectorAll('button')[1].click(); document.querySelector('#summary h2').textContent`), "Second review");

  const firstInstall = await registry.resolve(publisher, id);
  phase = "upgrade and revoke";
  await publish("1.1.0", { invalid: true });
  await assert.rejects(catalog.install(id, "1.1.0", allow), /signature/);
  await publish("1.1.0", { invalidEntry: true });
  await assert.rejects(catalog.install(id, "1.1.0", allow), /ENTRY_INVALID/);
  assert.equal((await registry.resolve(publisher, id)).version, "1.0.0");
  assert.equal(first.isDestroyed(), false);
  await publish("1.1.0");
  await Promise.all([once(first, "destroyed"), catalog.install(id, "1.1.0", allow)]);
  assert.equal(first.isDestroyed(), true);
  await assert.rejects(readFile(path.join(firstInstall.directory, "index.html")), { code: "ENOENT" });
  await launch("alpha");
  const [second] = guests();
  assert.equal(await second.executeJavaScript(`document.querySelector('#release').textContent`), "1.1.0");
  await Promise.all([once(second, "destroyed"), run(`history.replaceState(null, '', '#/workspace/beta/reviews')`)]);
  assert.equal(second.isDestroyed(), true);
  await owner.loadURL(`${appUrl}#/workspace/alpha/reviews`);

  await launch("alpha");
  const [beforePolicyChange] = guests();
  const closedByPolicy = once(beforePolicyChange, "destroyed");
  let finishPolicyChange;
  const policyChange = controller.changeContext(() => new Promise(resolve => { finishPolicyChange = resolve; }));
  await closedByPolicy;
  assert.equal(await available("alpha"), false);
  policy = { allowBuiltInExtensions: false };
  finishPolicyChange();
  await policyChange;
  assert.equal(await available("alpha"), false);
  policy = {};

  const latest = await registry.resolve(publisher, id);
  phase = "tamper and uninstall";
  await writeFile(path.join(latest.directory, "index.html"), "modified");
  await assert.rejects(launch("alpha"), /ASSET_MISMATCH/);
  await catalog.install(id, "1.1.0", allow);
  await launch("alpha");
  const [last] = guests();
  await Promise.all([once(last, "destroyed"), catalog.uninstall(id, allow)]);
  assert.equal(last.isDestroyed(), true);
  assert.equal(await registry.resolve(publisher, id), null);
  assert.equal(await available("alpha"), false);
  await assert.rejects(launch("alpha"), /NOT_INSTALLED/);
  assert.deepEqual(await readdir(path.join(temporary, "plugins/packages")), []);
  console.log("Code Review Electron smoke passed: signed install, scoped read-only launch, upgrade, tamper rejection, uninstall");
}
void app.whenReady().then(async () => {
  let exit = 0;
  try { await smoke(); }
  catch (error) { exit = 1; console.error(error); }
  finally {
    clearTimeout(timeout);
    host.closeAll();
    if (owner && !owner.isDestroyed()) owner.destroy();
    await rm(temporary, { recursive: true, force: true });
    app.exit(exit);
  }
});
