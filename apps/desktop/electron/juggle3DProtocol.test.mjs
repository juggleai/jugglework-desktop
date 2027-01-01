import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import test from "node:test";
import { registerWorkshopScheme, serveWorkshopModules } from "./juggle3DProtocol.mjs";

test("one pre-ready registration includes the actual browser preview, workshop and optional canary", () => {
  const calls = [];
  const register = entries => calls.push(entries);
  const protocol = { registerSchemesAsPrivileged: register };
  const require = createRequire(import.meta.url);
  // Exercise the synchronous module side effect without importing Electron itself.
  const stub = `export const app = {}, WebContentsView = class {}, clipboard = {}, session = {}, shell = {},
    protocol = globalThis.mockWorkshopProtocol;`;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== "electron") return next(specifier, context);
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(stub)}` };
    },
  });
  globalThis.mockWorkshopProtocol = protocol;
  try {
    const panel = require("./browser-panel.mjs");
    registerWorkshopScheme(protocol, { browserPreviewScheme: panel.browserPreviewScheme, canaryScheme: "test-canary" });
    assert.equal(typeof panel.createBrowserPanel, "function");
    registerWorkshopScheme(protocol);
    assert.equal(protocol.registerSchemesAsPrivileged, register);
    const privileges = { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true };
    assert.deepEqual(calls, [[
      { scheme: "jw-workshop", privileges },
      { scheme: "test-canary", privileges: { standard: true, stream: true } },
      { scheme: "jugglework-preview", privileges },
    ]]);
  } finally {
    hook.deregister();
    delete globalThis.mockWorkshopProtocol;
  }
});

test("standalone fixtures register only the workshop once", () => {
  const calls = [];
  const register = entries => calls.push(entries);
  const protocol = { registerSchemesAsPrivileged: register };
  registerWorkshopScheme(protocol);
  registerWorkshopScheme(protocol);
  assert.deepEqual(calls.map(entries => entries.map(item => item.scheme)), [["jw-workshop"]]);
});

const app = "http://127.0.0.1:5173/";
const version = "2.0.0";
function fixture(t, url = app, useVerifier = false) {
  const frame = { url, origin: new URL(url).origin, isDestroyed: () => false };
  const sender = { mainFrame: frame, isDestroyed: () => false };
  const event = { sender, senderFrame: frame };
  const f = {
    frame, event, owner: { webContents: sender, isDestroyed: () => false },
    entry: { publisher: "jugglework", id: "juggle3d", target: "universal", version, runtimeReady: true, enabled: true, directory: "install-1", sha256: "digest" },
    blocked: false, allowed: true, clock: 0, reads: [], checks: 0,
    async authorize() { return f.allowed; },
    async resolve() { return f.entry; },
    async read(name) { return Buffer.from(`// ${name}`); },
  };
  const options = { registry: { resolve: (publisher, id) => {
    assert.equal(publisher, "jugglework");
    assert.equal(id, "juggle3d");
    return f.resolve();
  } } };
  f.invalidate = serveWorkshopModules({
    ipcMain: { handle(channel, issue) {
      assert.equal(channel, "jugglework:desktop-plugin:workshop-module");
      f.issue = (name = "studio.mjs", v = version, id = "juggle3d") => issue(event, id, v, name);
    } },
    protocol: { handle(scheme, serve) {
      assert.equal(scheme, "jw-workshop");
      f.get = (ticket, init) => serve(new Request(ticket, init));
    } },
    now: () => f.clock, getOwner: () => f.owner, isBlocked: () => f.blocked,
    isTrustedAppUrl: value => value === url, options: () => options,
    authorize(e) { assert.equal(e, event); f.checks++; return f.authorize(); },
    readModule: useVerifier ? undefined : (installed, id, v, name) => {
      assert.equal(id, "juggle3d");
      assert.equal(installed, options);
      f.reads.push([v, name]);
      return f.read(name);
    },
  });
  t.after(() => f.invalidate());
  return f;
}

test("only a live, trusted main frame can request an enabled installed version", async t => {
  for (const change of [
    f => { f.owner = null; }, f => { f.owner.isDestroyed = () => true; },
    f => { f.owner.webContents = { ...f.event.sender }; }, f => { f.event.sender.isDestroyed = () => true; },
    f => { f.event.senderFrame = null; }, f => { f.event.senderFrame = { ...f.frame }; },
    f => { f.frame.detached = true; }, f => { f.frame.isDestroyed = () => true; },
    f => { f.frame.url = `${app}other`; }, f => { f.blocked = true; },
  ]) {
    const f = fixture(t);
    change(f);
    await assert.rejects(f.issue(), /POLICY_DENIED/);
    assert.equal(f.checks, 0);
  }
  const f = fixture(t);
  for (const id of ["code-review", "workshop-", "workshop-X", "workshop-a@juggle3d", ["workshop-notes"], null]) {
    await assert.rejects(f.issue("parser.mjs", version, id), /INVALID_ARGUMENT/);
  }
  for (const args of [["../studio.mjs"], ["parser.mjs?x"], ["studio.mjs", "3.0.0"], ["studio.mjs", 2]]) {
    await assert.rejects(f.issue(...args), /INVALID_ARGUMENT/);
  }
  assert.equal(f.checks, 0);
  f.allowed = false;
  await assert.rejects(f.issue(), /POLICY_DENIED/);
  f.allowed = true;
  for (const entry of [{ ...f.entry, enabled: false }, { ...f.entry, runtimeReady: false }, { ...f.entry, id: "workshop-notes" },
    { ...f.entry, publisher: "other" }, { ...f.entry, target: "win32-x64" },
    { ...f.entry, version: "2.0.1" }, null]) {
    f.entry = entry;
    await assert.rejects(f.issue(), /NOT_INSTALLED/);
  }
  assert.deepEqual(f.reads, []);
});

