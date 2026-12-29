// Run with the repository's Electron (see fixture README).
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { app, BrowserWindow, ipcMain, WebContentsView } from 'electron';
import { zipSync } from 'fflate';
import { createSignedDesktopPluginRelease } from './signDesktopPlugin.mjs';
import { prepareFullCodeReviewInstallation } from '../electron/codeReviewPlugin.mjs';
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN as cdn } from '../electron/desktopPluginCatalog.mjs';
import { createDesktopPluginRegistry } from '../electron/desktopPluginRegistry.mjs';
import { createDesktopPluginHost } from '../electron/desktopPluginHost.mjs';
import { createCodeReviewWorkbenchHost } from '../electron/codeReviewWorkbenchHost.mjs';
import { registerCodeReviewWorkbenchIPC } from '../electron/codeReviewWorkbenchIPC.mjs';

const target = `${process.platform}-${process.arch}`;
assert.ok(['win32-x64', 'darwin-arm64'].includes(target));
const localWorkbench = process.env.CODE_REVIEW_ACCEPTANCE_LOCAL_WORKBENCH;
assert.ok(!localWorkbench || (target === 'darwin-arm64' && path.isAbsolute(localWorkbench)), 'Local testing requires an absolute Mac workbench path');
const renderer = process.env.CODE_REVIEW_ACCEPTANCE_RENDERER;
const tempParent = process.env.CODE_REVIEW_ACCEPTANCE_TEMP;
assert.ok(path.isAbsolute(renderer ?? '') && path.isAbsolute(tempParent ?? ''), 'Set both acceptance paths (see README)');
const temp = mkdtempSync(path.join(tempParent, 'code-review-v2-'));
for (const name of ['userData', 'sessionData', 'crashDumps', 'logs']) {
  mkdirSync(path.join(temp, name));
  app.setPath(name, path.join(temp, name));
}
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('disable-background-networking');
const id = 'code-review';
const publisher = 'jugglework';
const workspaceId = 'fixture-workspace';
const state = { selectedId: workspaceId, workspaces: [{ id: workspaceId, workspaceType: 'local' }] };
const root = fileURLToPath(new URL('../../../', import.meta.url));
const preload = fileURLToPath(new URL('../electron/preload.mjs', import.meta.url));
const key = readFileSync(new URL('../electron/desktop-plugin-release-public.pem', import.meta.url));
let localRelease;
const run = promisify(execFile);
const downloads = new Map();
let owner;
let activeRegistry;
let appUrl;
let phase = 'startup';
const notes = [];
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (req.method !== 'GET' || !/^\/(?:index\.html|assets\/[\w.-]+)$/.test(pathname)) return res.writeHead(404).end();
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' };
  try { res.writeHead(200, { 'Content-Type': mime[path.extname(pathname)], 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'" }).end(await readFile(path.join(renderer, pathname.slice(1)))); }
  catch { res.end(); }
});
const host = createDesktopPluginHost();
const workbench = createCodeReviewWorkbenchHost({ host, registry: { resolve: (...args) => activeRegistry.resolve(...args) }, getTrustKey: () => localRelease?.trustedPublicKey ?? key, target });
const ipc = registerCodeReviewWorkbenchIPC({ ipcMain, workbench, getOwner: () => owner,
  isTrustedAppUrl: url => url.split('#')[0] === appUrl, readWorkspaceState: async () => state,
  readPolicy: async () => ({}), isBlocked: () => false });
ipcMain.on('jugglework:desktop-bootstrap-sync', event => { event.returnValue = null; });
ipcMain.handle('jugglework:desktop', (event, command) => {
  assert.equal(event.sender, owner.webContents);
  if (command === '__setApplicationMenuVisible') return;
  assert.equal(command, 'workspaceBootstrap');
  return state;
});

function catalog(registry, version) {
  const catalogUrl = 'https://code-review-acceptance.invalid/catalog.json';
  const base = `${cdn}/desktop-plugins/v1/${publisher}/${id}/${version}/${target}`;
  const candidate = version === '1.0.2' ? localRelease : undefined;
  return createDesktopPluginCatalog({ catalogUrl, downloadOrigin: cdn, registry, target, trustedPublicKey: candidate?.trustedPublicKey ?? key,
    requiresRuntimeProof: value => value === id, onChanged: () => ipc.invalidate(),
    async fetcher(url, options) {
      if (url.href === catalogUrl) return Response.json({ schemaVersion: 1, entries: [{ id, name: 'Code Review', version, target,
        archive: `${base}/package.zip`, manifest: `${base}/release.json`, signature: `${base}/release.sig` }] });
      assert.ok(['package.zip', 'release.json', 'release.sig'].some(name => url.href === `${base}/${name}`));
      assert.equal(options.redirect, 'error');
      if (candidate) return new Response({ 'package.zip': candidate.archive, 'release.json': candidate.manifestBytes, 'release.sig': candidate.signature }[url.pathname.split('/').at(-1)]);
      if (!downloads.has(url.href)) {
        // Windows curl uses the machine TLS trust store; do not follow redirects or use curlrc.
        const { stdout } = await run(process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl', ['-q', '--fail', '--silent', '--show-error', '--max-time', '35', url.href],
          { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, signal: options.signal });
        downloads.set(url.href, stdout);
        console.log(`CDN ${version} ${url.pathname.split('/').at(-1)}: ${stdout.length} bytes`);
      }
      return new Response(downloads.get(url.href));
    },
  });
}

async function buildLocalRelease() {
  const files = Object.create(null);
  for (const name of ['index.html', 'review-plugin.json', ...(await readdir(path.join(localWorkbench, 'assets'))).sort().map(name => `assets/${name}`)]) {
    files[name] = await readFile(path.join(localWorkbench, name));
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const release = createSignedDesktopPluginRelease({ archive: Buffer.from(zipSync(files)), expected: { publisher, id, version: '1.0.2', target }, key: privateKey, trustedPublicKey: publicKey });
  const out = path.join(temp, 'local-test-release');
  await mkdir(out);
  for (const [name, data] of Object.entries({ 'package.zip': release.archive, 'release.json': release.manifestBytes, 'release.sig': release.signature, 'test-public.pem': publicKey.export({ type: 'spki', format: 'pem' }) })) {
    await writeFile(path.join(out, name), data, { flag: 'wx' });
  }
  console.log(`Local test release: ${out}`);
  return release;
}

async function install(registry, version, bridge) {
  const feed = catalog(registry, version);
  await feed.install(id, version, async () => {});
  const entry = await registry.resolve(publisher, id);
  assert.equal(entry.version, version);
  assert.equal(entry.runtimeReady, true);
  assert.equal((await feed.list()).entries.find(item => item.id === id)?.installedVersion, version);
  const descriptor = JSON.parse(await readFile(path.join(entry.directory, 'review-plugin.json'), 'utf8'));
  assert.equal(descriptor.bridgeVersion, bridge);
  console.log(`PASS signed ${version} (Bridge v${bridge}) ${entry.sha256}`);
  return entry;
}

const evaluate = (contents, js) => contents.executeJavaScript(js);
const toggle = '[data-app-secondary-sidebar-toggle]';
const resize = '[data-app-secondary-sidebar-resize-handle]';
const frame = '[data-app-secondary-sidebar-frame]';
const pr = '[data-testid="review-inbox-item-fixture-pr"]';
const detail = '[data-testid="review-detail-region"]';
const getView = () => owner?.contentView.children.find(view => view instanceof WebContentsView &&
  !view.webContents.isDestroyed() && view.webContents.getURL().includes('.desktop-plugin.invalid/'));
const rect = selector => `document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()`;

async function until(label, probe, ms = 9000) {
  const deadline = Date.now() + ms;
  do {
    const value = await probe();
    if (value) return value;
    await delay(60);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

async function click(contents, expression) {
  const hit = await evaluate(contents, `(() => {
    const el = ${expression}; if (!el || el.disabled) return false;
    el.scrollIntoView({block:'nearest',inline:'nearest'});
    const r=el.getBoundingClientRect();
    if (!el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) return false;
    el.click(); return true;
  })()`);
  assert.equal(hit, true, `Visible/clickable: ${expression}`);
}

async function openOwner() {
  owner = new BrowserWindow({ show: false, paintWhenInitiallyHidden: true, useContentSize: true, width: 1280, height: 800,
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false,
      partition: `review-acceptance-${randomUUID()}` } });
  owner.webContents.on('console-message', event => { if (event.level === 'error') notes.push(`owner: ${event.message}`); });
  await owner.loadURL(`${appUrl}#/workspace/${workspaceId}/reviews`);
}

async function checkUI(label) {
  phase = `${label}: mount/inbox`;
  await openOwner();
  try {
    const view = await until('WebContentsView', getView);
    const guest = view.webContents;
    await until('fixture inbox item', () => evaluate(guest, `!!document.querySelector(${JSON.stringify(pr)})`));
    assert.equal(await evaluate(guest, 'window.juggleworkCodeReview.version'), 2);
    assert.equal(guest.session.isPersistent(), false);
    const toolbar = async () => {
      const hostUi = await evaluate(owner.webContents, `(() => {
        const el = document.querySelector(${JSON.stringify(toggle)});
        const host = ${rect('[data-testid="downloaded-review-workbench"]')};
        return { count: document.querySelectorAll('[data-app-secondary-sidebar-top-controls]').length,
          toggle: el.getBoundingClientRect().toJSON(), host: host.toJSON() };
      })()`);
      assert.equal(hostUi.count, 1);
      assert.equal(await evaluate(guest, `document.querySelectorAll('[data-app-secondary-sidebar-top-controls],[data-app-secondary-sidebar-toggle],[data-app-secondary-sidebar-resize-handle],[data-app-inset-surface]').length`), 0);
      const b = view.getBounds();
      assert.deepEqual(b, { x: Math.round(hostUi.host.x), y: Math.round(hostUi.host.y),
        width: Math.round(hostUi.host.right) - Math.round(hostUi.host.x), height: Math.round(hostUi.host.bottom) - Math.round(hostUi.host.y) });
      assert.ok(hostUi.toggle.bottom <= b.y, 'Native view must not cover host toggle');
      return b;
    };
    console.log(`${label}: one host toolbar, native bounds ${JSON.stringify(await toolbar())}`);
    phase = `${label}: collapse / expand / resize`;
    // Hidden native views may not receive compositor animation frames. Finish
    // the existing width transition before measuring the end-state geometry.
    const width = () => evaluate(guest, `(() => { const el = document.querySelector('${frame}');
      for (const animation of el.getAnimations()) if (animation.transitionProperty === 'width') animation.finish();
      return Math.round(el.getBoundingClientRect().width); })()`);
    const initial = await width();
    assert.ok(initial >= 156);
    const hostToggle = `document.querySelector(${JSON.stringify(toggle)})`;
    await click(owner.webContents, hostToggle);
    // The collapsed inbox must disappear, and its frame must no longer consume layout width.
    await until('collapsed guest inbox', () => evaluate(guest, `!document.querySelector(${JSON.stringify(pr)})`));
    const collapsed = await width();
    assert.equal(await evaluate(owner.webContents, `${hostToggle}.getAttribute('aria-expanded')`), 'false');
    await toolbar();
    await click(owner.webContents, hostToggle);
    await until('expanded guest sidebar', async () => (await width()) === initial);
    assert.equal(await evaluate(owner.webContents, `${hostToggle}.getAttribute('aria-expanded')`), 'true');
    console.log(`${label}: sidebar toggle ${initial} -> ${collapsed} -> ${await width()} CSS px`);
    await evaluate(owner.webContents, `(() => {
      const el = document.querySelector(${JSON.stringify(resize)});
      const r = el.getBoundingClientRect();
      const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
      if (!el.contains(document.elementFromPoint(x,y))) throw Error('Resize handle is obscured');
      el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:x,clientY:y}));
      window.dispatchEvent(new PointerEvent('pointermove',{clientX:x+72,clientY:y}));
      window.dispatchEvent(new PointerEvent('pointerup',{clientX:x+72,clientY:y}));
    })()`);
    await until('guest sidebar receives resized host width', async () => (await width()) === initial + 72);
    await toolbar();
    console.log(`${label}: sidebar ${initial} -> ${collapsed} -> ${initial} -> ${await width()} CSS px`);
    phase = `${label}: PR summary / changed files`;
    await click(guest, `document.querySelector(${JSON.stringify(pr)})`);
    await until('PR summary body', () => evaluate(guest, `document.querySelector(${JSON.stringify(detail)})?.innerText.includes('Synthetic PR summary: verify embedded review.')`));
    await click(guest, `Array.from(document.querySelectorAll('[role="tab"]')).find(el => /changes|files|变更|文件/i.test(el.textContent))`);
    await until('changed filename and patch', () => evaluate(guest, `['bridge-fixture.ts','fixtureBefore','fixtureAfter'].every(text => document.querySelector(${JSON.stringify(detail)})?.innerText.includes(text))`));
    const calls = await evaluate(owner.webContents, 'window.fixtureCalls');
    for (const method of ['inbox', 'detail', 'files']) assert.ok(calls.includes(method), method);
    console.log(`PASS ${label}: PR #7, summary body, src/bridge-fixture.ts and addition/deletion`);
    await evaluate(owner.webContents, `location.hash = '#/workspace/${workspaceId}'`);
    await until('native view detached on route departure', () => !getView());
    assert.equal(collapsed, 0, 'Collapsed sidebar frame must not take up space');
  } catch (error) {
    console.error('UI state:', await evaluate(owner.webContents, '({text:document.body.innerText,calls:window.fixtureCalls})').catch(() => null),
      await getView()?.webContents.executeJavaScript(`({text:document.body.innerText, frame:document.querySelector('${frame}')?.outerHTML.slice(0,500), width:document.querySelector('${frame}')?.getBoundingClientRect().width})`).catch(() => null), notes);
    throw error;
  } finally {
    ipc.invalidate();
    owner.destroy();
    owner = undefined;
  }
}

async function main() {
const watchdog = setTimeout(() => { console.error(`FAIL timeout during ${phase}`); app.exit(1); }, 145_000);
try {
  phase = 'Electron app.whenReady';
  await app.whenReady();
  phase = 'loopback fixture listen';
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  appUrl = `http://127.0.0.1:${server.address().port}/index.html`;
  console.log(`Electron ${process.versions.electron} ${target}; isolated temp ${temp}`);
  if (localWorkbench) localRelease = await buildLocalRelease();
  const errors = [];
  for (const label of ['fresh', 'upgrade']) {
    try {
      phase = `${label}: install`;
      const registryRoot = path.join(temp, label);
      let old;
      if (label === 'upgrade') {
        const folder = path.join(temp, 'v1-source');
        await mkdir(folder);
        // Read the historical installer, registry and package verifier as-is.
        // fflate is resolved from the same dependency installation as the active Electron app.
        for (const file of ['codeReviewPlugin.mjs', 'desktopPluginRegistry.mjs', 'desktopPluginPackage.mjs']) {
          const baseline = target === 'darwin-arm64' ? '5b4ff9f78f7af9af1eea16f9caf35b2c83588988' : '5042d80c3';
          const historical = execFileSync('git', ['show', `${baseline}:apps/desktop/electron/${file}`], { cwd: root, encoding: 'utf8' });
          await writeFile(path.join(folder, file), historical);
        }
        const { createRequire } = await import('node:module');
        const require = createRequire(preload);
        const fflate = pathToFileURL(require.resolve('fflate')).href;
        const historicalVerifier = pathToFileURL(await realpath(path.join(folder, 'desktopPluginPackage.mjs'))).href;
        // Node loader hook applies only to this temporary historical verifier's dependency.
        const { registerHooks } = await import('node:module');
        const hook = registerHooks({ resolve(specifier, context, next) {
          return specifier === 'fflate' && context.parentURL === historicalVerifier
            ? { url: fflate, shortCircuit: true } : next(specifier, context);
        } });
        try {
          const historical = await import(pathToFileURL(path.join(folder, 'codeReviewPlugin.mjs')).href);
          const registryV1 = await import(pathToFileURL(path.join(folder, 'desktopPluginRegistry.mjs')).href);
          old = await install(registryV1.createDesktopPluginRegistry(registryRoot, { prepareInstallation: historical.prepareFullCodeReviewInstallation }), '1.0.1', 1);
        } finally { hook.deregister(); }
      }
      activeRegistry = createDesktopPluginRegistry(registryRoot, { prepareInstallation: prepareFullCodeReviewInstallation });
      assert.equal((await activeRegistry.resolve(publisher, id))?.version ?? null, old?.version ?? null);
      const entry = await install(activeRegistry, '1.0.2', 2);
      assert.equal((await activeRegistry.list()).length, 1);
      if (old) assert.notEqual(entry.directory, old.directory);
      await checkUI(label);
    } catch (error) {
      console.error(`FAIL ${phase}`, error);
      errors.push(error);
    }
  }
  if (errors.length) throw new Error(`${errors.length} acceptance path(s) failed`);
  console.log(`PASS ${target} Code Review Bridge v2 acceptance`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  server.close();
  app.exit(process.exitCode ?? 0);
}
}
// Electron waits for the main ES module to evaluate before emitting ready.
void main();
