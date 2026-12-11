import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { get, request } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const denied = () => new Error("Isolated session read unavailable");
const identifier = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
const channel = "jugglework:isolated-session-read";
const require = createRequire(import.meta.url);

async function readLoopbackJson(port, token, endpoint, signal) {
  // Use a one-off direct connection, independent of HTTP_PROXY and Electron's
  // system proxy. Never forward bearer credentials to a redirect target.
  const response = await new Promise((resolve, reject) => {
    get({ hostname: "127.0.0.1", port, path: endpoint, agent: false, signal,
      headers: { Authorization: `Bearer ${token}`, "Cache-Control": "no-store" } }, resolve).once("error", reject);
  });
  const status = response.statusCode;
  if (status !== 200) {
    response.destroy();
    return { status, data: null };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) throw denied();
    chunks.push(chunk);
  }
  return { status, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}

function privatePath(file, kind) {
  const stat = lstatSync(file);
  if (!(kind === "directory" ? stat.isDirectory() : stat.isFile()) ||
      !process.getuid || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) throw denied();
  return stat;
}

// Legacy contract: a private handoff.json and an empty workspace/ sibling in
// a private, disposable child of the system temp dir. The launcher owns the
// separate Product Server and its state (server.json in the same parent).
// Keep that server bound to this target for the window's lifetime; do not
// recycle the binding into a legacy server. Requires POSIX owner/mode checks.
export function readIsolatedSessionHandoff(file, temp = tmpdir()) {
  return parseHandoff(file, temp, false);
}

function parseHandoff(file, temp, inputMode) {
  // A separate opt-in filename; no path in either JSON document is authority.
  const verified = path.basename(file) === (inputMode ? "verified-input-handoff.json" : "verified-handoff.json");
  if (inputMode && !verified) throw denied();
  if (!path.isAbsolute(file) || file !== path.resolve(file) || (!verified && path.basename(file) !== "handoff.json")) throw denied();
  const root = path.dirname(path.resolve(file));
  const tempRoot = realpathSync(temp);
  // Accept the OS temp-dir alias (e.g. /var on macOS), but not workspace or
  // handoff symlinks, including a symlink in place of the private parent.
  if (verified) {
    if (process.platform !== "darwin" || process.arch !== "arm64" || realpathSync(root) !== root) throw denied();
    for (let at = path.dirname(root); ; at = path.dirname(at)) {
      const stat = lstatSync(at);
      if (!stat.isDirectory() || (stat.uid !== 0 && stat.uid !== process.getuid()) || (stat.mode & 0o022)) throw denied();
      if (at === path.dirname(at)) break;
    }
  } else if (realpathSync(path.dirname(root)) !== tempRoot) throw denied();
  privatePath(root, "directory");
  const handoffStat = privatePath(file, "file");
  if (handoffStat.nlink !== 1 || handoffStat.size > 4096) throw denied();
  const canonicalRoot = realpathSync(root);
  let parent = canonicalRoot;
  if (verified) for (const name of ["opencode-v2-managed", "runtime"]) {
    parent = path.join(parent, name);
    privatePath(parent, "directory");
  }
  const workspace = path.join(parent, "workspace");
  privatePath(workspace, "directory");
  if (verified) {
    // Align with the managed Server's no-ACL requirement. POSIX mode bits
    // alone cannot establish privacy for a persistent Darwin handoff.
    const paths = [file, workspace, parent, path.dirname(parent)];
    for (let at = root; ; at = path.dirname(at)) {
      paths.push(at);
      if (at === path.dirname(at)) break;
    }
    if (/^\s+\d+: /m.test(execFileSync("/bin/ls", ["-dle", ...paths], { encoding: "utf8", env: { LC_ALL: "C" } }))) throw denied();
  }
  if (!verified && readdirSync(workspace).length !== 0) throw denied();
  const input = JSON.parse(readFileSync(file, "utf8"));
  const credential = inputMode ? "collaboratorToken" : "viewerToken";
  if (!input || Object.keys(input).sort().join(",") !== [credential, "port", "sessionId", "workspaceId"].sort().join(",")) throw denied();
  const { port, [credential]: token, workspaceId, sessionId } = input;
  if (verified && (typeof sessionId !== "string" || !/^ses_[a-zA-Z0-9_-]{1,252}$/.test(sessionId))) throw denied();
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof token !== "string" || !/^[\x21-\x7e]{1,512}$/.test(token) ||
      !identifier(workspaceId) || workspaceId.startsWith("rem_") || !(sessionId === null || identifier(sessionId))) throw denied();
  return { port, [credential]: token, workspace, workspaceId, sessionId, tempRoot, configPath: path.join(canonicalRoot, "server.json") };
}

