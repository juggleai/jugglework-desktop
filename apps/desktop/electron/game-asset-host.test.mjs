import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createGameAssetHost } from "./game-asset-host.mjs";

const url = "http://127.0.0.1:5173/";
const event = { senderFrame: { url } };
const item = { id: "ws_test", name: "星空", workspaceType: "local", projectType: "game",
  path: "not exposed", gameProjectId: randomUUID() };
const list = { kind: "targets" };
const id = "workshop-art", version = "2.3.1";
const inspect = { kind: "inspect", workspaceId: item.id, projectId: item.gameProjectId };
const targets = [{ name: item.name, workspaceId: item.id, projectId: item.gameProjectId }];
const runtimeManager = { gameWorkspace: () => item, localGameTarget: () => item };
function host(overrides = {}) {
  const { handle } = createGameAssetHost({
    assertHost: e => assert.equal(e, event), trusted: value => value === url,
    blocked: () => false, requireGame: async () => {}, workshopAllowed: async () => true,
    readWorkspaces: async () => [item], runtimeManager,
    resolveInstalledService: () => ({ servicePath: process.execPath }), ...overrides,
  });
  return (sender, input, plugin = id, release = version) => handle(sender, plugin, release, input);
}

test("only the trusted main frame sees game IDs and names, never paths", async () => {
  assert.deepEqual(await host()(event, list), { ok: true, targets });
  assert.equal((await host()({ ...event }, list)).ok, false);
  for (const opts of [{ trusted: () => false }, { blocked: () => true }, { resolveInstalledService: () => null },
    { requireGame: () => { throw Error("DESKTOP_PLUGIN_POLICY_DENIED"); } }]) {
    assert.equal((await host({ ...opts, development: true })(event, list)).ok, false);
  }
  assert.equal((await host()(event, { ...list, root: "untrusted" })).ok, false);
});

test("only explicit true grants the exact workshop version and capability, including after listing", async () => {
  const denied = { ok: false, code: "DESKTOP_PLUGIN_NOT_INSTALLED" };
  for (const value of [false, null, undefined, 1, "true", {}]) {
    const handle = host({ workshopAllowed: async () => value });
    for (const input of [list, inspect]) assert.deepEqual(await handle(event, input), denied);
  }
  const calls = [];
  const handle = host({ workshopAllowed: (...args) => calls.push(args) === 1 });
  for (const [plugin, release] of [["../x", version], [id, "2.0"], [id, "1.0.0"], [null, null]]) {
    assert.deepEqual(await handle(event, list, plugin, release), { ok: false, code: "GAME_INPUT_INVALID" });
  }
  for (const patch of [{ sample: true }, { sample: false }, { id }, { version }]) {
    for (const input of [list, inspect]) {
      assert.deepEqual(await handle(event, { ...input, ...patch }), { ok: false, code: "GAME_INPUT_INVALID" });
    }
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await handle(event, list), denied);
  assert.deepEqual(calls, Array(2).fill([id, version, "game:assets"]));
});

test("list and direct inspect both reject hidden, managed, remote, missing and ambiguous bindings", async () => {
  const invalid = [{ hidden: true }, { fileAssistantManaged: true }, { workspaceType: "remote" },
    { gameProjectId: randomUUID() }, { path: "moved" }, { projectType: undefined }];
  for (const options of [...invalid.map(patch => ({ readWorkspaces: () => [{ ...item, ...patch }] })),
    { runtimeManager: { ...runtimeManager, gameWorkspace: () => null } },
    { runtimeManager: { ...runtimeManager, localGameTarget: () => null } }]) {
    const handle = host(options);
    assert.deepEqual(await handle(event, list), { ok: true, targets: [] });
    assert.deepEqual(await handle(event, inspect), { ok: false, code: "GAME_PROJECT_MISMATCH" });
  }
});
