import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCandidate } from "./dev-v2.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const files = (dir, pattern) =>
  readdirSync(resolve(root, dir))
    .filter((name) => pattern.test(name))
    .map((name) => dir + "/" + name);
const run = (cmd, args, dir = ".", env = process.env) =>
  execFileSync(cmd, args, { stdio: "inherit", cwd: resolve(root, dir), env });
if (process.argv.includes("--engine")) {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("Requires macOS arm64");
  const bin = await resolveCandidate(tmpdir(), process.env.JUGGLEWORK_DEV_V2_BINARY);
  // Separate workers so that EOF and shutdown assertions have their own process.
  for (const name of ["v2-main-window-server", "v2-test-cloud-runtime", "dev-v2-window"])
    run("bun", ["test", "./apps/desktop/scripts/" + name + ".test.ts"], ".", {
      ...process.env,
      JUGGLEWORK_TEST_V2_MANAGED_BIN: bin,
    });
} else {
  run(process.execPath, [
    "--test",
    ...files("apps/desktop/electron", /v2.*\.test\.mjs$/),
    ...files("apps/desktop/scripts", /^(dev-v2|v2-.*)\.test\.mjs$/),
  ]);
  run(
    "bun",
    [
      "test",
      "--preload",
      "./tests/product-lexical-preload.mjs",
      ...files(
        "apps/app/tests",
        /^(main-window-session-route|product-(attachment|session-ipc|workspace-shell|session-sync))\.test\.tsx?$/,
      ).map((path) => "./" + path.slice("apps/app/".length)),
    ],
    "apps/app",
  );
  run("bun", [
    "test",
    ...files("apps/server/src", /^opencode-v2-(?!.*\.e2e\.).*\.test\.ts$/),
    ...files("apps/server/src/native-actions", /^opencode-v2-.*\.test\.ts$/),
    "apps/server/src/opencode-plugins/v2.5.0/jugglework-capabilities-knowledge.test.js",
  ]);
}
