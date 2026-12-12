import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(__dirname, "..");
const repoRoot = resolve(desktopRoot, "../..");
const electronSidecarDir = resolve(desktopRoot, "resources", "sidecars");
const electronHelperDir = resolve(desktopRoot, "resources", "helpers");
const uiControlMcpDir = resolve(desktopRoot, "resources", "jugglework-ui-mcp");
const electronRoot = resolve(desktopRoot, "electron");
const packagedServerRoot = resolve(desktopRoot, "server");

const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const nodeCmd = process.execPath;

function needsShell(command) {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
}

function run(command, args, cwd, env) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: needsShell(command),
    env: env ? { ...process.env, ...env } : process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run(nodeCmd, [resolve(__dirname, "buildJuggleGame.mjs")], repoRoot);
run(nodeCmd, [resolve(__dirname, "buildToonFactory.mjs")], repoRoot);

run(nodeCmd, [resolve(__dirname, "prepare-sidecar.mjs"), "--force", "--outdir", electronSidecarDir], desktopRoot);
run(nodeCmd, [resolve(__dirname, "prepare-computer-use-helper.mjs"), "--force", "--outdir", electronHelperDir], desktopRoot);
run(nodeCmd, [resolve(__dirname, "prepare-file-window-helper.mjs"), "--outdir", electronHelperDir], desktopRoot);
run(nodeCmd, [resolve(__dirname, "prepare-meeting-window-tracker.mjs"), "--outdir", electronHelperDir], desktopRoot);
run(nodeCmd, [resolve(__dirname, "prepare-jugglework-ui-mcp.mjs")], desktopRoot);
run(nodeCmd, [resolve(__dirname, "verify-jugglework-ui-mcp.mjs"), "--entry", resolve(uiControlMcpDir, "index.mjs")], desktopRoot);
// Electron's embedded Node runtime cannot execute workspace TypeScript source.
// Build shared runtime contracts first, then verify Electron resolves their JS output.
run(pnpmCmd, ["--filter", "@jugglework/types", "build"], repoRoot);
run(pnpmCmd, ["--filter", "@jugglework/types", "build:electron-runtime"], repoRoot);
run(nodeCmd, [resolve(__dirname, "build-file-window-preload.mjs")], desktopRoot);
// Build the server TS → JS so Electron can import it in-process
run(pnpmCmd, ["--filter", "jugglework-server", "build"], repoRoot);
// JUGGLEWORK_ELECTRON_BUILD tells Vite to emit relative asset paths so
// index.html resolves /assets/* correctly when loaded via file:// from
// inside the packaged .app bundle.
run(pnpmCmd, ["--filter", "@jugglework/app", "build"], repoRoot, {
  JUGGLEWORK_ELECTRON_BUILD: "1",
});
// Copy constants.json next to server dist so the packaged asar can resolve it.
// Also patch the compiled import path so it works from both dev and packaged layouts.
const serverDistDir = resolve(repoRoot, "apps", "server", "dist");
const constantsSrc = resolve(repoRoot, "constants.json");
copyFileSync(constantsSrc, resolve(serverDistDir, "constants.json"));
const serverJsPath = resolve(serverDistDir, "server.js");
const serverJsSrc = readFileSync(serverJsPath, "utf8");
const patched = serverJsSrc.replace(
  /from\s+["']\.\.\/\.\.\/\.\.\/constants\.json["']/,
  'from "./constants.json"',
);
if (patched !== serverJsSrc) {
  writeFileSync(serverJsPath, patched, "utf8");
}
rmSync(packagedServerRoot, { recursive: true, force: true });
cpSync(serverDistDir, resolve(packagedServerRoot, "dist"), { recursive: true });
copyFileSync(resolve(repoRoot, "apps", "server", "package.json"), resolve(packagedServerRoot, "package.json"));
// Fail before electron-builder if the staged plugins are stale tsc output.
// Those files run outside app.asar and cannot resolve workspace dependencies.
run(nodeCmd, [
  resolve(repoRoot, "apps", "server", "script", "verify-opencode-plugin-bundles.mjs"),
  "--dir",
  resolve(packagedServerRoot, "dist", "opencode-plugins"),
], repoRoot);
// TIPS: 从桌面暂存目录导入 Server，避免源码 Server 的 node_modules 掩盖安装包漏带的依赖。
run(pnpmCmd, ["--dir", desktopRoot, "exec", "electron", resolve(__dirname, "check-electron-runtime-imports.mjs")], repoRoot, {
  ELECTRON_RUN_AS_NODE: "1",
});
for (const fileName of readdirSync(electronRoot).filter((name) => name.endsWith(".mjs")).sort()) {
  run(nodeCmd, ["--check", resolve(electronRoot, fileName)], repoRoot);
}
run(nodeCmd, [resolve(__dirname, "check-electron-bridge.mjs")], repoRoot);

process.stdout.write(
  `${JSON.stringify(
    {
      ok: true,
      renderer: "apps/app/dist",
      electronMain: "apps/desktop/electron/main.mjs",
      electronPreload: "apps/desktop/electron/preload.mjs",
      fileWindowPreload: "apps/desktop/dist/preload/file-window-preload.cjs",
      uiControlMcp: "apps/desktop/resources/jugglework-ui-mcp/index.mjs",
    },
    null,
    2,
  )}\n`,
);