export async function startIsolatedSessionRead(file) {
  return startWindow(readIsolatedSessionHandoff(file), false);
}

export async function startIsolatedSessionInput(file) {
  return startWindow(parseHandoff(file, tmpdir(), true), true);
}

export function singlePrompt(target, signal) {
  const requestId = randomUUID();
  let claimed = false;
  return async text => {
    if (claimed || typeof text !== "string" || !text.trim() || text.length > 4096) throw denied();
    claimed = true;
    // Claim before any bytes leave this process. Concurrent windows, crashes
    // and ambiguous transport failures must never reopen the send slot.
    writeFileSync(path.join(path.dirname(target.configPath), "verified-input.claim"), requestId, { flag: "wx", mode: 0o600, flush: true });
    const body = JSON.stringify({ requestId, text });
    await new Promise((resolve, reject) => {
      request({ hostname: "127.0.0.1", port: target.port, method: "POST", agent: false,
        path: `/workspace/${target.workspaceId}/sessions/${target.sessionId}/prompt`, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        headers: { authorization: `Bearer ${target.collaboratorToken}`, "content-type": "application/json" } }, res => {
          res.destroy();
          if (res.statusCode === 202) resolve(); else reject(denied());
        }).once("error", reject).end(body);
    });
  };
}

async function startWindow(target, inputMode) {
  const { app, BrowserWindow, ipcMain, Menu } = require("electron");
  const profile = mkdtempSync(path.join(target.tempRoot, "jugglework-session-read-"));
  const removeProfile = () => { try { rmSync(profile, { recursive: true, force: true }); } catch {} };
  process.once("exit", removeProfile);
  app.once("quit", removeProfile);
  // Before app.ready: never attach to the installed application's profile,
  // protocol, singleton, keychain or persistent browser partition.
  for (const name of ["userData", "sessionData", "crashDumps"]) {
    const dir = path.join(profile, name);
    mkdirSync(dir);
    app.setPath(name, dir);
  }
  app.setAppLogsPath(path.join(profile, "logs"));
  app.commandLine.appendSwitch("disable-background-networking");
  app.commandLine.appendSwitch("use-mock-keychain");
  const lifetime = new AbortController();
  const read = (endpoint, timeout = 6000) => readLoopbackJson(target.port, inputMode ? target.collaboratorToken : target.viewerToken, endpoint,
    AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]));
  // These product routes only inspect the registry and auth, not the engine.
  const [{ data: auth }, { data: status }] = await Promise.all([read("/whoami"), read("/status")]);
  if (auth?.actor?.type !== "remote" || auth.actor.scope !== (inputMode ? "collaborator" : "viewer") || status?.readOnly !== !inputMode ||
      status.workspaceCount !== 1 || status.workspace?.id !== target.workspaceId || status.workspace.path !== target.workspace ||
      status.workspace.workspaceType !== "local" || status.workspace.fileAssistantManaged || status.workspace.baseUrl ||
      !Array.isArray(status.authorizedRoots) || status.authorizedRoots.length !== 1 || status.authorizedRoots[0] !== target.workspace ||
      status.server?.host !== "127.0.0.1" || status.server.port !== target.port || status.server.configPath !== target.configPath) throw denied();

  await app.whenReady();
  Menu.setApplicationMenu(null);
  const directory = app.isPackaged ? path.join(process.resourcesPath, "app-dist") : fileURLToPath(new URL("../../app/dist/", import.meta.url));
  const html = path.join(directory, "isolated-session-read.html");
  const page = pathToFileURL(html).href;
  const assets = pathToFileURL(path.join(directory, "assets") + path.sep).href;
  const win = new BrowserWindow({ title: inputMode ? "JuggleWork — Single Session Input" : "JuggleWork — Read-only Session", show: false, width: 900, height: 680,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
      partition: `isolated-session-read-${randomUUID()}`, preload: fileURLToPath(new URL(inputMode ? "./isolated-session-input-preload.cjs" : "./isolated-session-read-preload.cjs", import.meta.url)) },
  });
  const wc = win.webContents;
  const partition = wc.session;
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  partition.on("will-download", event => event.preventDefault());
  partition.webRequest.onBeforeRequest(({ url, method, resourceType }, done) => {
    const allowed = (url === page && resourceType === "mainFrame") ||
      (url.startsWith(assets) && /^[\w.-]+\.(?:js|css)$/.test(url.slice(assets.length)) && ["script", "stylesheet"].includes(resourceType));
    done({ cancel: method !== "GET" || !allowed });
  });
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-frame-navigate", event => event.preventDefault());
  wc.on("will-redirect", event => event.preventDefault());

  let ready = false;
  let stopped = false;
  const stop = () => {
    stopped = true;
    lifetime.abort();
    clearTimeout(deadline);
    ipcMain.removeHandler(channel);
    if (inputMode) ipcMain.removeHandler("jugglework:isolated-session-input");
  };
  const fail = () => {
    if (stopped) return;
    stop();
    console.error("[isolated-session-read] Renderer unavailable");
    app.exit(1);
  };
  const deadline = setTimeout(fail, 15000);
  wc.on("preload-error", fail);
  wc.on("render-process-gone", fail);
  wc.on("did-fail-load", (_event, _code, _message, _url, mainFrame) => { if (mainFrame) fail(); });
  win.on("closed", () => { if (!stopped) { stop(); app.quit(); } });
  app.on("before-quit", () => { if (!stopped) stop(); });

  const workspace = `/workspace/${target.workspaceId}`;
  let reading = false;
  let candidate = false;
  const allowedSender = event => !stopped && event.sender === wc && event.senderFrame === wc.mainFrame && event.senderFrame?.url === page;
  let confirmedEmpty = false;
  if (inputMode) {
    const send = singlePrompt(target, lifetime.signal);
    ipcMain.handle("jugglework:isolated-session-input", async (event, text, ...extra) => {
      if (!allowedSender(event) || !ready || !candidate || !confirmedEmpty || extra.length) throw denied();
      try { await send(text); } catch { throw denied(); }
    });
  }
  ipcMain.handle(channel, async (event, action, ...args) => {
    if (!allowedSender(event) || args.length) throw denied();
    if (action === "target") return { workspaceId: target.workspaceId, sessionId: target.sessionId };
    if (action === "ready") {
      if (!ready) { ready = true; clearTimeout(deadline); win.show(); }
      return;
    }
    if (action === "failed") { fail(); return; }
    const endpoint = action === "capability" ? `${workspace}/session-read-capabilities` :
      action === "snapshot" && candidate && target.sessionId ? `${workspace}/sessions/${target.sessionId}/snapshot?limit=100` : null;
    if (!endpoint || reading) throw denied();
    reading = true;
    try {
      if (action === "capability") candidate = false;
      const reply = await read(endpoint, 12000);
      if (inputMode && action === "snapshot") confirmedEmpty = reply.status === 200 && reply.data?.item?.session?.id === target.sessionId &&
        reply.data.item.status?.type === "idle" && Array.isArray(reply.data.item.messages) && reply.data.item.messages.length === 0;
      if (action === "capability") candidate = reply.status === 200 && reply.data?.mode === "product-snapshot";
      return reply;
    } catch { throw denied(); }
    finally { reading = false; }
  });
  await win.loadFile(html).catch(fail);
}
