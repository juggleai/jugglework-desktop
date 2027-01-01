import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { stageDesktopPluginPackage, verifyDesktopPluginPackage } from "./desktopPluginPackage.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { createDesktopPluginCatalog } from "./desktopPluginCatalog.mjs";
import { prepareCodeReviewInstallation, prepareFullCodeReviewInstallation, readFullCodeReviewAssets } from "./codeReviewPlugin.mjs";

test("server catalog uses only the exact versioned Qiniu objects", async () => {
  const input = fixture();
  const base = "https://downloads.jugglework.cn";
  const prefix = `${base}/desktop-plugins/v1/jugglework/code-review/1.0.0/universal`;
  const entry = { id: "code-review", name: "Code Review", version: "1.0.0", target: "universal",
    archive: `${prefix}/package.zip`, manifest: `${prefix}/release.json`, signature: `${prefix}/release.sig` };
  const catalogUrl = "https://work.juggle.im/jwork/api/v1/desktop-plugins";
  const requests = [];
  let installed = false;
  const catalog = createDesktopPluginCatalog({ catalogUrl, downloadOrigin: base, target: "darwin-arm64", trustedPublicKey: input.trustedPublicKey,
    registry: { list: async () => [], install: async () => { installed = true; }, collectPreviewOrphans: async () => {} },
    fetcher: async (url, options) => {
      assert.equal(options.redirect, "error");
      requests.push(url.href);
      if (url.href === catalogUrl) return Response.json({ schemaVersion: 1, entries: [entry] });
      if (url.href === `${prefix}/release.json`) return new Response(input.manifestBytes);
      if (url.href === `${prefix}/release.sig`) return new Response(input.signature);
      if (url.href === `${prefix}/package.zip`) return new Response(input.archive);
      throw new Error("Unexpected fetch");
    } });
  assert.equal((await catalog.list()).entries.length, 1);
  assert.deepEqual(requests, [catalogUrl]);
  const authorize = async () => {};
  await catalog.install(entry.id, entry.version, authorize);
  assert.ok(installed);
  for (const bad of [`https://elsewhere.example/package.zip`, `${prefix}/release.sig`, `${prefix}/package.zip?x=1`]) {
    entry.archive = bad;
    const start = requests.length;
    await assert.rejects(catalog.install(entry.id, entry.version, authorize), /URL|object path/);
    assert.deepEqual(requests.slice(start), [catalogUrl]);
  }
});

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const release = { publisher: "jugglework", id: "code-review", version: "1.0.0", target: "universal" };
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

/** @param {Record<string, Buffer>} [entries] @param {(manifest: any) => void} [edit] */
function fixture(entries = { "ui/index.html": Buffer.from("review") }, edit = () => {}, identity = release) {
  // Mock requests rebuild the same release; the ZIP timestamp must not vary between requests.
  const archive = Buffer.from(zipSync(entries, { mtime: new Date(2024, 0, 1) }));
  const files = Object.entries(entries).map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: digest(bytes) }));
  const manifest = { schemaVersion: 1, ...identity, bytes: archive.length, sha256: digest(archive),
    unpackedBytes: files.reduce((sum, file) => sum + file.bytes, 0), files };
  edit(manifest);
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  return { manifestBytes, signature: sign(null, manifestBytes, privateKey), archive, expected: identity, trustedPublicKey: publicKey };
}

test("full review asset reader serves only verified files from a compatible bundle", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "full-review-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createDesktopPluginRegistry(root, { prepareInstallation: prepareFullCodeReviewInstallation });
  const html = Buffer.from('<script type="module" src="./assets/review.js"></script>');
  const bundle = bridgeVersion => ({
    "index.html": html,
    "assets/review.js": Buffer.from("export const workbench = true;"),
    "review-plugin.json": Buffer.from(JSON.stringify({ kind: "code-review-workbench", bridgeVersion, entry: "index.html" })),
  });
  const read = entry => readFullCodeReviewAssets(entry, publicKey, "darwin-arm64");
  await registry.install(fixture(bundle(2)));
  const full = await registry.resolve(release.publisher, release.id);
  const assets = await read(full);
  assert.deepEqual([...assets.keys()], ["/index.html", "/assets/review.js"]);
  assert.deepEqual(Buffer.from(assets.get("/index.html").body), html);
  await assert.rejects(registry.install(fixture(bundle(1))), /UNSUPPORTED_REVIEW_BRIDGE/);
  await assert.rejects(registry.install(fixture({ "index.html": html })), /UNSUPPORTED_REVIEW_BUNDLE/);
  assert.deepEqual(await registry.resolve(release.publisher, release.id), full);
  const previewRegistry = createDesktopPluginRegistry(path.join(root, "preview"), { prepareInstallation: prepareCodeReviewInstallation });
  await assert.rejects(previewRegistry.install(fixture(bundle(2))), /UNSUPPORTED_REVIEW_BUNDLE/);
  await writeFile(path.join(full.directory, "assets/review.js"), Buffer.alloc(bundle(2)["assets/review.js"].length, 32));
  await assert.rejects(read(full), /ASSET_MISMATCH/);
});

