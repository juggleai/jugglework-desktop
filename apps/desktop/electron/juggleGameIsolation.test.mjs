import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// A game page is untrusted code someone else wrote. These assertions pin the
// contract between that page and the app: it runs in a sandbox with no bridge,
// no network, no navigation and no way to ask the host for a capability. The
// real renderer run is covered by the installer checklist; this catches a
// regression in the policy the moment it is edited.
const source = readFileSync(new URL("./juggleGameRuntime.mjs", import.meta.url), "utf8");

const block = (marker, length = 700) => {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, "expected to find " + marker);
  return source.slice(at, at + length);
};

test("the preview and the playtest runner are sandboxes with no bridge", () => {
  for (const marker of ["new WebContentsView({", "const runner = new BrowserWindow({"]) {
    const preferences = block(marker);
    assert.match(preferences, /sandbox: true/);
    assert.match(preferences, /nodeIntegration: false/);
    assert.match(preferences, /contextIsolation: true/);
    assert.match(preferences, /webviewTag: false/);
    assert.match(preferences, /devTools: false/);
    assert.doesNotMatch(preferences, /preload:/, "a preload would be a bridge to the host");
  }
});

test("the game's session cannot ask for permissions, downloads or the network", () => {
  const session = block('session.fromPartition("jugglegame-" + ctx.lease', 1200);
  assert.match(session, /setPermissionRequestHandler\(\(_wc, _permission, reply\) => reply\(false\)\)/);
  assert.match(session, /setPermissionCheckHandler\(\(\) => false\)/);
  assert.match(session, /will-download", event => event\.preventDefault\(\)/);
  // Only same-origin GETs: no POST, no fetch to a third party.
  assert.match(session, /details\.method !== "GET" \|\| new URL\(details\.url\)\.origin !== ctx\.origin/);
  assert.match(session, /if \(req\.method !== "GET" \|\| url\.origin !== ctx\.origin\) return new Response\(null, \{ status: 404 \}\)/);
});

test("the workshop's own harness paths cannot be shadowed by a project file", () => {
  const handler = block('isolated.protocol.handle("https"', 1600);
  const harness = handler.indexOf("/__jugglegame/simulate.html");
  const projectFile = handler.indexOf("ctx.files.get(url.pathname)");
  assert.ok(harness > 0 && projectFile > harness, "reserved paths are answered before the project's files");
  assert.match(handler, /X-Content-Type-Options": "nosniff"/);
});

test("the content policy allows no connection, no frame and no form", () => {
  const policy = source.match(/const contentPolicy = "([^"]+)"/)?.[1] ?? "";
  for (const rule of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'", "worker-src 'none'", "frame-ancestors 'none'"]) {
    assert.ok(policy.includes(rule), "policy must keep " + rule);
  }
});

test("a page cannot open a window or navigate away from its origin", () => {
  for (const marker of ["view.webContents.setWindowOpenHandler", "contents.setWindowOpenHandler"]) {
    assert.match(block(marker, 120), /action: "deny"/);
  }
  assert.match(source, /view\.webContents\.on\("will-navigate", e => e\.preventDefault\(\)\)/);
  assert.match(source, /view\.webContents\.on\("will-frame-navigate", e => e\.preventDefault\(\)\)/);
  assert.match(source, /contents\.on\("will-navigate", event => event\.preventDefault\(\)\)/);
  assert.match(source, /contents\.on\("will-frame-navigate", event => event\.preventDefault\(\)\)/);
  // WebRTC must not be able to reach a local address from inside the game.
  assert.equal(source.match(/setWebRTCIPHandlingPolicy\("disable_non_proxied_udp"\)/g)?.length, 2);
});

test("an agent cannot name where an export lands, and cannot invent an action", () => {
  const act = block("async function act(lease, input)", source.length);
  const start = act.indexOf('if (input.kind === "export") {');
  const end = act.indexOf("const result = await request(ctx, { ...input, revision, artifact, format });", start);
  assert.ok(start >= 0 && end > start, "expected the export destination selection before the service request");
  const destination = act.slice(start, end);
  assert.match(destination, /const automatic = input\.save === "workspace"/);
  assert.match(destination, /path\.join\(ctx\.root, "JuggleGame", "exports", input\.id\)/);
  // The save dialog is the only other path, and the person at the machine answers it.
  assert.match(destination, /dialog\.showSaveDialog/);
  assert.match(source, /const run = actions\[observationAction\(action\)\]/);
});
