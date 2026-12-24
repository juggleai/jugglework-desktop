import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));

function run(label, command, args) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${label}: ${result.signal ?? `exit ${result.status}`}`);
}

try {
  if (process.argv.length !== 2 || process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("Usage: node apps/desktop/scripts/hyperframes-local-check.mjs (macOS arm64; no project input)");
  }
  run("App Sandbox helper probe", "python3", ["-B", "apps/desktop/scripts/hyperframes-isolation.py"]);
  run("Producer render of the repository's trusted fixture", process.execPath, ["apps/server/script/hyperframes-smoke.mjs"]);
  run("HyperFrames server tests", "bun", ["test", "apps/server/src/hyperframes"]);
  console.log("\nPASS: local development checks. The helper and Producer run separately; plugin preview and untrusted source execution are not enabled.");
} catch (error) {
  console.error(`HyperFrames local checks did not pass: ${error.message}`);
  process.exitCode = 1;
}
