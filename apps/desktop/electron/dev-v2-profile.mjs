import { userInfo } from "node:os";
import { execFileSync } from "node:child_process";
import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join } from "node:path";
import { BUN_TRUSTED_RELEASE, sha256File } from "./toonFactoryBundle.mjs";

let active = null;
export function getDevV2Profile() {
  return active;
}

const native = ["home", "appData", "userData", "sessionData", "temp", "desktop", "documents",
  "downloads", "music", "pictures", "videos", "logs", "crashDumps"];
const paths = {
  HOME: "home", CFFIXED_USER_HOME: "home", USERPROFILE: "home", APPDATA: "appData", LOCALAPPDATA: "data",
  TMPDIR: "temp", TMP: "temp", TEMP: "temp", MAC_CHROMIUM_TMPDIR: "temp",
  XDG_CONFIG_HOME: "config", XDG_DATA_HOME: "data", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state", XDG_RUNTIME_DIR: "run",
  JUGGLEWORK_DATA_DIR: "data", JUGGLEWORK_ELECTRON_USERDATA: "userData", JUGGLEWORK_RUNTIME_DB: "data/runtime.sqlite",
  JUGGLEWORK_SERVER_CONFIG: "config/server.json", JUGGLEWORK_ENV_STORE: "config/env.json",
  JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH: "config/desktop-bootstrap.json", JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR: "bundle",
  JUGGLEWORK_MEETING_CONFIG: "config/meeting.json", OPENCODE_TEST_HOME: "home",
  OPENCODE_CONFIG_DIR: "opencode", OPENCODE_CONFIG: "opencode/opencode.json",
};

