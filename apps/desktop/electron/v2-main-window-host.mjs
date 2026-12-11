import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMainBrowserWindow, mainWindowIndexPath, macosMainWindowAppearance } from "./main-window.mjs";
import { waitForQuitCleanup } from "./quit-cleanup.mjs";
import { v2MainWindowArg } from "./v2-main-window-channels.mjs";
import { assertV2MainWindowRuntime, registerV2MainWindowSessionIpc } from "./v2-main-window-session-ipc.mjs";

const startupFailed = () => console.error("[v2-main-window] Isolated acceptance startup failed");

export function v2RendererRequests(indexPath) {
  const root = path.dirname(indexPath);
  const target = pathToFileURL(indexPath).href;
  const passiveTypes = new Set(["script", "stylesheet", "image", "font", "media"]);
  return (details, reply) => {
    let allowed = false;
    try {
      const url = new URL(details.url);
      url.hash = "";
      if (details.method === "GET" && details.resourceType === "mainFrame") {
        allowed = url.href === target;
      } else if (details.method === "GET" && passiveTypes.has(details.resourceType) && url.protocol === "file:") {
        const file = fileURLToPath(url);
        const relative = path.relative(root, file);
        allowed = relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative) &&
          !url.search && realpathSync.native(file) === file && statSync(file).isFile();
      }
    } catch { /* Deny malformed URLs, missing assets and path aliases. */ }
    reply({ cancel: !allowed });
  };
}

/** Called after the private profile gate and before legacy host evaluation. */
export function startV2MainWindowHost({ app, BrowserWindow, ipcMain, Menu, nativeTheme }, acquireRuntime) {
  const lifetime = new AbortController();
  let win, binding, acquisition, closingRuntime;
  let quitting = false, cleanupComplete = false, failed = false;
  const stopRuntime = runtime => closingRuntime ??= Promise.resolve().then(() => runtime.close());
  const suppressOpen = event => event.preventDefault();
  app.on("open-url", suppressOpen);
  app.on("open-file", suppressOpen);
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", event => {
    if (cleanupComplete) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    binding?.dispose();
    lifetime.abort();
    void waitForQuitCleanup([acquisition?.then(stopRuntime, () => {})], { timeoutMs: 16_000 }).then(({ timedOut, results }) => {
      if (timedOut || results.some(result => result.status === "rejected")) failed = true;
      cleanupComplete = true;
      if (failed) app.exit(1);
      else app.quit();
    });
  });
  const fail = () => {
    if (quitting || failed) return;
    failed = true;
    startupFailed();
    app.quit();
  };

  // No launch input can substitute an HTTP endpoint, another file or a route.
  // App assets are supplied by the same trusted normal build as the default host.
  const ready = (async () => {
    const indexPath = realpathSync.native(mainWindowIndexPath(app));
    if (indexPath !== mainWindowIndexPath(app) || !statSync(indexPath).isFile()) throw new Error("Missing normal renderer build");
    acquisition = Promise.resolve().then(() => acquireRuntime(lifetime.signal));
    const runtime = await acquisition;
    assertV2MainWindowRuntime(runtime);
    await app.whenReady();
    lifetime.signal.throwIfAborted();
    assertV2MainWindowRuntime(runtime);

    Menu.setApplicationMenu(null);
    win = createMainBrowserWindow(BrowserWindow, {
      title: "JuggleWork — Isolated Acceptance",
      appearance: macosMainWindowAppearance(nativeTheme.shouldUseDarkColors),
      webPreferences: {
        partition: `v2-main-window-${randomUUID()}`, // In memory, never the default browser session.
        devTools: false, plugins: false, spellcheck: false, webviewTag: false,
        additionalArguments: [v2MainWindowArg],
      },
    });
    const wc = win.webContents;
    const partition = wc.session;
    partition.setPermissionCheckHandler(() => false);
    partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    partition.on("will-download", suppressOpen);
    partition.webRequest.onBeforeRequest(v2RendererRequests(indexPath));
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    for (const event of ["will-frame-navigate", "will-redirect", "will-attach-webview"]) wc.on(event, suppressOpen);
    const rendererUrl = pathToFileURL(indexPath).href;
    let documentStarted = false;
    wc.on("did-start-navigation", (details, url, isInPlace, isMainFrame) => {
      if (!(details.isMainFrame ?? isMainFrame) || (details.isSameDocument ?? isInPlace)) return;
      if (documentStarted || (details.url ?? url) !== rendererUrl) {
        binding?.dispose();
        wc.stop();
        fail();
      }
      documentStarted = true;
    });
    wc.on("preload-error", fail);
    wc.on("render-process-gone", fail);
    binding = registerV2MainWindowSessionIpc({ ipcMain, webContents: wc, rendererUrl, runtime });
    await win.loadFile(indexPath);
    if (quitting || failed) return;
    if (!binding.isBound()) throw new Error("Main preload did not bind");
    win.show();
  })();
  void ready.catch(fail);
  return ready;
}
