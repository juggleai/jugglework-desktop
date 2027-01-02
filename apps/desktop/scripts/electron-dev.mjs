import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { windowsAnnotationDevDir, windowsAnnotationDevEnabled } from '../electron/meeting-window-windows-dev.mjs';
import { hyperFramesDevEnv } from './hyperframes-dev-env.mjs';
import { isViteClient } from './vite-client-probe.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(__dirname, "..");
const repoRoot = resolve(desktopRoot, "../..");
const electronSidecarDir = resolve(desktopRoot, "resources", "sidecars");
const electronHelperDir = resolve(desktopRoot, "resources", "helpers");
const defaultDevDataDir = resolve(
  process.env.HOME ?? process.env.USERPROFILE ?? repoRoot,
  ".jugglework",
  "jugglework-dev",
);

const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const nodeCmd = process.execPath;
const portValue = Number.parseInt(process.env.PORT ?? "", 10);
const devPort = Number.isFinite(portValue) && portValue > 0 ? portValue : 5173;
const explicitStartUrl = process.env.JUGGLEWORK_ELECTRON_START_URL?.trim() || "";
const startUrl = explicitStartUrl || `http://localhost:${devPort}`;
const viteProbeUrls = explicitStartUrl
  ? [explicitStartUrl]
  : [
      `http://127.0.0.1:${devPort}`,
      `http://[::1]:${devPort}`,
      `http://localhost:${devPort}`,
    ];

function needsShell(command) {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
}

function run(command, args, options = {}) {
  return spawn(command, args, {
    stdio: ["ignore", "inherit", "inherit"],
    shell: needsShell(command),
    ...options,
  });
}

