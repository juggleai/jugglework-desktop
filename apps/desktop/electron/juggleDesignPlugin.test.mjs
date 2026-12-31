import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateKeyPairSync } from "node:crypto";
import { zipSync } from "fflate";
import { createSignedDesktopPluginRelease } from "../scripts/signDesktopPlugin.mjs";
import { createDesktopPluginCatalog } from "./desktopPluginCatalog.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { juggleDesignDeclaration, prepareJuggleDesignInstallation } from "./juggleDesignPlugin.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const identity = { publisher: "jugglework", id: "juggledesign", version: "1.0.0", target: "universal" };
const files = { "design.json": juggleDesignDeclaration() };
/** @param {import('fflate').Zippable} [contents] */
const release = (contents = files, expected = identity) => createSignedDesktopPluginRelease({
  archive: Buffer.from(zipSync(contents)), expected, key: privateKey, trustedPublicKey: publicKey,
});

test("signed design packages are pinned to a single data file and release identity", () => {
  assert.equal(files["design.json"].toString(), '{"id":"juggledesign","version":"1.0.0","schemaVersion":1,"capabilities":["poster","batch"]}');
  for (const invalid of [{ ...files, "main.js": Buffer.from("run()") }, { "design.json": Buffer.from("{}") },
    { "capability.json": juggleDesignDeclaration() }]) {
    assert.throws(() => release(invalid), /INVALID_DECLARATION/);
  }
  for (const override of [{ publisher: "other" }, { target: "darwin-arm64" }, { version: "1.0.1" }]) {
    assert.throws(() => release(files, { ...identity, ...override }), /INVALID_DECLARATION/);
  }
});

test("official design catalog verifies on demand, rechecks after restart and uninstalls offline", async t => {
  const root = await mkdtemp(join(tmpdir(), "signed-design-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { id, version, target } = identity;
  const base = "https://plugins.example.test";
  const prefix = `${base}/desktop-plugins/v1/jugglework/${id}/${version}/${target}`;
  const entry = { id, version, target, name: "Remote", verifiedInstalled: true, enabled: true,
    archive: `${prefix}/package.zip`, manifest: `${prefix}/release.json`, signature: `${prefix}/release.sig` };
  const input = release();
  const assets = new Map([[entry.archive, input.archive], [entry.manifest, input.manifestBytes], [entry.signature, Buffer.alloc(64)]]);
  let entries = [{ ...entry, target: "darwin-arm64" }, { ...entry, version: "2.0.0" }];
  let online = true;
  let downloads = 0;
  const registry = () => createDesktopPluginRegistry(root, { prepareInstallation: prepareJuggleDesignInstallation });
  const catalog = () => createDesktopPluginCatalog({ registry: registry(), trustedPublicKey: publicKey,
    target: "darwin-arm64", catalogUrl: `${base}/catalog`, downloadOrigin: base,
    fetcher: async url => {
      if (!online) throw Error("offline");
      if (url.pathname === "/catalog") return Response.json({ schemaVersion: 1, entries });
      downloads++;
      return new Response(assets.get(url.href));
    },
  });
  const allow = async () => {};
  const plugin = catalog();
  assert.deepEqual((await plugin.list()).entries, []);
  entries.push(entry);
  assert.equal((await plugin.list()).entries[0].enabled, false);
  assert.equal(downloads, 0);
  await assert.rejects(plugin.install(id, version, allow), /signature/);
  assert.equal(downloads, 2);
  assets.set(entry.signature, input.signature);
  let checks = 0;
  await assert.rejects(plugin.install(id, version, async () => { if (++checks === 2) throw Error("denied"); }), /denied/);
  assert.deepEqual(await registry().list(), []);
  await plugin.install(id, version, allow);
  const installed = await registry().resolve(identity.publisher, id);
  const file = join(installed.directory, "design.json");
  await writeFile(file, Buffer.alloc(juggleDesignDeclaration().length));
  assert.equal((await plugin.list()).entries[0].verifiedInstalled, false);
  await writeFile(file, juggleDesignDeclaration());
  entries = [];
  assert.equal((await plugin.list()).entries[0].installedVersion, version);
  online = false;
  const restarted = catalog();
  assert.deepEqual(await restarted.list(), { configured: false, entries: [
    { id, name: "JuggleDesign", version, installedVersion: version, verifiedInstalled: true, enabled: true },
  ] });
  await restarted.uninstall(id, allow);
  assert.equal(await registry().resolve(identity.publisher, id), null);
});

test("development ignores legacy activation records and cannot install offline", async t => {
  const root = await mkdtemp(join(tmpdir(), "design-plugin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "juggledesign.state"), "1.0.0:enabled");
  const registry = createDesktopPluginRegistry(root, { prepareInstallation: prepareJuggleDesignInstallation });
  const plugin = createDesktopPluginCatalog({ registry, trustedPublicKey: publicKey, target: "darwin-arm64",
    catalogUrl: "https://plugins.example.test/catalog", downloadOrigin: "https://plugins.example.test",
    fetcher: async () => { throw Error("offline"); } });
  await assert.rejects(plugin.install(identity.id, identity.version, async () => {}));
  assert.deepEqual(await registry.list(), []);
});
