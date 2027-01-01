import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { zipSync } from "fflate";
import { createSignedDesktopPluginRelease } from "../scripts/signDesktopPlugin.mjs";
import { DOMESTIC_DESKTOP_PLUGIN_CATALOG } from "./codeReviewAcceptanceCatalog.mjs";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN } from "./desktopPluginCatalog.mjs";
import { devCatalogOptions, devReleaseEntry } from "./desktopPluginDevCatalog.mjs";
import { verifyDesktopPluginPackage } from "./desktopPluginPackage.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { juggle3DDeclaration, juggle3DMaxModule, juggle3DVersion } from "./juggle3DDeclaration.mjs";
import { createJuggle3DSetEnabledHandler, workshopCapabilityAllowed, readWorkshopVerifiedState, prepareJuggle3DInstallation,
  readJuggle3DModule, readJuggle3DVerifiedState } from "./juggle3DPlugin.mjs";
import { assertTerminalSender } from "./terminal-manager.mjs";

const expected = { publisher: "jugglework", id: "juggle3d", version: "2.0.0", target: "universal" };
const { publisher, id, version, target } = expected;
const { publicKey: trustedPublicKey, privateKey: key } = generateKeyPairSync("ed25519");
const allow = async () => {};
const contents = (v = version) => ({ "juggle3d.json": juggle3DDeclaration(v),
  "studio.mjs": Buffer.from(`export const studio = '${v}';`), "parser.mjs": Buffer.from(`export const parser = '${v}';`) });
const zip = files => Buffer.from(zipSync(files));
const archive = zip(contents());
const releaseFor = v => createSignedDesktopPluginRelease({ expected: { ...expected, version: v }, archive: zip(contents(v)), key, trustedPublicKey });
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
function resign(input, change) {
  const manifest = JSON.parse(input.manifestBytes.toString());
  change(manifest);
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  return { ...input, manifestBytes, signature: sign(null, manifestBytes, key) };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "juggle3d-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createDesktopPluginRegistry(root, { prepareInstallation: prepareJuggle3DInstallation });
  const options = { registry, trustedPublicKey, target: "win32-x64" };
  const current = () => registry.resolve(publisher, id);
  return { root, registry, options, current, load: (name = "studio.mjs", v = version) => readJuggle3DModule(options, v, name) };
}

test("3D signer pins the ABI, exact inventory, module limits, trust anchor and universal 2.x coordinates", () => {
  assert.equal(juggle3DVersion, version);
  assert.deepEqual(JSON.parse(juggle3DDeclaration().toString()), { id, version, schemaVersion: 2, abi: 1,
    modules: ["studio.mjs", "parser.mjs"], capabilities: ["text-to-3d", "image-to-3d"] });
  const files = contents();
  const abi = Buffer.from(juggle3DDeclaration().toString().replace('"abi":1', '"abi":2'));
  for (const invalid of [{ ...files, "run.js": Buffer.from("run()") }, { "juggle3d.json": juggle3DDeclaration() },
    { ...files, "juggle3d.json": abi }, { ...files, "parser.mjs": Buffer.alloc(0) }, { ...files, "studio.mjs": Buffer.of(255) },
    { ...files, "parser.mjs": Buffer.alloc(juggle3DMaxModule + 1, 32) }]) {
    assert.throws(() => createSignedDesktopPluginRelease({ expected, key, trustedPublicKey, archive: zip(invalid) }), /INVALID_|workshop ZIP/);
  }
  for (const change of [{ publisher: "other" }, { target: "win32-x64" }, { version: "1.0.0" }, { version: "2.1.0" },
    { version: "2.01.0" }, { version: "2.0.0-rc" }, { version: "3.0.0" }]) {
    assert.throws(() => createSignedDesktopPluginRelease({ expected: { ...expected, ...change }, key, trustedPublicKey, archive }), /INVALID_DECLARATION/);
  }
  assert.throws(() => createSignedDesktopPluginRelease({ expected, key, archive,
    trustedPublicKey: generateKeyPairSync("ed25519").publicKey }), /trusted release key/);
});

