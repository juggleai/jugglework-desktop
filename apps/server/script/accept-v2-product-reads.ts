import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childRun } from "../../desktop/scripts/real-engine-acceptance.mjs";

const pin = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
const arg = process.argv[2];
const electronMode = process.argv[3] === "--electron";
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 and sandbox-exec");
assert.ok(arg && isAbsolute(arg) && process.argv.length === (electronMode ? 4 : 3),
  "Usage: bun apps/server/script/accept-v2-product-reads.ts /absolute/path/to/opencode [--electron]");
const binary = await realpath(arg);
assert.equal(Bun.CryptoHasher.hash("sha256", await Bun.file(binary).arrayBuffer(), "hex"), pin, "OpenCode v2.5.0 binary hash mismatch");

const repo = await realpath(fileURLToPath(new URL("../../../", import.meta.url)));
let electron: string | undefined;
if (electronMode) {
  // Resolve the installed distribution, not ELECTRON_OVERRIDE_DIST_PATH or the running app.
  const desktopRequire = createRequire(join(repo, "apps/desktop/package.json"));
  const pkg = dirname(desktopRequire.resolve("electron/package.json"));
  const executable = (await readFile(join(pkg, "path.txt"), "utf8")).trim();
  assert.ok(executable && !isAbsolute(executable) && !executable.split("/").includes(".."), "Invalid installed Electron path");
  electron = await realpath(join(pkg, "dist", executable));
}
assert.ok(await Bun.file(join(repo, "apps/desktop/dist/runtime/desktop-remote-control.js")).exists(),
  "Build the Electron runtime contracts first: pnpm --filter @jugglework/types build:electron-runtime");
const home = await realpath(homedir());
const bun = await realpath(process.execPath);
const root = await realpath(await mkdtemp(join(tmpdir(), "jw-v2-product-reads-")));
const q = JSON.stringify;
try {
  for (const dir of ["home", "config", "data", "cache", "state", "tmp"]) await mkdir(join(root, dir));
  const bunfig = join(root, "bunfig.toml"), canary = join(root, "denied-read");
  await writeFile(bunfig, "# Isolated acceptance configuration\n");
  await writeFile(canary, "synthetic-canary");
  const env = { PATH: `${dirname(bun)}:/usr/bin:/bin`, HOME: join(root, "home"), TMPDIR: join(root, "tmp"),
    XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"),
    XDG_STATE_HOME: join(root, "state"), JUGGLEWORK_LOCAL_AUTOMATION_ENABLED: "0", JW_TEST_V2_READ_BINARY: binary,
    ...(electron && { JW_TEST_V2_READ_ELECTRON: electron }),
  };
  const profile = `(version 1)(allow default)
    (deny network*)
    (allow network-bind (local ip "localhost:*"))
    (allow network-inbound (local ip "localhost:*"))
    (allow network-outbound (remote ip "localhost:*"))
    (deny file-write* (require-all (require-not (subpath ${q(root)})) (require-not (literal "/dev/null"))))
    (deny file-read-data (require-all (subpath ${q(home)}) (require-not (subpath ${q(repo)})) (require-not (subpath ${q(root)}))))
    (deny file-read* (literal ${q(canary)}) (regex #"(^|/)\\.env($|[./])") (regex #"(^|/)Keychains(/|$)"))`;
  const args = ["--no-env-file", `--config=${bunfig}`, "--no-install"];
  // Probe the native errno: Bun's node:net translates Seatbelt EPERM into ECONNREFUSED.
  const probe = `
    open(my $file, '<', $ARGV[0]) and die 'file canary was readable';
    die "$!" unless $! == EPERM || $! == EACCES;
    alarm 3;
    socket(my $sock, PF_INET, SOCK_STREAM, IPPROTO_TCP) or die "$!";
    connect($sock, sockaddr_in(443, inet_aton('203.0.113.1'))) and die 'external egress allowed';
    die "$!" unless $! == EPERM || $! == EACCES;`;
  const run = (command: string[], timeout: number) => Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", profile, ...command], {
    cwd: root, env, timeout, stdout: "inherit", stderr: "inherit",
  });
  assert.equal(run(["/usr/bin/perl", "-MSocket", "-MErrno=EPERM,EACCES", "-e", probe, canary], 5000).exitCode, 0, "OS isolation preflight failed");
  console.info("PASS macOS sandbox: external TCP and file canary denied; fresh HOME/XDG");
  const output = await childRun("/usr/bin/sandbox-exec", ["-p", profile, bun, ...args, "test", "--no-orphans", "-t", "2.4 ",
    join(repo, "apps/server/src/opencode-v2-workspace.e2e.test.ts")], root, env, electronMode ? 65000 : 45000);
  if (electronMode) assert.match(output, /PASS Electron 44\.0\.0 SessionReadBoundary/);
} finally {
  await rm(root, { recursive: true, force: true });
}
