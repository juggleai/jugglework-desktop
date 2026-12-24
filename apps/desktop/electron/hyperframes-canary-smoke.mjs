// Run with `electron ./electron/hyperframes-canary-smoke.mjs` and the pinned fixture env var.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, ipcMain, protocol } from "electron";
import { canaryScheme, referenceSha256, registerHyperframesCanary } from "./hyperframes-canary.mjs";
import { devReferenceBase64 } from "../scripts/hyperframes-dev-reference.mjs";

const referencePath = process.env.JUGGLEWORK_HYPERFRAMES_CANARY_REFERENCE_MP4;
assert.ok(path.isAbsolute(referencePath ?? ""), "Set JUGGLEWORK_HYPERFRAMES_CANARY_REFERENCE_MP4");
const userData = mkdtempSync(path.join(os.tmpdir(), "hyperframes-canary-smoke-"));
app.setPath("userData", userData);
protocol.registerSchemesAsPrivileged([{ scheme: canaryScheme, privileges: { standard: true, stream: true } }]);
const scope = { workspaceId: "canary-smoke-workspace", sessionId: "canary-smoke-session" };
const entry = path.join(userData, "index.html");
const useLoopback = process.argv.includes("--loopback");
const dynamicScope = useLoopback && process.argv.includes("--inline-fixture");
const html = "<!doctype html><title>Hyperframes canary smoke</title><body></body>";
const server = useLoopback ? createServer((_request, response) => response.writeHead(200, { "Content-Type": "text/html" }).end(html)) : null;
const savePath = path.join(userData, "saved.mp4");
let owner;
ipcMain.on("jugglework:desktop-bootstrap-sync", event => { event.returnValue = null; });
const loadVideo = `(url) => new Promise(resolve => {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.oncanplaythrough = () => resolve(true);
  video.onerror = () => resolve(false);
  document.body.append(video);
  video.src = url;
})`;
let stage = "startup";
const watchdog = setTimeout(() => { console.error(`Canary Electron smoke timed out: ${stage}`); app.exit(1); }, 15_000);
async function run() {
  try {
    let appUrl = pathToFileURL(entry).href;
    if (server) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      appUrl = `http://127.0.0.1:${address.port}/`;
    } else await writeFile(entry, html);
    const host = registerHyperframesCanary({
      config: { ...scope, userData, referencePath, savePath, devAppUrl: server ? appUrl : undefined,
        fixtureBase64: dynamicScope ? devReferenceBase64 : undefined }, appUrl,
      getOwner: () => owner, ipcMain, showSaveDialog: () => assert.fail("unexpected save dialog"),
    });
    await app.whenReady();
    const options = { show: false, webPreferences: {
      preload: path.join(import.meta.dirname, "preload.mjs"), sandbox: false, contextIsolation: true,
      nodeIntegration: false, additionalArguments: ["--jugglework-hyperframes-canary"],
    } };
    owner = new BrowserWindow(options);
    host.attach(owner);
    stage = "load smoke entry";
    await owner.loadURL(`${appUrl}${dynamicScope ? `#/workspace/${scope.workspaceId}/session/${scope.sessionId}` : "#/session"}`);
    const execute = source => owner.webContents.executeJavaScript(source);
    const api = "window.__JUGGLEWORK_ELECTRON__";
    assert.deepEqual(await execute(`${api}.hyperframesCanaryReadiness()`), {
      ready: true, mode: server ? "local-dev-canary" : "local-packaged-canary", ...scope, sha256: referenceSha256,
      ...(dynamicScope ? { projectType: null } : {}),
    });
    const invoke = args => `${api}.hyperframesSession(${JSON.stringify({ ...scope, ...args })})`;
    if (dynamicScope) assert.deepEqual(await execute(invoke({ action: "create" })), { projectType: "hyperframes" });
    const first = await execute(invoke({ action: "restore" }));
    const previewUrl = JSON.stringify(first.previewUrl);
    const foreign = new BrowserWindow(options);
    stage = "reject foreign window";
    await foreign.loadURL(appUrl);
    assert.equal(await foreign.webContents.executeJavaScript(`${api}.hyperframesCanaryReadiness().catch(e => e.message.includes('SENDER_DENIED'))`), true);
    assert.equal(await foreign.webContents.executeJavaScript(`(${loadVideo})(${previewUrl})`), false);
    foreign.destroy();
    stage = "decode and save preview";
    assert.equal(await execute(`(${loadVideo})(${previewUrl})`), true);
    const saved = await execute(invoke({ action: "save", proofId: first.proofId, sha256: first.sha256 }));
    assert.deepEqual(saved, { saved: true, sha256: referenceSha256 });
    assert.deepEqual(await readFile(savePath), await readFile(referencePath));
    stage = "invalidate preview on reload";
    const reloaded = once(owner.webContents, "did-finish-load");
    owner.webContents.reload();
    await reloaded;
    assert.equal(await execute(`(${loadVideo})(${previewUrl})`), false);
    const second = await execute(invoke({ action: "restore" }));
    assert.equal(second.projectId, first.projectId);
    assert.equal(second.revision, first.revision);
    assert.notEqual(second.proofId, first.proofId);
    console.log("Electron smoke passed: preload, sender isolation, video decode, byte-identical save and reload");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    server?.close();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await rm(userData, { recursive: true, force: true });
    app.exit(Number(process.exitCode ?? 0));
  }
}
void run(); // Electron must finish evaluating the entry module before app.whenReady().
