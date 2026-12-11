import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { nativePaths } from "./production-main-acceptance.mjs";
import { prepareV2MainWindowIsolation as prepare } from "./v2-main-window-isolation.mjs";

const unavailable = process.platform !== "darwin" || !process.getuid?.();
const untrusted = /Untrusted or non-private/;
const overlap = /overlaps v1 state/;

function fixture(t) {
  const root = mkdtempSync(path.join(realpathSync.native(tmpdir()), "v2-main-window-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trustedParent = path.join(root, "slots");
  const profileRoot = path.join(trustedParent, "profile");
  const legacyHome = path.join(root, "legacy-home");
  for (const dir of [trustedParent, profileRoot, legacyHome]) mkdirSync(dir, { mode: 0o700 });
  return { profileRoot, trustedParent, legacyHome, legacyPaths: [path.join(profileRoot + "-v1", "runtime.sqlite")] };
}

test("a private empty slot yields a pre-import plan without writing files or inheriting host state", { skip: unavailable }, (t) => {
  const options = fixture(t);
  const { profileRoot } = options;
  const cwd = process.cwd();
  const oldHook = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--conditions=synthetic-host-state";
  t.after(() => {
    if (oldHook === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = oldHook;
  });
  const plan = prepare(options);
  assert.equal(plan.cwd, profileRoot);
  assert.equal(process.cwd(), cwd);
  assert.equal(process.env.NODE_OPTIONS, "--conditions=synthetic-host-state");
  assert.deepEqual(readdirSync(profileRoot), []);
  assert.deepEqual(Object.keys(plan.nativePaths).sort(), [...nativePaths].sort());
  for (const [name, value] of Object.entries(plan.nativePaths)) assert.equal(value, path.join(profileRoot, name));
  for (const key of ["HOME", "CFFIXED_USER_HOME", "TMPDIR", "MAC_CHROMIUM_TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
    "XDG_CACHE_HOME", "XDG_STATE_HOME", "JUGGLEWORK_ELECTRON_USERDATA", "JUGGLEWORK_SERVER_CONFIG",
    "JUGGLEWORK_ENV_STORE", "JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH", "JUGGLEWORK_RUNTIME_DB", "OPENCODE_CONFIG_DIR"]) {
    assert.ok(plan.env[key].startsWith(profileRoot + path.sep), key);
  }
  assert.equal(plan.env.JUGGLEWORK_V2_MAIN_WINDOW_PROFILE, profileRoot);
  assert.equal(plan.env.JUGGLEWORK_ELECTRON_USE_MOCK_KEYCHAIN, "1");
  assert.equal(plan.env.JUGGLEWORK_ELECTRON_DISABLE_PROTOCOL_REGISTRATION, "1");
  assert.equal(plan.env.JUGGLEWORK_DESKTOP_DISABLE_WORKSPACE_RECOVERY, "1");
  for (const key of ["OPENCODE_DB", "JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT", "JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF",
    "JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF", "NODE_OPTIONS", "HTTP_PROXY", "OPENAI_API_KEY"]) assert.equal(plan.env[key], undefined, key);
});

test("rejects noncanonical, foreign, linked, populated or non-private slots and ancestors", { skip: unavailable }, (t) => {
  const options = fixture(t);
  const { profileRoot, trustedParent } = options;
  for (const candidate of ["", "relative", profileRoot + "/", trustedParent + "/../slots/profile", trustedParent, options.legacyHome]) {
    assert.throws(() => prepare({ ...options, profileRoot: candidate }), untrusted);
  }
  const link = path.join(trustedParent, "link");
  symlinkSync(profileRoot, link);
  assert.throws(() => prepare({ ...options, profileRoot: link }), untrusted);
  const parentLink = path.join(path.dirname(trustedParent), "parent-link");
  symlinkSync(trustedParent, parentLink);
  assert.throws(() => prepare({ ...options, trustedParent: parentLink, profileRoot: path.join(parentLink, "profile") }), untrusted);
  const file = path.join(trustedParent, "file");
  writeFileSync(file, "", { mode: 0o600 });
  assert.throws(() => prepare({ ...options, profileRoot: file }), untrusted);

  for (const [dir, mode] of [[profileRoot, 0o750], [trustedParent, 0o755], [path.dirname(trustedParent), 0o770]]) {
    chmodSync(dir, mode);
    assert.throws(() => prepare(options), untrusted);
    chmodSync(dir, 0o700);
  }
  writeFileSync(path.join(profileRoot, ".preexisting"), "");
  assert.throws(() => prepare(options), untrusted);
});

test("rejects a Darwin extended ACL even with private POSIX mode", { skip: unavailable }, (t) => {
  const options = fixture(t);
  execFileSync("/bin/chmod", ["+a", "everyone allow list,search", options.trustedParent]);
  assert.throws(() => prepare(options), untrusted);
});

test("rejects v1 equality, containment in either direction, aliases and unresolved exclusions", { skip: unavailable }, (t) => {
  const options = fixture(t);
  const { profileRoot, trustedParent, legacyHome } = options;
  const alias = path.join(legacyHome, "external-alias");
  symlinkSync(profileRoot, alias);
  for (const name of [profileRoot, trustedParent, path.join(profileRoot, "not-created", "v1.sqlite"), alias, path.join(alias, "v1.sqlite")]) {
    assert.throws(() => prepare({ ...options, legacyPaths: [name] }), overlap);
  }
  assert.throws(() => prepare({ ...options, legacyHome: trustedParent }), overlap);
  assert.throws(() => prepare({ ...options, legacyPaths: [] }), /Cannot establish v1 path exclusions/);
  const dangling = path.join(legacyHome, "dangling");
  symlinkSync(path.join(legacyHome, "missing"), dangling);
  for (const name of ["relative", dangling, path.join(dangling, "v1.sqlite")]) {
    assert.throws(() => prepare({ ...options, legacyPaths: [name] }), /Cannot establish v1 path exclusions/);
  }
});

test("entry rejects every full-window v2 request before importing either host", (t) => {
  const entry = new URL("../electron/main.mjs", import.meta.url).href;
  const run = (env) => spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, next) {
      if (context.parentURL === ${JSON.stringify(entry)}) {
        console.log(specifier);
        return { url: "data:text/javascript,export const startIsolatedSessionRead=async()=>{};export const startIsolatedSessionInput=async()=>{}", shortCircuit: true };
      }
      return next(specifier, context);
    } });
    await import(${JSON.stringify(entry)});
  `], { env, encoding: "utf8", timeout: 5000 });

  const v2Requests = [[{ JUGGLEWORK_V2_MAIN_WINDOW_PROFILE: "" }, "./v2-main-window-launch.mjs"],
    [{ JUGGLEWORK_V2_MAIN_WINDOW_PROFILE: "synthetic-secret", JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF: "fixture",
      JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF: "fixture" }, ""]];
  if (!unavailable) v2Requests.push([prepare(fixture(t)).env, "./v2-main-window-launch.mjs"]);
  for (const [env, imports] of v2Requests) {
    const result = run(env);
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout.trim(), imports);
    assert.equal(result.stderr.trim(), "[v2-main-window] Host runtime binding unavailable");
  }
  for (const [env, expected] of [[{}, "./main-legacy.mjs"],
    [{ JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF: "fixture" }, "./isolated-session-read.mjs"],
    [{ JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF: "fixture" }, "./isolated-session-read.mjs"]]) {
    const result = run(env);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
});
