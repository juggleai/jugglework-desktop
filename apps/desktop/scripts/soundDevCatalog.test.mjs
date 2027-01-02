import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { useSoundDevCatalog } from "../electron/desktopPluginDevCatalog.mjs";
import { createWorkshopSetEnabledHandler, readWorkshopModule, readWorkshopVerifiedState } from "../electron/juggle3DPlugin.mjs";
import { createSoundDevCatalog } from "./soundDevCatalog.mjs";

const launch = { isDevMode: true, isPackaged: false, argv: ["--sound-dev-catalog"], startUrl: "http://localhost:5173" };
test("Sound preview requires an explicit unpackaged loopback dev launch", () => {
  assert.equal(useSoundDevCatalog(launch), true);
  for (const override of [{ isPackaged: true }, { isDevMode: false }, { argv: [] }, { startUrl: undefined },
    { startUrl: "https://example.org" }, { startUrl: "http://localhost.example.org" }]) {
    assert.equal(useSoundDevCatalog({ ...launch, ...override }), false);
  }
});

test("local Sound remains installable offline with separate proof, preferences and catalog routing", async t => {
  const root = await mkdtemp(join(tmpdir(), "sound-dev-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const secrets = new Map();
  const storage = { isEncryptionAvailable: () => true,
    encryptString(value) { const ref = randomUUID(); secrets.set(ref, value); return Buffer.from(ref); },
    decryptString: ref => secrets.get(ref.toString()) };
  const start = () => createSoundDevCatalog(root, "win32-x64", storage);
  const id = "workshop-sound", version = "2.0.0", allow = async () => true;
  const offline = { list: async () => { throw Error("offline"); } };
  let dev = await start();
  const routed = dev.overlay({ list: async () => ({ entries: [{ id }, { id: "juggle3d" }] }),
    install: async plugin => plugin, uninstall: async plugin => plugin });
  assert.deepEqual((await routed.list()).entries.map(item => item.id), [id, "juggle3d"]);
  assert.equal(await routed.install("juggle3d", version, allow), "juggle3d");
  assert.equal(await routed.uninstall("juggle3d", allow), "juggle3d");
  const catalog = dev.overlay(offline);
  const initial = await catalog.list();
  assert.equal(initial.configured, true);
  assert.equal(initial.entries[0].installedVersion, null);
  assert.match(initial.entries[0].name, /声音工作台/);
  await assert.rejects(catalog.install(id, "2.1.0", allow), /changed/);
  await assert.rejects(catalog.install(id, version, () => false), /DENIED/);
  assert.deepEqual(await dev.options.registry.list(), []);
  await catalog.install(id, version, allow);
  assert.deepEqual((await catalog.list()).entries[0].capabilities, ["media:audio", "voice:enroll"]);
  const otherKey = generateKeyPairSync("ed25519").publicKey;
  assert.equal((await readWorkshopVerifiedState({ ...dev.options, trustedPublicKey: otherKey }, id)).verifiedInstalled, false);
  const toggle = createWorkshopSetEnabledHandler({ authorize: allow, getOptions: plugin => {
    assert.equal(plugin, id); return dev.options;
  } });
  await toggle({}, id, false);
  dev = await start();
  assert.equal(secrets.size, 1);
  const reopened = dev.overlay(offline);
  assert.equal((await reopened.list()).entries[0].enabled, false);
  await assert.rejects(readWorkshopModule(dev.options, id, version, "studio.mjs"), /NOT_INSTALLED/);
  await toggle({}, id, true);
  assert.match((await readWorkshopModule(dev.options, id, version, "studio.mjs")).toString(), /export const abi=1/);
  const installed = await dev.options.registry.resolve("jugglework", id);
  await writeFile(join(installed.directory, "parser.mjs"), "// changed");
  assert.equal((await reopened.list()).entries[0].verifiedInstalled, false);
  await assert.rejects(readWorkshopModule(dev.options, id, version, "studio.mjs"), /NOT_INSTALLED/);
  await reopened.uninstall(id, allow);
  assert.deepEqual(await reopened.list(), initial);
});
