import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { withJuggleDesign } from "./juggleDesignPlugin.mjs";

test("JuggleDesign is local, opt-in, persistent and reauthorizes before committing", async t => {
  const root = await mkdtemp(join(tmpdir(), "design-plugin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = { list: async () => { throw Error("offline"); } };
  const dev = { root, isDevMode: true, isPackaged: false };
  for (const mode of [{ isPackaged: true }, { isDevMode: false }]) {
    assert.equal(withJuggleDesign(remote, { ...dev, ...mode }), remote);
  }
  const plugin = withJuggleDesign(remote, dev);
  const read = async () => (await withJuggleDesign(remote, dev).list()).entries[0];
  const allow = async () => {};
  const deny = async () => { throw Error("denied"); };
  const { id, version, installedVersion } = await read();
  assert.equal(id, "juggledesign");
  assert.equal(installedVersion, null);
  await assert.rejects(plugin.setEnabled(id, true, allow), /NOT_INSTALLED/);
  await assert.rejects(plugin.install(id, version, deny), /denied/);
  assert.equal((await read()).enabled, false);
  await plugin.install(id, version, allow);
  assert.equal((await read()).enabled, true);
  await plugin.setEnabled(id, false, allow);
  await assert.rejects(plugin.setEnabled(id, true, deny), /denied/);
  assert.equal((await read()).enabled, false);
  assert.equal((await read()).installedVersion, version);
  await plugin.setEnabled(id, true, allow);
  await assert.rejects(plugin.uninstall(id, deny), /denied/);
  assert.equal((await read()).enabled, true);
  await plugin.uninstall(id, allow);
  assert.equal((await read()).verifiedInstalled, false);
  await writeFile(join(root, `${id}.state`), "unknown:enabled");
  assert.equal((await read()).enabled, false);
});
