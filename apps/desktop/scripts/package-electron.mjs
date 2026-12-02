import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export function packagingEnvironment(platform = process.platform, environment = process.env) {
  const result = { ...environment };
  // The release wrapper supplies an explicit Developer ID. Generic macOS packaging is a
  // local build, but it must still execute our custom signer so the signed Office SDK hash
  // is recorded before the outer app is sealed. Without an identity electron-builder skips
  // that hook, and a later deep ad-hoc sign silently invalidates the Office manifest.
  if (platform === "darwin" && !String(result.CSC_NAME ?? "").trim()) {
    result.CSC_NAME = "-";
    result.JUGGLEWORK_COMPUTER_USE_CODESIGN_IDENTITY = "-";
  }
  return result;
}

export function runElectronBuilder(args = process.argv.slice(2), dependencies = {}) {
  const spawn = dependencies.spawn ?? spawnSync;
  const platform = dependencies.platform ?? process.platform;
  const environment = packagingEnvironment(platform, dependencies.environment ?? process.env);
  const command = platform === "win32" ? "pnpm.cmd" : "pnpm";
  const forwarded = args[0] === "--" ? args.slice(1) : args;
  const result = spawn(command, ["exec", "electron-builder", "--config", "electron-builder.yml", ...forwarded], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: "inherit",
    env: environment,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`electron-builder failed with status ${result.status}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runElectronBuilder();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