test("3D signer and installer reject ambiguous ZIP paths and links even with a trusted signature", () => {
  const valid = releaseFor(version);
  const start = valid.archive.readUInt32LE(valid.archive.length - 6);
  for (const change of [bytes => bytes.write("../", 30), bytes => bytes.writeUInt32LE(0xa1ff0000, start + 38),
    bytes => bytes.writeUInt32LE(0x400, start + 38), bytes => bytes.write("J", start + 46),
    bytes => bytes.writeUInt16LE(2, bytes.length - 12)]) {
    const archive = Buffer.from(valid.archive);
    change(archive);
    assert.throws(() => createSignedDesktopPluginRelease({ expected, key, archive, trustedPublicKey }), /workshop ZIP/);
    const input = resign({ ...valid, archive }, manifest => { manifest.sha256 = digest(archive); });
    assert.throws(() => verifyDesktopPluginPackage(input), /workshop ZIP/);
  }
});

test("3D catalog ignores remote activation flags and rejects bad signatures before ZIP download", async () => {
  const entry = devReleaseEntry(id, version, target);
  const entries = [{ ...entry, target: "win32-x64" }, { ...entry, version: "1.0.0" }, { ...entry, version: "3.0.0" },
    { ...entry, enabled: true, verifiedInstalled: true, installedVersion: version }];
  const downloads = [];
  const catalog = createDesktopPluginCatalog({ catalogUrl: DOMESTIC_DESKTOP_PLUGIN_CATALOG, target: "win32-x64",
    downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN, trustedPublicKey, registry: { list: async () => [], resolve: async () => null },
    fetcher: async url => {
      if (url.href === DOMESTIC_DESKTOP_PLUGIN_CATALOG) return Response.json({ schemaVersion: 1, entries });
      downloads.push(url.href);
      return new Response(url.href === entry.signature ? Buffer.alloc(64) : "{}");
    } });
  assert.deepEqual((await catalog.list()).entries, [{ id, version, name: "Juggle3D", workshop: true, enabled: false,
    installedVersion: null, verifiedInstalled: false }]);
  assert.deepEqual(downloads, [], "listing a release must not download or install it");
  await assert.rejects(catalog.install(id, version, async () => {}), /signature/);
  assert.deepEqual(downloads.sort(), [entry.manifest, entry.signature].sort());
});

test("3D rejects a signed incompatible inventory before requesting the ZIP", async t => {
  const { options } = await fixture(t);
  const entry = devReleaseEntry(id, version, target);
  const input = resign(releaseFor(version), manifest => { manifest.files[2].path = "other.mjs"; });
  const downloads = [];
  const catalog = createDesktopPluginCatalog({ ...options, catalogUrl: DOMESTIC_DESKTOP_PLUGIN_CATALOG,
    downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN, fetcher: async url => {
      if (url.href === DOMESTIC_DESKTOP_PLUGIN_CATALOG) return Response.json({ schemaVersion: 1, entries: [entry] });
      downloads.push(url.href);
      return new Response(url.href === entry.manifest ? input.manifestBytes : input.signature);
    } });
  await assert.rejects(catalog.install(id, version, allow), /INVALID_DECLARATION/);
  assert.deepEqual(downloads.sort(), [entry.manifest, entry.signature].sort());
  assert.deepEqual(await options.registry.list(), []);
});

test("3D workshop rechecks both policy and active version and fails closed", async () => {
  const valid = { id, installedVersion: version, enabled: true, verifiedInstalled: true, capabilities: ["media:model3d"] };
  let allowed = true;
  let status = valid;
  const check = () => workshopCapabilityAllowed(async () => ({ allowBuiltInExtensions: allowed }), async () => status, id, version, "media:model3d");
  assert.equal(await check(), true);
  allowed = false;
  assert.equal(await check(), false);
  allowed = true;
  status = { ...valid, installedVersion: "2.10.1" };
  assert.equal(await check(), false);
  for (const change of [{ enabled: false }, { verifiedInstalled: false }, { installedVersion: "1.0.0" }, { installedVersion: "3.0.0" }]) {
    status = { ...valid, ...change };
    assert.equal(await check(), false);
  }
  const unavailable = async () => { throw Error("unavailable"); };
  assert.equal(await workshopCapabilityAllowed(async () => null, async () => valid, id, version, "media:model3d"), false);
  assert.equal(await workshopCapabilityAllowed(unavailable, async () => valid, id, version, "media:model3d"), false);
  assert.equal(await workshopCapabilityAllowed(async () => ({}), unavailable, id, version, "media:model3d"), false);
});

