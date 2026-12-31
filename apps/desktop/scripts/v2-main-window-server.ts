// Private Bun child of the host. Launch with a clean environment, private
// HOME/TMPDIR, BUN_RUNTIME_TRANSPILER_CACHE_PATH=0, and --no-env-file --no-install.
// The host owns the private state directory and synthetic loopback model listener.
import { execFileSync } from "node:child_process";
import { Console } from "node:console";
import { randomBytes } from "node:crypto";
import { fstatSync, readFile } from "node:fs";
import { lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Writable } from "node:stream";
import type { ServerConfig } from "../../server/src/types.js";

const workspaceId = "v2-main-window";
const canonicalShape = (path: string) => isAbsolute(path) && path === resolve(path) && !/[\x00-\x1f\x7f]/.test(path);
const isPipe = (fd: number) => {
  const info = fstatSync(fd);
  return info.isFIFO() || info.isSocket();
};

async function requirePrivateState(path: string, uid: number, reopen: boolean) {
  if (path === "/" || await realpath(path) !== path) throw new Error();
  const ancestors = [path];
  while (ancestors.at(-1) !== "/") ancestors.push(dirname(ancestors.at(-1)!));
  for (const dir of ancestors.reverse()) {
    const info = await lstat(dir);
    if (!info.isDirectory() || (dir === path
      ? info.uid !== uid || (info.mode & 0o7777) !== 0o700
      : (info.uid !== uid && info.uid !== 0) || (info.mode & 0o022) !== 0)) throw new Error();
  }
  const listing = execFileSync("/bin/ls", ["-dle", ...ancestors], {
    encoding: "utf8", env: { LC_ALL: "C" }, timeout: 5000, stdio: ["ignore", "pipe", "pipe"],
  });
  // macOS protects the home directory against deletion with a deny-only ACL.
  if (listing.split("\n").some(line => /^\s+\d+: /.test(line) && !/ deny delete$/.test(line))) throw new Error();
  const entries = await readdir(path);
  if (!reopen) {
    if (entries.length !== 0) throw new Error();
    return;
  }
  // No automatic provision or lock recovery. The verified lifecycle checks
  // the slot and its independent database anchor before enabling a provider.
  if (entries.sort().join(",") !== "home,opencode-v2-managed,tmp") throw new Error();
  for (const entry of entries) {
    const dir = join(path, entry);
    const info = await lstat(dir);
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700 || await realpath(dir) !== dir) throw new Error();
    const output = execFileSync("/bin/ls", ["-dle", dir], { encoding: "utf8", env: { LC_ALL: "C" }, timeout: 5000 });
    if (/^\s+\d+: /m.test(output)) throw new Error();
  }
}

async function run() {
  let stage = "Invalid private worker arguments or pipes";
  try {
    const uid = process.getuid?.();
    const [hostStateDir, bin, portArg, mode, ...extra] = process.argv.slice(2);
    const reopen = mode === "--reopen" || mode === "--reopen-cloud";
    const cloud = mode === "--test-cloud" || mode === "--reopen-cloud";
    if (process.platform !== "darwin" || process.arch !== "arm64" || !uid || extra.length || (mode !== undefined && !reopen && !cloud) || !hostStateDir || !bin || !portArg ||
        !canonicalShape(hostStateDir) || !canonicalShape(bin) || !/^[1-9][0-9]{0,4}$/.test(portArg) || Number(portArg) > 65535 ||
        !isPipe(0) || !isPipe(1) || (cloud && !isPipe(3))) throw new Error();
    // Bun can cache proxy settings before JS clears the environment.
    stage = "Private worker requires a proxy-free launch";
    if (Object.entries(process.env).some(([key, value]) => /^(http|https|all)_proxy$/i.test(key) && value)) throw new Error();

    // Subscribe before provisioning so early parent EOF still closes the engine.
    const stopped = Promise.withResolvers<void>();
    let stopping = false;
    const stop = () => { stopping = true; stopped.resolve(); };
    process.stdin.once("end", stop).once("close", stop).on("error", stop);
    process.stdout.on("error", stop);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    process.stdin.resume();
    try {
      let relayToken: string | undefined;
      if (cloud) {
        stage = "Invalid private test Cloud relay pipe";
        const received = new Promise<string>((resolve, reject) => readFile(3, "utf8", (error, value) => error ? reject(error) : resolve(value)));
        relayToken = await Promise.race([received, stopped.promise.then(() => undefined)]);
        if (stopping) return;
        if (!relayToken || !/^[a-f0-9]{64}$/.test(relayToken)) throw new Error();
      }
      stage = "Invalid private worker state directory";
      await requirePrivateState(hostStateDir, uid, reopen);
      if (stopping) return;

      stage = "Verified workspace startup failed";
      process.umask(0o077);
      process.chdir(hostStateDir);
      const home = join(hostStateDir, "home");
      const tmp = join(hostStateDir, "tmp");
      if (!reopen) for (const path of [home, tmp]) await mkdir(path, { mode: 0o700 });
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", HOME: home, CFFIXED_USER_HOME: home,
        TMPDIR: tmp, TMP: tmp, TEMP: tmp, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), XDG_RUNTIME_DIR: tmp });

      // Only the ready record may use stdout; shared HTTP diagnostics can
      // contain arbitrary request data and are not part of this protocol.
      const sink = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
      globalThis.console = new Console({ stdout: sink, stderr: sink });
      const { startServer } = await import("../../server/src/server.js");
      const { verifiedOpencodeV2WorkspacePath } = await import("../../server/src/opencode-v2-managed-candidate.js");
      if (stopping) return;
      const path = verifiedOpencodeV2WorkspacePath(hostStateDir);
      // config.token is the built-in collaborator token; keep it in memory.
      const token = randomBytes(32).toString("hex");
      const config: ServerConfig = {
        host: "127.0.0.1", port: 0, token, hostToken: randomBytes(32).toString("hex"),
        configPath: join(hostStateDir, "server.json"), readOnly: false, authorizedRoots: [path],
        workspaces: [{ id: workspaceId, name: "Synthetic main window", preset: "starter", workspaceType: "local", path }],
        approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
        tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty",
      };
      // The server verifies the binary pin and confines the engine to the
      // fixed loopback fixture model, with no caller-supplied provider config.
      const server = await startServer(config, { verifiedWorkspace: {
        workspaceId, hostStateDir, bin, ...(relayToken && reopen
          ? { action: "reopen", resumeCloud: true, testCloudRelay: { port: Number(portArg), token: relayToken } }
          : reopen
          ? { action: "reopen", reopenMainWindowRuns: { loopbackFixturePort: Number(portArg) } }
          : relayToken ? { action: "provision", testCloudRelay: { port: Number(portArg), token: relayToken } }
          : { action: "provision", mainWindowRuns: { localModelPort: Number(portArg) } }),
      } });
      try {
        stage = "Private worker ready pipe failed";
        if (!stopping) await new Promise<void>((resolve, reject) => {
          process.stdout.write(JSON.stringify({ port: server.port, workspaceId, token, version: "2.5.0" }) + "\n",
            error => error ? reject(error) : resolve());
        });
        await stopped.promise;
      } finally {
        try { await server.stop(); }
        catch { stage = "Verified workspace shutdown failed"; throw new Error(); }
      }
    } finally {
      process.stdin.destroy();
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  } catch {
    process.stderr.write(`[v2-main-window-server] ${stage}\n`);
    process.exitCode = 1;
  }
}

await run();
