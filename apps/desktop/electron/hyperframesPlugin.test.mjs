import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { createDesktopPluginCatalog } from "./desktopPluginCatalog.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { prepareHyperFramesInstallation, readHyperFramesVerifiedState, gateHyperFramesRenderer } from "./hyperframesPlugin.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const expected = { publisher: "jugglework", id: "hyperframes", target: "universal", version: "1.0.0" };
const content = Buffer.from('{"id":"hyperframes","protocol":1,"tool":"jugglework_hyperframes_render"}');
const payload = { "capability.json": content };
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
function release(data = payload, identity = expected) {
  const archive = Buffer.from(zipSync(data));
  const files = Object.entries(data).map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: sha(bytes) }));
  const manifestBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, ...identity, files, bytes: archive.length,
    sha256: sha(archive), unpackedBytes: files.reduce((sum, file) => sum + file.bytes, 0) }));
  return { expected: identity, archive, manifestBytes, trustedPublicKey: publicKey, signature: sign(null, manifestBytes, privateKey) };
}
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "hf-plugins-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createDesktopPluginRegistry(path.join(root, "plugins"), { prepareInstallation: prepareHyperFramesInstallation });
  const options = { registry, target: "darwin-arm64", trustedPublicKey: publicKey };
  const available = async () => (await readHyperFramesVerifiedState(options)).verifiedInstalled;
  return { root, registry, options, available };
}

test("signed universal install enables a live adapter; offline uninstall revokes it and keeps projects", async t => {
  const { root, options, available } = await fixture(t);
  const project = path.join(root, "project.json");
  await writeFile(project, "{}");
  const input = release();
  const base = "https://example.test";
  const entry = { ...expected, name: "Remote", installedVersion: "9.9.9", verifiedInstalled: true,
    archive: `${base}/archive`, signature: `${base}/signature`, manifest: `${base}/manifestBytes` };
  let offline = false;
  const catalog = createDesktopPluginCatalog({ ...options, catalogUrl: `${base}/catalog`, fetcher: async url => {
    if (offline) throw Error("offline");
    if (url.pathname !== "/catalog") return new Response(input[url.pathname.slice(1)]);
    return Response.json({ schemaVersion: 1, entries: [entry, { ...entry, target: options.target, version: "2.0.0" }] });
  } });
  const calls = [];
  const adapter = gateHyperFramesRenderer({ preflight: async () => true,
    previewVerified: async () => calls.push("preview"), renderVerified: async () => calls.push("render") }, available);
  const signal = new AbortController().signal;
  async function denied() {
    assert.equal(await adapter.preflight(signal), false);
    for (const method of ["previewVerified", "renderVerified"]) await assert.rejects(adapter[method]({}, signal), /NOT_INSTALLED/);
  }
  await denied();
  assert.equal((await catalog.list()).entries[0].verifiedInstalled, false);
  let checks = 0;
  await catalog.install(expected.id, expected.version, () => checks++);
  assert.equal(checks, 2);
  assert.equal(await adapter.preflight(signal), true);
  await adapter.previewVerified({}, signal);
  await adapter.renderVerified({}, signal);
  offline = true;
  assert.equal((await catalog.list()).entries[0].verifiedInstalled, true);
  await catalog.uninstall(expected.id, () => {});
  await denied();
  assert.deepEqual(calls, ["preview", "render"]);
  assert.equal(await readFile(project, "utf8"), "{}");
});

test("signed malformed declarations, extra files, platform target and tampered local proof fail closed", async t => {
  const { registry, available } = await fixture(t);
  for (const invalid of [release({ ...payload, "entry.js": Buffer.from("1") }),
    release(payload, { ...expected, target: "darwin-arm64" }),
    ...[`${content}\n`, `${content}`.replace(':1', ':2'), `${content}`.replace('{', '{"id":"hyperframes",'),
      `${content}`.replace('render', 'export')].map(value => release({ "capability.json": Buffer.from(value) }))]) {
    await assert.rejects(registry.install(invalid), /HYPERFRAMES_PLUGIN_INVALID/);
  }
  await registry.install(release());
  const { directory } = await registry.resolve(expected.publisher, expected.id);
  for (const file of ["capability.json", ".runtime-proof/release.sig", ".runtime-proof/release.json"]) {
    const target = path.join(directory, file);
    const original = await readFile(target);
    await writeFile(target, Buffer.alloc(original.length));
    assert.equal(await available(), false);
    await writeFile(target, original);
    assert.equal(await available(), true);
  }
  await writeFile(path.join(directory, "unexpected"), "");
  assert.equal(await available(), false);
});

test("uninstall invalidates pending work even if immediately reinstalled", async () => {
  /** @type {AbortSignal[]} */
  const signals = [];
  const adapter = gateHyperFramesRenderer({ renderVerified: async (_, current) => { signals.push(current); } }, async () => true);
  const caller = new AbortController().signal;
  const pending = adapter.renderVerified({}, caller);
  await Promise.resolve();
  adapter.invalidate();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(signals[0].aborted, true);
  await adapter.renderVerified({}, caller);
  assert.equal(signals[1].aborted, false);
});
