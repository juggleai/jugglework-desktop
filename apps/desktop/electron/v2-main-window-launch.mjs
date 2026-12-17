import { execFileSync } from "node:child_process";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const profileKey = "JUGGLEWORK_V2_MAIN_WINDOW_PROFILE";
const nativePaths = ["home", "appData", "userData", "sessionData", "downloads", "desktop", "documents", "logs", "crashDumps"];
const privateEnvironmentPaths = {
  HOME: "home", CFFIXED_USER_HOME: "home", USERPROFILE: "home", APPDATA: "appData", LOCALAPPDATA: "data",
  XDG_CONFIG_HOME: "config", XDG_DATA_HOME: "data", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state",
  TMPDIR: "tmp", TMP: "tmp", TEMP: "tmp", MAC_CHROMIUM_TMPDIR: "tmp",
  JUGGLEWORK_ELECTRON_USERDATA: "userData", JUGGLEWORK_SERVER_CONFIG: "config/server.json",
  JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH: "config/desktop-bootstrap.json", JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR: "bundle",
  JUGGLEWORK_ENV_STORE: "config/env.json", JUGGLEWORK_RUNTIME_DB: "data/runtime.sqlite", JUGGLEWORK_DATA_DIR: "data",
  OPENCODE_TEST_HOME: "home", OPENCODE_CONFIG: "opencode/opencode.json", OPENCODE_CONFIG_DIR: "opencode",
  NODE_EXTRA_CA_CERTS: "empty-ca.pem", SSL_CERT_FILE: "empty-ca.pem", SSL_CERT_DIR: "empty-ca",
};
const fixedEnvironment = {
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8",
  JUGGLEWORK_ELECTRON_USE_MOCK_KEYCHAIN: "1", JUGGLEWORK_ELECTRON_DISABLE_PROTOCOL_REGISTRATION: "1",
  JUGGLEWORK_DESKTOP_DISABLE_WORKSPACE_RECOVERY: "1", JUGGLEWORK_DEV_MODE: "0",
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
};
const denied = () => new Error("Untrusted v2 main-window launch");
let staged;
let consumed = false;

/** Private one-shot main-process handoff. A trusted pre-ready launcher uses
 * prepareV2MainWindowIsolation, starts with its cwd/env under the production
 * acceptance Seatbelt policy (including effective v1 path denials), and seeds
 * only the synthetic read canary. The fixed root-relative native directories
 * can be absent or pre-created empty. No renderer, argv, env value or file can
 * select executable code, a runtime URL or renderer URL. The caller's factory
 * supplies the verified lease (or an in-process synthetic equivalent).
 */
export function stageV2MainWindowLaunch({ profileRoot, acquireRuntime }) {
  if (staged || consumed || profileRoot !== process.env[profileKey] || !profileRoot || typeof acquireRuntime !== "function") throw denied();
  staged = Object.freeze({ profileRoot, acquireRuntime });
}

export function takeV2MainWindowLaunch() {
  const launch = staged;
  staged = undefined;
  consumed = true;
  if (!launch) throw denied();
  return launch;
}

function verifyPrivatePaths(root) {
  const uid = process.getuid?.();
  if (process.platform !== "darwin" || !uid || typeof root !== "string" ||
      !path.isAbsolute(root) || path.resolve(root) !== root || /[\x00-\x1f\x7f]/.test(root) ||
      process.cwd() !== root || realpathSync.native(root) !== root) throw denied();
  const names = [];
  for (let dir = root; ; dir = path.dirname(dir)) {
    const info = lstatSync(dir);
    const slot = names.length < 2;
    if (!info.isDirectory() || (slot ? info.uid !== uid || (info.mode & 0o7777) !== 0o700
      : (info.uid !== 0 && info.uid !== uid) || (info.mode & 0o022) !== 0)) throw denied();
    names.push(dir);
    if (dir === path.dirname(dir)) break;
  }
  return names;
}

function verifyEnvironment(root, env) {
  const allowed = { ...fixedEnvironment, [profileKey]: root };
  for (const [name, value] of Object.entries(privateEnvironmentPaths)) allowed[name] = path.join(root, value);
  // macOS may inject a launch-mode variable. Nothing application-, Node- or
  // Chromium-configurable may be inherited from the user's environment.
  for (const key of Object.keys(env)) {
    if (key === "__CF_USER_TEXT_ENCODING") continue;
    if (!Object.hasOwn(allowed, key) || allowed[key] !== env[key]) throw denied();
  }
  for (const [key, value] of Object.entries(allowed)) if (env[key] !== value) throw denied();
  if (os.homedir() !== path.join(root, "home") || os.tmpdir() !== path.join(root, "tmp")) throw denied();
}

function expectSandboxDenial(operation) {
  try { operation(); }
  catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES") return;
    throw denied();
  }
  throw denied();
}

export function configureV2MainWindowProfile(app, root) {
  if (app.isReady()) throw denied();
  for (const flag of ["remote-debugging-port", "remote-debugging-pipe", "user-data-dir", "disk-cache-dir", "log-net-log", "no-sandbox"]) {
    if (app.commandLine.hasSwitch(flag)) throw denied();
  }
  const ancestry = verifyPrivatePaths(root);
  verifyEnvironment(root, process.env);
  const readCanary = path.join(root, "denied-read");
  const writeCanary = path.join(root, "denied-write");
  const canaryInfo = lstatSync(readCanary);
  if (!canaryInfo.isFile() || canaryInfo.nlink !== 1 || canaryInfo.uid !== process.getuid()) throw denied();
  // Sanity-check the inherited OS policy; the trusted launcher owns the full
  // canary/legacy exclusion policy. POSIX permissions alone are not accepted.
  expectSandboxDenial(() => {
    const fd = openSync(readCanary, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { readFileSync(fd); } finally { closeSync(fd); }
  });
  expectSandboxDenial(() => {
    writeFileSync(writeCanary, "", { flag: "wx", mode: 0o600 });
    unlinkSync(writeCanary);
  });
  // No second process can reuse this native profile, even after a crash.
  writeFileSync(path.join(root, "v2-main-window.claim"), "", { flag: "wx", mode: 0o600 });
  const paths = Object.fromEntries([...nativePaths, "tmp"].map(name => [name, path.join(root, name)]));
  for (const dir of Object.values(paths)) {
    try { mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o022)) throw denied();
  }
  // POSIX bits alone cannot exclude macOS extended ACLs. Do not follow links.
  const entries = [...ancestry, ...Object.values(paths)];
  const listing = execFileSync("/bin/ls", ["-dle", ...entries], { encoding: "utf8", env: { LC_ALL: "C" }, timeout: 5000 });
  if (/^\s+\d+: /m.test(listing)) throw denied();
  for (const name of nativePaths) {
    if (name === "logs") app.setAppLogsPath(paths.logs);
    else app.setPath(name, paths[name]);
  }
  for (const name of nativePaths) if (app.getPath(name) !== paths[name]) throw denied();
  app.commandLine.appendSwitch("use-mock-keychain");
  app.commandLine.appendSwitch("disable-background-networking");
  app.setLoginItemSettings = () => {};
}