function checkMode(inElectron = false) {
  const env = process.env;
  if (process.platform !== "darwin" || process.arch !== "arm64" || env.JUGGLEWORK_DEV_OPENCODE_V2 !== "1" ||
      env.JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF !== undefined || env.JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF !== undefined ||
      env.JUGGLEWORK_V2_MAIN_WINDOW_PROFILE !== undefined) throw new Error("Expected exclusive macOS arm64 v2 development mode");
  try {
    return realpathSync.native(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { env: {}, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {
    // Sandboxed macOS may deny confstr without TMPDIR. The Electron child
    // inherits a new TMPDIR beneath its profile, not the parent's directory.
    const path = realpathSync.native(inElectron ? dirname(process.cwd()) : env.TMPDIR ?? "");
    const stat = lstatSync(path);
    if (!/^\/private\/var\/folders\/[a-z0-9_-]{2}\/[a-z0-9_-]+\/T$/.test(path) || !stat.isDirectory() ||
        stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) throw new Error("Missing private Darwin temporary directory");
    return path;
  }
}

function pinned(file, digest) {
  if (!isAbsolute(file)) throw new Error("Expected absolute executable path");
  let resolved;
  try { resolved = realpathSync.native(file); }
  catch (error) {
    if (error.code !== "ENOENT" || basename(file) !== "opencode") throw error;
    throw new Error("OpenCode v2.5.0 missing. Run pnpm prepare:dev:v2 or set JUGGLEWORK_DEV_V2_BINARY to the official macOS arm64 executable.");
  }
  if (!lstatSync(resolved).isFile()) throw new Error("Expected regular executable");
  accessSync(resolved, constants.X_OK);
  if (sha256File(resolved) !== digest) throw new Error(`SHA-256 mismatch: ${basename(file)}`);
  return resolved;
}

function verifyTools(temp) {
  const bun = pinned("/opt/homebrew/bin/bun", BUN_TRUSTED_RELEASE.targets["darwin-arm64"].binarySha256);
  const bin = pinned(process.env.JUGGLEWORK_DEV_V2_BINARY ?? join(temp, "opencode/opencode-v2.5.0-darwin-arm64/opencode"),
    "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815");
  // Importing main-legacy to query a capability would already start v1.
  // The host owner adds this exact declaration only after wiring the runtime
  // and skipping both CDP auto-discovery and legacy session restoration.
  const source = readFileSync(new URL("./main-legacy.mjs", import.meta.url), "utf8");
  if (!source.startsWith("export const DEV_OPENCODE_V2_READY = true;\n")) throw new Error("main-legacy.mjs has not opted into v2 development");
  return { bun, bin };
}

function environment(root, bin) {
  const cloud = process.env.JUGGLEWORK_DEV_V2_CLOUD ?? "staging";
  if (cloud !== "staging" && cloud !== "production") throw new Error("Invalid dev v2 Cloud environment");
  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8",
    JUGGLEWORK_DEV_MODE: "1", JUGGLEWORK_DEV_OPENCODE_V2: "1", JUGGLEWORK_DEV_V2_BINARY: bin,
    JUGGLEWORK_DEV_V2_CLOUD: cloud,
    JUGGLEWORK_ELECTRON_APP_IDENTIFIER: `com.juggleai.jugglework.${basename(root)}`,
    JUGGLEWORK_ELECTRON_USE_MOCK_KEYCHAIN: "1", JUGGLEWORK_ELECTRON_DISABLE_PROTOCOL_REGISTRATION: "1",
    JUGGLEWORK_DESKTOP_DISABLE_WORKSPACE_RECOVERY: "1", JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: "0",
    OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  };
  for (const [key, value] of Object.entries(paths)) env[key] = join(root, value);
  return env;
}

const directories = new Set([...native, ...Object.values(paths).map(value => value.split("/")[0])]);

export function prepareDevV2() {
  const temp = checkMode();
  const { bin } = verifyTools(temp);
  const root = mkdtempSync(join(temp, "jw-dev-v2-"));
  try {
    for (const name of directories) mkdirSync(join(root, name), { mode: 0o700 });
    const env = environment(root, bin);
    // The launcher itself must not keep using the shell's HOME or temp dir.
    process.chdir(root);
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, env);
    return { root, env };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export async function startDevV2() {
  const temp = checkMode(true);
  const root = process.cwd();
  if (active || dirname(root) !== temp || !/^jw-dev-v2-[a-zA-Z0-9]{6}$/.test(basename(root)) || realpathSync.native(root) !== root) {
    throw new Error("Missing private launcher root");
  }
  for (const name of ["", ...directories]) {
    const info = lstatSync(join(root, name));
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o700) throw new Error("Unsafe profile directory");
  }
  const { bun, bin } = verifyTools(temp);
  const env = environment(root, bin);
  const url = process.env.JUGGLEWORK_ELECTRON_START_URL;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(url) || new URL(url).origin !== url) throw new Error("Invalid Vite origin");
  env.JUGGLEWORK_ELECTRON_START_URL = url;
  for (const [key, value] of Object.entries(env)) if (process.env[key] !== value) throw new Error("Unexpected launcher environment");
  for (const key of Object.keys(process.env)) if (!Object.hasOwn(env, key)) delete process.env[key];
  const { app } = createRequire(import.meta.url)("electron");
  if (app.isPackaged || app.isReady() || !process.defaultApp || !process.connected ||
      app.commandLine.getSwitchValue("user-data-dir") !== env.JUGGLEWORK_ELECTRON_USERDATA ||
      !app.commandLine.hasSwitch("use-mock-keychain") || ["remote-debugging-port", "remote-debugging-pipe", "disk-cache-dir", "log-net-log"]
        .some(key => app.commandLine.hasSwitch(key))) throw new Error("Unexpected Electron launch");
  mkdirSync(join(root, "claimed"), { mode: 0o700 });
  for (const name of native) {
    const dir = join(root, name);
    if (name === "logs") app.setAppLogsPath(dir);
    else app.setPath(name, dir);
    if (app.getPath(name) !== dir) throw new Error("Failed to isolate Electron path");
  }
  app.setLoginItemSettings = () => {};
  const append = app.commandLine.appendSwitch.bind(app.commandLine);
  app.commandLine.appendSwitch = (name, ...args) => {
    if (name.startsWith("remote-debugging-")) throw new Error("CDP forbidden in v2 development");
    return append(name, ...args);
  };
  active = Object.freeze({ bun, bin, root, stateRoot: join(userInfo().homedir, ".jugglework-dev-v2") });
  await import("./main-legacy.mjs");
}
