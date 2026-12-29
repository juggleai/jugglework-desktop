import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { buildVideoWorkshopPluginArchive } from "../scripts/buildVideoWorkshopPlugin.mjs";
import { createSignedDesktopPluginRelease } from "../scripts/signDesktopPlugin.mjs";
import { createDesktopPluginCatalog } from "./desktopPluginCatalog.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { prepareVideoWorkshopInstallation, readVideoWorkshopVerifiedState } from "./videoWorkshopPlugin.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const identity = { publisher: "jugglework", id: "jugglemotion", version: "1.0.0", target: "universal" };
const unset = { verifiedInstalled: false, installedVersion: null };
const verified = installedVersion => ({ verifiedInstalled: true, installedVersion, includesHyperFrames: true });
const release = (expected = identity) => createSignedDesktopPluginRelease({
  archive: buildVideoWorkshopPluginArchive(), expected, key: privateKey, trustedPublicKey: publicKey,
});
const createRegistry = root => createDesktopPluginRegistry(root, { prepareInstallation: prepareVideoWorkshopInstallation });
const state = options => readVideoWorkshopVerifiedState({ target: "darwin-arm64", trustedPublicKey: publicKey, ...options });
async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), "video-workshop-plugin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("catalog installs and upgrades a signed declaration; local status and uninstall work offline after restart", async t => {
  const root = await tempRoot(t);
  const pluginRoot = path.join(root, "plugins");
  const project = path.join(root, "projects", "film.json");
  await mkdir(path.dirname(project));
  await writeFile(project, '{"name":"film"}');
  let registry = createRegistry(pluginRoot);
  let input = release();
  let online = true;
  let listed = true;
  let badSignature = false;
  let catalogClaimsInstalled = true;
  const base = "https://plugins.example.test";
  const makeCatalog = () => createDesktopPluginCatalog({
    catalogUrl: `${base}/catalog`, downloadOrigin: base, trustedPublicKey: publicKey, registry, target: "darwin-arm64",
    requiresRuntimeProof: () => true, readVideoWorkshopStatus: () => state({ registry }),
    fetcher: async url => {
      if (!online) throw new Error("offline");
      const { id, version, target } = input.expected;
      const prefix = `/desktop-plugins/v1/jugglework/${id}/${version}/${target}`;
      switch (url.pathname) {
        case "/catalog": return Response.json({ schemaVersion: 1, entries: listed ? [{ id, version, target, name: "Remote label",
          archive: `${base}${prefix}/package.zip`, manifest: `${base}${prefix}/release.json`, signature: `${base}${prefix}/release.sig`,
          installedVersion: "99.0.0", verifiedInstalled: catalogClaimsInstalled }] : [] });
        case `${prefix}/package.zip`: return new Response(input.archive);
        case `${prefix}/release.json`: return new Response(input.manifestBytes);
        case `${prefix}/release.sig`: return new Response(badSignature ? Buffer.alloc(64) : input.signature);
        default: throw new Error("Unexpected fetch");
      }
    },
  });
  let catalog = makeCatalog();
  const authorize = async () => {};
  assert.deepEqual((await catalog.list()).entries, [{ id: identity.id, name: "视频动效工坊", version: "1.0.0", ...unset }]);
  await catalog.install(identity.id, "1.0.0", authorize);
  catalogClaimsInstalled = false;
  assert.deepEqual((await catalog.list()).entries[0], { id: identity.id, name: "视频动效工坊", version: "1.0.0", ...verified("1.0.0") });

  input = release({ ...identity, version: "1.1.0" });
  badSignature = true;
  await assert.rejects(catalog.install(identity.id, "1.1.0", authorize), /signature/);
  assert.deepEqual(await state({ registry }), verified("1.0.0"));
  badSignature = false;
  let checks = 0;
  await assert.rejects(catalog.install(identity.id, "1.1.0", async () => {
    if (++checks === 2) throw new Error("policy changed");
  }), /policy changed/);
  assert.deepEqual(await state({ registry }), verified("1.0.0"));
  await catalog.install(identity.id, "1.1.0", authorize);

  const installedEntry = { id: identity.id, name: "视频动效工坊", version: "1.1.0", ...verified("1.1.0") };
  listed = false;
  assert.deepEqual((await catalog.list()).entries, [installedEntry]);
  online = false;
  registry = createRegistry(pluginRoot);
  catalog = makeCatalog();
  assert.deepEqual(await catalog.list(), { configured: false, entries: [installedEntry] });
  assert.deepEqual(await state({ registry }), verified("1.1.0"));
  await catalog.uninstall(identity.id, authorize);
  assert.deepEqual(await state({ registry }), unset);
  await assert.rejects(catalog.list(), /offline/);
  assert.equal(await readFile(project, "utf8"), '{"name":"film"}');
});