test("3D preload exposes the two-argument toggle only in the main frame in both modes", async () => {
  const { outputFiles: [bundle] } = await build({ entryPoints: [fileURLToPath(new URL("./preload.mjs", import.meta.url))],
    bundle: true, format: "cjs", platform: "node", external: ["electron"], write: false });
  for (const argv of [[], ["--jugglework-desktop-plugin-development"]]) {
    for (const isMainFrame of [false, true]) {
      /** @type {any} */ let bridge;
      const calls = [];
      const ipcRenderer = { sendSync: () => null, on() {}, invoke: async (...args) => { calls.push(args); } };
      runInNewContext(bundle.text, { process: { platform: "linux", versions: {}, argv, isMainFrame },
        require(name) {
          if (name === "node:crypto") return { randomUUID };
          assert.equal(name, "electron");
          return { ipcRenderer, contextBridge: { exposeInMainWorld(_name, value) { bridge = value; } } };
        } });
      assert.equal(bridge.threeDModule, undefined);
      assert.equal(bridge.threeDGame, undefined);
      if (!isMainFrame) {
        assert.equal(bridge.workshopModule, undefined);
        assert.equal(bridge.desktopPluginSetEnabled, undefined);
        assert.equal(bridge.workshopGameAssets, undefined);
      }
      else {
        assert.equal(await bridge.desktopPluginSetEnabled(id, false), undefined);
        assert.deepEqual(calls, [["jugglework:desktop-plugin:set-enabled", id, false]]);
        await bridge.workshopGameAssets(id, version, { kind: "targets" });
        assert.deepEqual(calls[1], ["jugglework:workshop:game-assets", id, version, { kind: "targets" }]);
        await bridge.workshopModule("workshop-notes", version, "parser.mjs");
        assert.deepEqual(calls[2], ["jugglework:desktop-plugin:workshop-module", "workshop-notes", version, "parser.mjs"]);
      }
    }
  }
});

test("3D toggle rejects other windows, subframes, unrelated plugin IDs and non-boolean flags", async () => {
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {} } };
  const event = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame };
  const toggle = createJuggle3DSetEnabledHandler({ authorize: async e => assertTerminalSender(e, owner),
    getOptions: () => assert.fail("must reject before accessing the registry") });
  await assert.rejects(toggle({ ...event, sender: {} }, id, true), /UNTRUSTED/);
  await assert.rejects(toggle({ ...event, senderFrame: {} }, id, true), /UNTRUSTED/);
  await assert.rejects(toggle(event, "juggledesign", false), /INVALID_ARGUMENT/);
  for (const value of ["false", 0, null, undefined]) await assert.rejects(toggle(event, id, value), /INVALID_ARGUMENT/);
});