function runSync(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: needsShell(command),
    ...options,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

async function fetchWithTimeout(url, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeHost(host, port) {
  return new Promise((resolveCheck) => {
    const socket = net.createConnection({ host, port });
    const onDone = (ready) => {
      socket.removeAllListeners();
      socket.destroy();
      resolveCheck(ready);
    };
    socket.setTimeout(1200);
    socket.once("connect", () => onDone(true));
    socket.once("timeout", () => onDone(false));
    socket.once("error", () => onDone(false));
  });
}

async function looksLikeVite(url) {
  try {
    const response = await fetchWithTimeout(`${url}/@vite/client`);
    if (!response.ok) return false;
    const body = await response.text();
    return isViteClient(response.headers.get("content-type"), body);
  } catch {
    return false;
  }
}

async function portIsOpenForVite(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const port = Number.parseInt(parsed.port || (parsed.protocol === "https:" ? "443" : "80"), 10);
    if (!Number.isFinite(port)) return false;
    return probeHost(host, port);
  } catch {
    return false;
  }
}

async function waitForVite(url, timeoutMs = 60_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    for (const candidate of [url, ...viteProbeUrls].filter(Boolean)) {
      if (await looksLikeVite(candidate)) {
        return candidate;
      }
    }
    for (const candidate of [url, ...viteProbeUrls].filter(Boolean)) {
      if (await portIsOpenForVite(candidate)) {
        return candidate;
      }
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${viteProbeUrls.join(", ")}`);
}

function signalTree(child, signal) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // ignore
    }
    return;
  }

  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // ignore
    }
  }
}

function restoreTerminal() {
  try {
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
      process.stdin.setRawMode(false);
    }
  } catch {
    // ignore
  }
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveWait) => {
    let settled = false;
    const finish = (clean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      resolveWait(clean);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", onExit);
  });
}

async function waitForChildren(children, timeoutMs) {
  const results = await Promise.all(children.map((child) => waitForExit(child, timeoutMs)));
  return results.every(Boolean);
}

let uiChild = null;
let electronChild = null;
let stopping = false;

async function stopAll(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  restoreTerminal();

  const children = [electronChild, uiChild].filter(Boolean);
  for (const child of children) signalTree(child, "SIGINT");

  const stoppedCleanly = await waitForChildren(children, 2_000);
  if (!stoppedCleanly) {
    for (const child of children) signalTree(child, "SIGTERM");
    await waitForChildren(children, 1_000);
  }

  restoreTerminal();
  process.exit(exitCode);
}

// Ctrl+C is an expected way to stop the development stack. Exit cleanly after
// its child processes are gone so pnpm does not report a recursive-run failure.
process.once("SIGINT", () => void stopAll(0));
process.once("SIGTERM", () => void stopAll(143));


if (process.env.JUGGLEWORK_ELECTRON_SKIP_SHARED_PREPARE !== "1") {
  runSync(nodeCmd, [resolve(__dirname, "prepare-sidecar.mjs"), "--force", "--outdir", electronSidecarDir], { cwd: desktopRoot });
  runSync(nodeCmd, [resolve(__dirname, "prepare-computer-use-helper.mjs"), "--force", "--outdir", electronHelperDir], { cwd: desktopRoot });
  runSync(nodeCmd, [resolve(__dirname, "prepare-file-window-helper.mjs"), "--outdir", electronHelperDir], { cwd: desktopRoot });
  runSync(nodeCmd, [resolve(__dirname, "prepare-meeting-window-tracker.mjs"), "--outdir", electronHelperDir], { cwd: desktopRoot });
}

if (windowsAnnotationDevEnabled({ platform: process.platform, arch: process.arch, isPackaged: false, flag: process.env.JUGGLEWORK_WINDOW_ANNOTATION }) ||
    (process.platform === 'win32' && process.arch === 'x64' && process.env.JUGGLEWORK_SEMANTIC_OVERLAY_POC === '1')) {
  runSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', resolve(__dirname, 'prepare-meeting-window-identity-windows.ps1'),
    '-OutDir', windowsAnnotationDevDir(desktopRoot)], { cwd: desktopRoot });
}

if (process.platform === 'win32' && process.arch === 'x64' && process.env.JUGGLEWORK_SEMANTIC_OVERLAY_POC === '1') {
  runSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', resolve(__dirname, 'prepare-meeting-semantic-overlay-windows.ps1'),
    '-OutDir', resolve(desktopRoot, '.dev-helpers', 'semantic-overlay')], { cwd: desktopRoot });
}

// Keep Electron on compiled shared contracts even in local development. The
// renderer can consume TS through Vite, but Electron's Node loader cannot.
console.log("[electron-dev] Building @jugglework/types (tsup)...");
runSync(pnpmCmd, ["--filter", "@jugglework/types", "build"], { cwd: repoRoot });
runSync(pnpmCmd, ["--filter", "@jugglework/types", "build:electron-runtime"], { cwd: repoRoot });
runSync(nodeCmd, [resolve(__dirname, "build-file-window-preload.mjs")], { cwd: desktopRoot });

// Build the server TS to JS before checking its development import graph.
console.log("[electron-dev] Building jugglework-server (tsc)...");
runSync(pnpmCmd, ["--filter", "jugglework-server", "build"], { cwd: repoRoot });
runSync(pnpmCmd, ["--dir", desktopRoot, "exec", "electron", resolve(__dirname, "check-electron-runtime-imports.mjs"), "--dev"], {
  cwd: repoRoot,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
});

const initialProbeUrls = [startUrl, ...viteProbeUrls].filter(Boolean);
let viteReady = false;
for (const candidate of initialProbeUrls) {
  if (await looksLikeVite(candidate)) {
    viteReady = true;
    break;
  }
}

if (!viteReady) {
  for (const candidate of initialProbeUrls) {
    if (await portIsOpenForVite(candidate)) {
      viteReady = true;
      break;
    }
  }
}

if (!viteReady) {
  uiChild = run(pnpmCmd, ["-w", "dev:ui"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(devPort),
      VITE_DEN_BASE_URL: process.env.VITE_DEN_BASE_URL ?? "https://work.jugglework.cn",
      JUGGLEWORK_DEV_MODE: process.env.JUGGLEWORK_DEV_MODE ?? "1",
      JUGGLEWORK_DATA_DIR: process.env.JUGGLEWORK_DATA_DIR ?? defaultDevDataDir,
    },
  });
}

const resolvedStartUrl = await waitForVite(startUrl);

// Optional Electron CDP for external debugging / raw CDP clients.
// NOT required for the built-in browser (uses native webContents APIs).
// Set JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT=9823 to enable.
const cdpPortRaw = process.env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT?.trim() ?? "";
const cdpPort = cdpPortRaw === "" || cdpPortRaw === "0" ? "" : cdpPortRaw;
const localVite = !explicitStartUrl && !cdpPort && await looksLikeVite(resolvedStartUrl);
const hyperFramesEnv = hyperFramesDevEnv(process.env, localVite);
const previewArgs = ["--sound-dev-catalog", "--music-dev-catalog"].filter(flag => process.argv.includes(flag));
const musicDevCatalog = previewArgs.includes("--music-dev-catalog");
if (previewArgs.length > 1) {
  console.error("[electron-dev] dev:sound 与 dev:music 请分别启动。");
  await stopAll(1);
}
if (previewArgs.length && (!localVite || (process.env.JUGGLEWORK_DEV_MODE ?? "1") !== "1" || process.env.NODE_ENV === "production")) {
  console.error(`[electron-dev] dev:${musicDevCatalog ? "music" : "sound"} 需要本机 Vite 开发环境，请关闭自定义启动地址和远程调试。`);
  await stopAll(1);
}

const electronExecutable = createRequire(import.meta.url)("electron");

/** 启动源码开发版；应用请求重启时复用开发会话及前端服务。 */
function launchElectron() {
  let relaunchRequested = false;
  const child = run(electronExecutable, ["./electron/main.mjs", ...previewArgs], {
    cwd: desktopRoot,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    env: {
      ...process.env,
      JUGGLEWORK_DEV_MODE: process.env.JUGGLEWORK_DEV_MODE ?? "1",
      JUGGLEWORK_DATA_DIR: process.env.JUGGLEWORK_DATA_DIR ?? defaultDevDataDir,
      JUGGLEWORK_ELECTRON_START_URL: resolvedStartUrl,
      ...hyperFramesEnv,
      ...(musicDevCatalog ? { JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: "0" } : {}),
      ...(cdpPort ? { JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: cdpPort } : {}),
    },
  });
  electronChild = child;
  child.on("message", (message) => {
    if (message && typeof message === "object" && "type" in message && message.type === "jugglework:dev-relaunch") relaunchRequested = true;
  });
  child.once("error", (error) => {
    console.error("[electron-dev] Electron failed to start:", error.message);
    void stopAll(1);
  });
  child.once("exit", (code) => {
    if (stopping) return;
    // TIPS：只有正常完成退出保存、明确请求重启才拉起新进程；崩溃不自动循环重试。
    if (relaunchRequested && code === 0) {
      console.log("[electron-dev] Relaunching Electron; keeping Vite running.");
      launchElectron();
      return;
    }
    void stopAll(code ?? 1);
  });
}

launchElectron();

if (cdpPort) {
  console.log(`[jugglework] Electron CDP exposed at http://127.0.0.1:${cdpPort}`);
}