test("only an exact GET can claim a ticket; concurrent or later replays cannot read twice", async t => {
  const f = fixture(t);
  const url = await f.issue("parser.mjs");
  assert.match(url, /^jw-workshop:\/\/juggle3d\/[a-f0-9-]{36}\/parser\.mjs$/);
  for (const other of [url + "?x", url.replace("parser", "studio"), url.replace("juggle3d", "other")]) {
    assert.equal((await f.get(other)).status, 404);
  }
  for (const method of ["HEAD", "POST"]) assert.equal((await f.get(url, { method })).status, 404);
  assert.equal(f.checks, 1);
  const first = f.get(url, { headers: { Origin: f.frame.origin } });
  assert.equal((await f.get(url)).status, 404);
  const response = await first;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), f.frame.origin);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-type"), /^text\/javascript/);
  assert.equal(await response.text(), "// parser.mjs");
  assert.equal((await f.get(url)).status, 404);
  assert.deepEqual(f.reads, [[version, "parser.mjs"]]);
  assert.equal(f.checks, 3);
});

test("cross-origin requests are denied before reading; packaged file imports support local origins", async t => {
  const f = fixture(t);
  for (const Origin of ["https://other.invalid", "null"]) {
    const url = await f.issue();
    assert.equal((await f.get(url, { headers: { Origin } })).status, 403);
    assert.equal((await f.get(url)).status, 404);
  }
  assert.deepEqual(f.reads, []);
  const local = fixture(t, "file:///app/index.html");
  for (const Origin of ["null", "file://"]) {
    const response = await local.get(await local.issue(), { headers: { Origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), Origin);
  }
});

test("policy changes and verification errors fail closed without exposing errors or reviving tickets", async t => {
  const f = fixture(t);
  const url = await f.issue();
  f.allowed = false;
  assert.equal((await f.get(url)).status, 403);
  assert.deepEqual(f.reads, []);
  f.allowed = true;
  assert.equal((await f.get(url)).status, 404);
  for (const read of [async () => { throw Error("private diagnostic"); }, async () => { f.allowed = false; return Buffer.from("old"); }]) {
    const ticket = await f.issue();
    f.read = read;
    const result = await f.get(ticket);
    assert.equal(result.status, 403);
    assert.equal(await result.text(), "");
    assert.equal((await f.get(ticket)).status, 404);
  }
});

test("registry failures are sanitized and an enabled entry alone cannot pass the real verifier", async t => {
  const f = fixture(t, app, true);
  const resolve = f.resolve;
  f.resolve = () => { throw Error("private registry path"); };
  await assert.rejects(f.issue(), { message: "DESKTOP_PLUGIN_NOT_INSTALLED" });
  f.resolve = resolve;
  // No trust material: verification must fail before any installation file is opened.
  const url = await f.issue();
  const response = await f.get(url);
  assert.equal(response.status, 403);
  assert.equal(await response.text(), "");
  assert.equal((await f.get(url)).status, 404);
});

test("invalidation covers pending tickets and every asynchronous issuance and redemption stage", async t => {
  for (const [stage, occurrence, issuing] of [["authorize", 1, true], ["resolve", 1, true],
    ["authorize", 1], ["read", 1], ["authorize", 2], ["resolve", 1]]) {
    const f = fixture(t);
    const pending = await f.issue();
    const url = issuing ? null : await f.issue();
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const original = f[stage];
    let calls = 0;
    f[stage] = async (...args) => {
      if (++calls === occurrence) { started.resolve(); await release.promise; }
      return original(...args);
    };
    const result = issuing ? f.issue() : f.get(url);
    await started.promise;
    f.blocked = true;
    f.invalidate();
    f.blocked = false; // same version enabled again before the old work completes
    release.resolve();
    if (issuing) await assert.rejects(result, /POLICY_DENIED/);
    else assert.equal((await result).status, 403);
    assert.equal((await f.get(pending)).status, 404);
    assert.equal((await f.get(await f.issue())).status, 200);
  }
});

test("a late disable, uninstall, upgrade or replacement cannot release previously read bytes", async t => {
  for (const change of [
    f => { f.entry.enabled = false; }, f => { f.entry = null; }, f => { f.entry.version = "2.1.0"; },
    f => { f.entry.directory = "install-2"; }, f => { f.entry.sha256 = "other"; },
    f => { f.event.senderFrame = f.event.sender.mainFrame = { ...f.frame }; },
    f => { f.frame.url = `${app}other`; }, f => { f.owner = null; }, f => { f.blocked = true; },
  ]) {
    const f = fixture(t);
    const url = await f.issue();
    f.authorize = async () => { if (f.checks === 3) change(f); return true; };
    const result = await f.get(url);
    assert.equal(result.status, 403);
    assert.equal(await result.text(), "");
    assert.deepEqual(f.reads, [[version, "studio.mjs"]]);
  }
});

test("limit is enforced across concurrent requests and pending tickets expire automatically", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const tickets = await Promise.all(Array.from({ length: 32 }, () => f.issue()));
  assert.equal(new Set(tickets).size, 32);
  await assert.rejects(f.issue(), /BUSY/);
  t.mock.timers.tick(15_000);
  assert.equal((await f.get(tickets[0])).status, 404);
  assert.equal((await f.get(await f.issue())).status, 200);
});

test("expiry is enforced even when the timer is delayed or a read is already running", async t => {
  const f = fixture(t);
  const url = await f.issue();
  f.clock += 15_000;
  assert.equal((await f.get(url)).status, 403);
  assert.deepEqual(f.reads, []);
  f.read = async () => { f.clock += 15_000; return Buffer.from("expired"); };
  assert.equal((await f.get(await f.issue())).status, 403);
});