test("3D development install revalidates the local proof and supports offline removal", async t => {
  const root = await mkdtemp(join(tmpdir(), "juggle3d-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "catalog.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, entries: [{ id, target, version }] }));
  const release = createSignedDesktopPluginRelease({ expected, archive, key, trustedPublicKey });
  const entry = devReleaseEntry(id, version, target);
  const assets = new Map([[entry.manifest, release.manifestBytes], [entry.signature, release.signature], [entry.archive, archive]]);
  const options = { target: "win32-x64", trustedPublicKey, catalogUrl: DOMESTIC_DESKTOP_PLUGIN_CATALOG,
    downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN,
    registry: createDesktopPluginRegistry(root, { prepareInstallation: prepareJuggle3DInstallation }) };
  const catalog = createDesktopPluginCatalog({ ...options, ...devCatalogOptions({ isPackaged: false, isDevMode: true,
    target: options.target, env: { JUGGLEWORK_DESKTOP_PLUGIN_DEV_CATALOG: file },
    fetcher: async url => url.href === DOMESTIC_DESKTOP_PLUGIN_CATALOG
      ? Response.json({ schemaVersion: 1, entries: [] }) : new Response(assets.get(url.href)) }) });
  const check = () => workshopCapabilityAllowed(async () => ({ allowBuiltInExtensions: true }), key => readWorkshopVerifiedState(options, key), id, version, "media:model3d");
  const toggle = createJuggle3DSetEnabledHandler({ authorize: async () => {}, getOptions: () => options });
  await assert.rejects(toggle({}, id, true), /NOT_INSTALLED/);
  assert.equal(await check(), false);
  let checks = 0;
  await catalog.install(id, version, async () => { checks++; });
  assert.equal(checks, 2);
  assert.equal(await check(), true);
  await toggle({}, id, false);
  assert.equal(await check(), false);
  await assert.rejects(readJuggle3DModule(options, version, "studio.mjs"));
  assert.deepEqual((await catalog.list()).entries, [{ id, version, name: "Juggle3D", workshop: true, installedVersion: version,
    enabled: false, verifiedInstalled: true }]);
  options.registry = createDesktopPluginRegistry(root, { prepareInstallation: prepareJuggle3DInstallation });
  const offline = createDesktopPluginCatalog({ ...options, fetcher: async () => { throw Error("offline"); } });
  assert.deepEqual((await offline.list()).entries, [{ id, version, name: "Juggle3D", workshop: true, installedVersion: version,
    enabled: false, verifiedInstalled: true }]);
  let authorizations = 0;
  const denied = createJuggle3DSetEnabledHandler({ getOptions: () => options, authorize: async (_event, mutate) => {
    assert.equal(mutate, true);
    if (++authorizations === 2) throw Error("denied");
  } });
  await assert.rejects(denied({}, id, true), /denied/);
  assert.equal(await check(), false);
  await toggle({}, id, true);
  assert.equal(await check(), true);
  const installed = await options.registry.resolve(expected.publisher, id);
  const declaration = join(installed.directory, "juggle3d.json");
  const original = juggle3DDeclaration();
  await writeFile(declaration, Buffer.alloc(original.length));
  assert.equal(await check(), false);
  await assert.rejects(toggle({}, id, true), /NOT_INSTALLED/);
  await writeFile(declaration, original);
  assert.equal(await check(), true);
  await offline.uninstall(id, async () => {});
  assert.equal(await check(), false);
  await assert.rejects(readJuggle3DModule(options, version, "studio.mjs"));
  assert.deepEqual(await readdir(join(root, "packages")), []);
  await assert.rejects(toggle({}, id, true), /NOT_INSTALLED/);
  assert.deepEqual(await options.registry.list(), []);
});

