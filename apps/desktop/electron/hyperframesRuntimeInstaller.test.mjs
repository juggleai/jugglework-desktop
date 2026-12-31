import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { chmod, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { createSignedDesktopPluginRelease } from "../scripts/signDesktopPlugin.mjs";
import { createDesktopPluginCatalog } from "./desktopPluginCatalog.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { createHyperFramesRuntimeInstaller, prepareHyperFramesRuntimeInstallation } from "./hyperframesRuntimeInstaller.mjs";

const { privateKey: key, publicKey: trustedPublicKey } = generateKeyPairSync("ed25519");
const id = "hyperframes-runtime";
const bin = "bin/hyperframes-runtime";
const resource = "resources/data/index";
const version = "1.2.3";
function sign(target, files) {
  return createSignedDesktopPluginRelease({ archive: Buffer.from(zipSync(files)), key, trustedPublicKey,
    expected: { publisher: "jugglework", id, version, target } });
}

async function fixture(t, target = "darwin-arm64") {
  const root = await mkdtemp(path.join(tmpdir(), "hf-runtime-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createDesktopPluginRegistry(root, { prepareInstallation: prepareHyperFramesRuntimeInstallation });
  const entry = target.startsWith("win32-") ? `${bin}.exe` : bin;
  const release = sign(target, { [entry]: Buffer.from("runtime"), [resource]: Buffer.from("data") });
  const downloadOrigin = "https://cdn.invalid";
  const base = `${downloadOrigin}/desktop-plugins/v1/jugglework/${id}/${version}/${target}`;
  const match = { id, target, name: "HyperFrames", version, archive: `${base}/package.zip`,
    signature: `${base}/release.sig`, manifest: `${base}/release.json` };
  const state = { registry, requests: [], entries: [{ id, target: "universal" }, { id, target: "linux-arm64" }, match],
    objects: new Map([[match.archive, release.archive], [match.signature, release.signature], [match.manifest, release.manifestBytes]]) };
  const catalogUrl = "https://catalog.invalid/";
  const catalog = createDesktopPluginCatalog({ catalogUrl, downloadOrigin, registry, target, trustedPublicKey,
    fetcher: async url => {
      state.requests.push(url.href);
      if (state.offline) throw new Error("offline");
      if (url.href === catalogUrl) return Response.json({ schemaVersion: 1, entries: state.entries });
      return new Response(state.objects.get(url.href));
    } });
  const allow = () => Boolean(true);
  return Object.assign(state, { match, installer: (authorize = allow) => createHyperFramesRuntimeInstaller({ catalog, authorize }) });
}

for (const target of ["darwin-arm64", "win32-x64", "linux-x64"]) {
  test(`${target}: concurrent cold install and offline revalidation`, async t => {
    const f = await fixture(t, target);
    const installer = f.installer();
    const first = installer.ensure();
    assert.equal(installer.ensure(), first);
    const result = await first;
    const { directory } = await f.registry.resolve("jugglework", id);
    const executable = path.join(directory, target === "win32-x64" ? `${bin}.exe` : bin);
    assert.deepEqual(result, { executable, version });
    if (process.platform !== "win32") {
      assert.equal((await stat(executable)).mode & 0o777, 0o700);
      assert.equal((await stat(path.join(directory, resource))).mode & 0o777, 0o600);
    }
    assert.equal(f.requests.filter(url => url === f.match.archive).length, 1);
    f.requests.length = 0;
    f.offline = true;
    assert.deepEqual(await f.installer().ensure(), result);
    await assert.rejects(f.installer(() => false).ensure(), /DENIED/);
    await writeFile(path.join(directory, resource), "fake");
    await assert.rejects(installer.ensure(), /INVALID_PACKAGE/);
    assert.deepEqual(f.requests, []);
  });
}

test("rejects incompatible catalog, bad signature and revoked authorization; retries after failure", async t => {
  const f = await fixture(t);
  let calls = 0;
  const installer = f.installer(() => ++calls !== 3);
  f.entries.pop();
  await assert.rejects(installer.ensure(), /UNAVAILABLE/);
  f.entries.push(f.match);
  const signature = f.objects.get(f.match.signature);
  f.objects.set(f.match.signature, Buffer.alloc(64));
  await assert.rejects(installer.ensure(), /signature/);
  assert.ok(!f.requests.includes(f.match.archive));
  f.objects.set(f.match.signature, signature);
  calls = 0;
  await assert.rejects(installer.ensure(), /DENIED/);
  assert.deepEqual(await f.registry.list(), []);
  assert.equal((await installer.ensure()).version, version);
});

test("rejects cached executable, proof and tree tampering", async t => {
  const f = await fixture(t);
  const installer = f.installer();
  const { executable } = await installer.ensure();
  const root = path.dirname(path.dirname(executable));
  const extra = path.join(root, "bin", "extra.dll");
  await writeFile(extra, "extra");
  await assert.rejects(installer.ensure());
  await rm(extra);
  if (process.platform !== "win32") {
    await chmod(executable, 0o600);
    await assert.rejects(installer.ensure());
    await chmod(executable, 0o700);
    await rm(executable);
    await symlink(path.join(root, resource), executable);
    await assert.rejects(installer.ensure());
    await rm(executable);
    await writeFile(executable, "runtime", { mode: 0o700 });
  }
  await writeFile(executable, "changed");
  await assert.rejects(installer.ensure());
  await writeFile(executable, "runtime");
  await writeFile(path.join(root, ".runtime-proof/release.sig"), Buffer.alloc(64));
  await assert.rejects(installer.ensure(), /signature/);
});

test("signing rejects universal, empty, wrong or additional entry points", () => {
  const bytes = Buffer.from("runtime");
  for (const [target, files] of [["universal", { [bin]: bytes }], ["win32-x64", { [bin]: bytes }],
    ["linux-x64", { [bin]: Buffer.alloc(0) }], ["linux-x64", { [bin]: bytes, "bin/tool": bytes }],
    ["darwin-arm64", { [bin]: bytes, "entry.json": bytes }]]) {
    assert.throws(() => sign(target, files), /HyperFrames/);
  }
});