test("legacy declarations retain storyboard access without granting animation", async t => {
  const registry = createRegistry(await tempRoot(t));
  const archive = Buffer.from(zipSync({ "capability.json": Buffer.from('{"schemaVersion":1,"capability":"jugglemotion"}\n') }));
  await registry.install(createSignedDesktopPluginRelease({ archive, expected: identity, key: privateKey, trustedPublicKey: publicKey }));
  assert.deepEqual(await state({ registry }), { verifiedInstalled: true, installedVersion: identity.version });
});

test("even a trusted signature cannot authorize extra payload or an expanded declaration", async t => {
  const registry = createRegistry(await tempRoot(t));
  const valid = release();
  await registry.install(valid);
  const file = await readFile(path.join((await registry.resolve(identity.publisher, identity.id)).directory, "capability.json"));
  const expected = { ...identity, version: "1.1.0" };
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  for (const files of [
    { "capability.json": file, "entry.mjs": Buffer.from("export default {}") },
    { "capability.json": Buffer.from('{"schemaVersion":1,"capability":"jugglemotion","permissions":["filesystem"]}\n') },
  ]) {
    const archive = Buffer.from(zipSync(files));
    assert.throws(() => createSignedDesktopPluginRelease({ archive, expected, key: privateKey, trustedPublicKey: publicKey }), /INVALID_DECLARATION/);
    const inventory = Object.entries(files).map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: digest(bytes) }));
    const manifestBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, ...expected, bytes: archive.length,
      sha256: digest(archive), files: inventory, unpackedBytes: inventory.reduce((sum, asset) => sum + asset.bytes, 0) }));
    await assert.rejects(registry.install({ archive, expected, manifestBytes, signature: sign(null, manifestBytes, privateKey), trustedPublicKey: publicKey }),
      /VIDEO_WORKSHOP_PLUGIN_INVALID_/);
    assert.deepEqual(await state({ registry }), verified("1.0.0"));
  }
});

test("local verification fails closed on incompatible target, unreadable registry, missing trust or changed files", async t => {
  const root = await tempRoot(t);
  const registry = createRegistry(root);
  await registry.install(release({ ...identity, target: "win32-x64" }));
  assert.deepEqual(await state({ registry }), unset);
  assert.deepEqual(await state({ registry, target: "win32-x64" }), verified("1.0.0"));
  await registry.install(release());
  assert.deepEqual(await state({ registry, trustedPublicKey: undefined }), unset);
  const { directory } = await registry.resolve(identity.publisher, identity.id);
  const declaration = path.join(directory, "capability.json");
  const original = await readFile(declaration);
  await writeFile(declaration, Buffer.alloc(original.length, 32));
  assert.deepEqual(await state({ registry }), unset);
  await writeFile(declaration, original);
  const unexpected = path.join(directory, "unexpected.txt");
  await writeFile(unexpected, "extra");
  assert.deepEqual(await state({ registry }), unset);
  await rm(unexpected);
  assert.deepEqual(await state({ registry }), verified("1.0.0"));
  await writeFile(path.join(directory, ".runtime-proof", "release.sig"), Buffer.alloc(64));
  assert.deepEqual(await state({ registry }), unset);
  await writeFile(path.join(root, "registry.json"), "broken");
  assert.deepEqual(await state({ registry }), unset);
});