test("3D packaged registry preserves disable across replacement, but not uninstall", async t => {
  const root = await mkdtemp(join(tmpdir(), "juggle3d-packaged-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createDesktopPluginRegistry(join(root, "downloaded-v1"), { prepareInstallation: prepareJuggle3DInstallation });
  const options = { registry, trustedPublicKey, target: "darwin-arm64" };
  const release = createSignedDesktopPluginRelease({ expected, archive, key, trustedPublicKey });
  const entry = devReleaseEntry(id, version, target);
  const catalog = createDesktopPluginCatalog({ ...options, catalogUrl: "https://example.test/catalog",
    downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN, fetcher: async () => Response.json({ schemaVersion: 1, entries: [entry] }) });
  const toggle = createJuggle3DSetEnabledHandler({ authorize: async () => {}, getOptions: () => options });
  const check = () => workshopCapabilityAllowed(async () => ({}), key => readWorkshopVerifiedState(options, key), id, version, "media:model3d");
  await registry.install(release);
  const old = await registry.resolve(expected.publisher, id);
  await toggle({}, id, false);
  await registry.install(release);
  await assert.rejects(registry.setWorkshopEnabled(old, true, async () => {}), /NOT_INSTALLED/);
  assert.equal((await catalog.list()).entries[0].enabled, false);
  assert.equal(await check(), false);
  await catalog.uninstall(id, async () => {});
  await registry.install(release);
  assert.equal(await check(), true);
});

test("3D catalog keeps the active 2.x usable, upgrades numerically and refuses rollback even after restart", async t => {
  const { root, options, current, load } = await fixture(t);
  const next = "2.10.0";
  const entries = [version, next, "2.9.99"].map(v => devReleaseEntry(id, v, target));
  const input = releaseFor(next);
  const assets = new Map([[entries[1].manifest, input.manifestBytes], [entries[1].signature, input.signature], [entries[1].archive, input.archive]]);
  const downloads = [];
  const catalog = createDesktopPluginCatalog({ ...options, catalogUrl: DOMESTIC_DESKTOP_PLUGIN_CATALOG,
    downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN, fetcher: async url => {
      if (url.href === DOMESTIC_DESKTOP_PLUGIN_CATALOG) return Response.json({ schemaVersion: 1, entries });
      downloads.push(url.href);
      return new Response(assets.get(url.href));
    } });
  const toggle = createJuggle3DSetEnabledHandler({ authorize: allow, getOptions: () => options });
  await options.registry.install(releaseFor(version));
  const old = await current();
  assert.deepEqual((await catalog.list()).entries, [{ id, name: "Juggle3D", workshop: true, version: next, installedVersion: version,
    capabilities: ["directory:list", "game:assets", "media:model3d"], verifiedInstalled: true, enabled: true }]);
  assert.deepEqual(downloads, []);
  assert.deepEqual(await load(), contents()["studio.mjs"]);
  await assert.rejects(load("studio.mjs", next));
  let checks = 0;
  await assert.rejects(catalog.install(id, next, async () => { if (++checks === 2) throw Error("denied"); }), /denied/);
  assert.deepEqual(await current(), old);
  assert.deepEqual(await load(), contents()["studio.mjs"]);
  await toggle({}, id, false);
  await catalog.install(id, next, allow);
  assert.deepEqual((await catalog.list()).entries, [{ id, name: "Juggle3D", workshop: true, version: next, installedVersion: next,
    verifiedInstalled: true, enabled: false }]);
  await assert.rejects(readdir(old.directory), { code: "ENOENT" });
  await assert.rejects(load("parser.mjs", next));
  await toggle({}, id, true);
  await assert.rejects(load());
  assert.deepEqual(await load("parser.mjs", next), contents(next)["parser.mjs"]);
  entries.splice(1);
  downloads.length = 0;
  assert.equal((await catalog.list()).entries[0].version, next);
  await assert.rejects(catalog.install(id, version, allow), /DOWNGRADE/);
  assert.deepEqual(downloads, []);
  const registry = createDesktopPluginRegistry(root, { prepareInstallation: prepareJuggle3DInstallation });
  await assert.rejects(registry.install(releaseFor("2.9.99")), /DOWNGRADE/);
  assert.deepEqual(await readJuggle3DModule({ ...options, registry }, next, "studio.mjs"), contents(next)["studio.mjs"]);
});

test("3D failed updates leave the original proof and both executable modules intact", async t => {
  const { root, registry, current, load } = await fixture(t);
  await registry.install(releaseFor(version));
  const old = await current();
  const next = releaseFor("2.0.1");
  const changed = Buffer.from(next.archive);
  changed[0] ^= 1;
  for (const bad of [{ ...next, archive: changed }, { ...next, signature: Buffer.alloc(64) },
    { ...next, trustedPublicKey: generateKeyPairSync("ed25519").publicKey },
    resign(next, m => { m.files[1].sha256 = "0".repeat(64); }), resign(next, m => { m.files[0].sha256 = "0".repeat(64); }),
    resign(next, m => { m.files[2].path = "../studio.mjs"; }), resign(next, m => { m.files[2].path = "parser.mjs"; }),
    resign(next, m => { m.files[1].bytes = juggle3DMaxModule + 1; }),
    { ...next, authorizeCommit: async () => {
      const [dir] = await readdir(join(root, "staging"));
      await writeFile(join(root, "staging", dir, "studio.mjs"), "changed");
    } }]) {
    await assert.rejects(registry.install(bad));
    assert.deepEqual(await current(), old);
    assert.deepEqual(await load(), contents()["studio.mjs"]);
    assert.deepEqual(await load("parser.mjs"), contents()["parser.mjs"]);
  }
  assert.deepEqual(await readdir(join(root, "staging")), []);
  assert.equal((await readdir(join(root, "packages"))).length, 1);
});

test("3D every load checks both modules, proof, directory inventory, exact name and version", async t => {
  const { registry, current, options, load } = await fixture(t);
  await registry.install(releaseFor(version));
  const { directory } = await current();
  const initial = await load();
  assert.ok(Buffer.isBuffer(initial));
  assert.equal((await import(`data:text/javascript;base64,${initial.toString("base64")}`)).studio, version);
  initial.fill(0);
  assert.deepEqual(await load(), contents()["studio.mjs"]);
  for (const name of ["Studio.mjs", "../parser.mjs", "studio", "juggle3d.json", "./studio.mjs", "parser.mjs\0", null]) {
    await assert.rejects(load(name), /INVALID_ARGUMENT/);
  }
  for (const v of ["1.0.0", "2.0.1", "2.0.0 ", null]) await assert.rejects(load("studio.mjs", v));
  await assert.rejects(readJuggle3DModule({ ...options, trustedPublicKey: generateKeyPairSync("ed25519").publicKey }, version, "studio.mjs"));
  for (const name of ["studio.mjs", "parser.mjs", "juggle3d.json", ".runtime-proof/release.sig", ".runtime-proof/release.json"]) {
    const file = join(directory, name);
    const original = await readFile(file);
    await writeFile(file, Buffer.alloc(original.length, 32));
    assert.equal((await readJuggle3DVerifiedState(options)).verifiedInstalled, false);
    await assert.rejects(load());
    await assert.rejects(load("parser.mjs"));
    await writeFile(file, original);
  }
  for (const name of ["extra", ".runtime-proof/extra"]) {
    await writeFile(join(directory, name), "");
    await assert.rejects(load());
    await unlink(join(directory, name));
  }
  assert.deepEqual(await load(), contents()["studio.mjs"]);
});

test("3D rejects linked files, proof directories, package roots and redirected staging", async t => {
  const { root, registry, current, load } = await fixture(t);
  await registry.install(releaseFor(version));
  const { directory } = await current();
  const backup = join(root, "backup");
  await link(join(directory, "parser.mjs"), backup);
  await assert.rejects(load());
  await unlink(backup);
  for (const dir of [join(directory, ".runtime-proof"), directory, join(root, "packages"), join(root, "staging")]) {
    await rename(dir, backup);
    await symlink(backup, dir, process.platform === "win32" ? "junction" : "dir");
    if (dir === join(root, "staging")) await assert.rejects(registry.install(releaseFor("2.0.1")));
    else await assert.rejects(load());
    await unlink(dir);
    await rename(backup, dir);
  }
  assert.deepEqual(await load(), contents()["studio.mjs"]);
});

test("3D returns only the checked snapshot and refuses concurrent disable, switch or removal", async t => {
  const { registry, current, options } = await fixture(t);
  await registry.install(releaseFor(version));
  const entry = await current();
  const readDuring = change => {
    let reads = 0;
    return readJuggle3DModule({ ...options, registry: { resolve: async () => ++reads === 1 ? entry : change() } }, version, "studio.mjs");
  };
  for (const replacement of [null, { ...entry, enabled: false }, { ...entry, directory: "other" }]) {
    await assert.rejects(readDuring(() => replacement));
  }
  const bytes = await readDuring(async () => {
    await writeFile(join(entry.directory, "studio.mjs"), "replaced");
    return entry;
  });
  assert.deepEqual(bytes, contents()["studio.mjs"]);
  await assert.rejects(readJuggle3DModule(options, version, "studio.mjs"));
});

test("a genuinely signed 1.0.0 declaration stays inert and is collected after migration", async t => {
  const { root, options, load } = await fixture(t);
  const legacy = { ...expected, version: "1.0.0" };
  const declaration = Buffer.from(JSON.stringify({ id, version: legacy.version, schemaVersion: 1, capabilities: ["text-to-3d", "image-to-3d"] }));
  const archive = zip({ "juggle3d.json": declaration });
  const directory = randomUUID();
  const dir = join(root, "packages", directory);
  const sha256 = digest(archive);
  const manifestBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, ...legacy, bytes: archive.length, sha256, unpackedBytes: declaration.length,
    files: [{ path: "juggle3d.json", bytes: declaration.length, sha256: digest(declaration) }] }));
  const signature = sign(null, manifestBytes, key);
  await mkdir(join(dir, ".runtime-proof"), { recursive: true });
  await writeFile(join(dir, ".runtime-proof", "release.json"), manifestBytes);
  await writeFile(join(dir, ".runtime-proof", "release.sig"), signature);
  await writeFile(join(dir, "juggle3d.json"), declaration);
  await writeFile(join(root, "registry.json"), JSON.stringify({ schemaVersion: 1, installations: [
    { ...legacy, sha256, directory, runtimeReady: true, enabled: false }] }));
  assert.equal((await readJuggle3DVerifiedState(options)).verifiedInstalled, false);
  await assert.rejects(load());
  await assert.rejects(options.registry.install({ expected: legacy, archive, manifestBytes, signature, trustedPublicKey }));
  await options.registry.install(releaseFor(version));
  await options.registry.collectPreviewOrphans();
  await assert.rejects(readdir(dir), { code: "ENOENT" });
  assert.deepEqual(await readJuggle3DVerifiedState(options), { verifiedInstalled: true, installedVersion: version, enabled: false });
});
