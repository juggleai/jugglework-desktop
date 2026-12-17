import { execFileSync, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareDevV2 } from "../electron/dev-v2-profile.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const appRoot = resolve(desktop, "../app");
const types = resolve(desktop, "../../packages/types");

export async function launchDevV2() {
  const { root, env } = prepareDevV2();
  let vite, child, stopping;
  function stop() {
    stopping = true;
    if (!child?.pid) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => clearTimeout(timer));
  }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    // Use installed tools directly. No Corepack bootstrap, v1 sidecar prep,
    // shared Vite port, shell configuration or renderer .env files.
    /** @satisfies {import("node:child_process").ExecFileSyncOptions} */
    const build = { cwd: types, stdio: "inherit", env: { ...env, PATH: `${dirname(process.execPath)}:${env.PATH}` } };
    const tsup = join(types, "node_modules/.bin/tsup");
    execFileSync(tsup, [], build);
    execFileSync(tsup, ["--config", "tsup.electron.config.ts"], build);
    execFileSync(process.execPath, [join(desktop, "scripts/build-file-window-preload.mjs")], build);
    const { createServer } = await import("../../app/node_modules/vite/dist/node/index.js");
    // Vite 6 treats port 0 as its shared default. Fail on collision instead.
    vite = await createServer({ root: appRoot, envFile: false, cacheDir: join(root, "vite"),
      server: { host: "127.0.0.1", port: randomInt(51001, 65536), strictPort: true } });
    await vite.listen();
    if (stopping) return 0;
    const { port } = /** @type {import("node:net").AddressInfo} */ (vite.httpServer.address());
    const electron = createRequire(import.meta.url)("electron");
    child = spawn(electron, [join(desktop, "electron/main.mjs"), "--use-mock-keychain",
      `--user-data-dir=${env.JUGGLEWORK_ELECTRON_USERDATA}`], {
      cwd: root, stdio: ["ignore", "inherit", "inherit", "ipc"],
      env: { ...env, JUGGLEWORK_ELECTRON_START_URL: `http://127.0.0.1:${port}` },
    });
    const [code] = await once(child, "exit");
    return stopping ? 0 : code ?? 1;
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    try { await vite?.close(); }
    finally {
      process.chdir(desktop);
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