test("stages verified regular files in a separate directory", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "desktop-plugin-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const staged = await stageDesktopPluginPackage(root, fixture());
  assert.equal(await readFile(path.join(staged.directory, "ui/index.html"), "utf8"), "review");
});

for (const id of ["toon-factory", "code-review", "jugglegame"]) {
  test(`official catalog installs, updates and removes preview copies of ${id}`, async t => {
    const root = await mkdtemp(path.join(tmpdir(), "desktop-plugin-catalog-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const registry = createDesktopPluginRegistry(root);
    const base = "https://plugins.example.test";
    const requests = [];
    let version = "1.0.0";
    let archiveOrigin = base;
    let badSignature = false;
    const catalog = createDesktopPluginCatalog({ catalogUrl: `${base}/catalog`, trustedPublicKey: publicKey, registry,
      target: "darwin-arm64", fetcher: async url => {
        requests.push(url.pathname);
        const input = fixture(undefined, undefined, { ...release, id, version });
        switch (url.pathname) {
          case "/catalog": return Response.json({ schemaVersion: 1, entries: [{ id, version, target: "universal", name: id,
            archive: `${archiveOrigin}/archive`, manifest: `${base}/manifest`, signature: `${base}/signature` }] });
          case "/archive": return new Response(input.archive);
          case "/manifest": return new Response(input.manifestBytes);
          case "/signature": return new Response(badSignature ? Buffer.alloc(64) : input.signature);
          default: throw new Error("Unexpected download");
        }
      } });
    const authorize = async () => {};
    assert.equal((await catalog.list()).entries[0].installedVersion, null);
    assert.deepEqual(requests, ["/catalog"]);
    await catalog.install(id, version, authorize);
    const first = await registry.resolve(release.publisher, id);
    version = "1.1.0";
    archiveOrigin = "https://elsewhere.example.test";
    await assert.rejects(catalog.install(id, version, authorize), /URL/);
    archiveOrigin = base;
    await assert.rejects(catalog.install(id, version, async () => { throw new Error("policy denied"); }), /policy denied/);
    badSignature = true;
    const beforeInvalid = requests.length;
    await assert.rejects(catalog.install(id, version, authorize), /signature/);
    assert.ok(!requests.slice(beforeInvalid).includes("/archive"));
    assert.deepEqual(await registry.resolve(release.publisher, id), first);
    badSignature = false;
    await catalog.install(id, version, authorize);
    assert.equal((await catalog.list()).entries[0].installedVersion, version);
    await assert.rejects(readFile(path.join(first.directory, "ui/index.html")), { code: "ENOENT" });
    await catalog.uninstall(id, authorize);
    assert.equal((await catalog.list()).entries[0].installedVersion, null);
    assert.deepEqual(await readdir(path.join(root, "packages")), []);
  });
}

test("an untrusted signature does not create a staged version", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "desktop-plugin-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(stageDesktopPluginPackage(root, { ...fixture(), signature: Buffer.alloc(64) }), /signature/);
  assert.deepEqual(await readdir(root), []);
});

test("rejects a mismatched release and modified archive", () => {
  assert.throws(() => verifyDesktopPluginPackage({ ...fixture(), expected: { ...release, target: "darwin-arm64" } }), /release identity/);
  const input = fixture();
  input.archive[0] ^= 1;
  assert.throws(() => verifyDesktopPluginPackage(input), /archive digest/);
});

test("rejects unsafe paths, unexpected entries and inconsistent inventory", () => {
  const bytes = Buffer.from("review");
  assert.throws(() => verifyDesktopPluginPackage(fixture({ "../index.html": bytes })), /unsafe/);
  assert.throws(() => verifyDesktopPluginPackage(fixture({ "ui/index.html\n": bytes })), /unsafe/);
  assert.throws(() => verifyDesktopPluginPackage(fixture({ "ui/CON.html": bytes })), /unsafe/);
  assert.throws(() => verifyDesktopPluginPackage(fixture({ "a": bytes, "A/index.html": bytes })), /collision/);
  assert.throws(() => verifyDesktopPluginPackage(fixture(undefined, manifest => { manifest.files[0].path = "other.html"; })), /unexpected ZIP entry/);
  assert.throws(() => verifyDesktopPluginPackage(fixture(undefined, manifest => { manifest.files[0].sha256 = "0".repeat(64); })), /file digest/);
});

test("an invalid update preserves the committed installation, and unregister does not delete leased files", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "desktop-plugin-registry-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createDesktopPluginRegistry(root);
  const original = await registry.install(fixture());
  await assert.rejects(registry.install({ ...fixture(), signature: Buffer.alloc(64) }), /signature/);
  const restarted = createDesktopPluginRegistry(root);
  assert.deepEqual(await restarted.list(), [original]);
  const resolved = await restarted.resolve(release.publisher, release.id);
  assert.equal(await readFile(path.join(resolved.directory, "ui/index.html"), "utf8"), "review");
  assert.deepEqual(await restarted.unregister(release.publisher, release.id), original);
  assert.equal(await restarted.resolve(release.publisher, release.id), null);
  assert.equal(await readFile(path.join(resolved.directory, "ui/index.html"), "utf8"), "review");
});
