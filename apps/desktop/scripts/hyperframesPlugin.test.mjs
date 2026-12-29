import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { unzipSync, zipSync } from "fflate";
import { buildHyperframesPluginArchive } from "./buildHyperframesPlugin.mjs";
import { loadHyperframesRelease } from "./hyperframesDevCatalog.mjs";
import { createSignedDesktopPluginRelease } from "./signDesktopPlugin.mjs";

const { privateKey: key, publicKey: trustedPublicKey } = generateKeyPairSync("ed25519");
const expected = { publisher: "jugglework", id: "hyperframes", target: "universal", version: "1.0.0" };
const archive = buildHyperframesPluginArchive();
const declaration = Buffer.from('{"id":"hyperframes","protocol":1,"tool":"jugglework_hyperframes_render"}');

test("reproducible declaration-only archive", () => {
  assert.deepEqual(buildHyperframesPluginArchive(), archive);
  const files = unzipSync(archive);
  assert.deepEqual(Object.keys(files), ["capability.json"]);
  assert.deepEqual(Buffer.from(files["capability.json"]), declaration);
});

test("signer rejects platform builds, extra files and altered declarations", () => {
  const sign = (archive, target = "universal") => createSignedDesktopPluginRelease({
    archive, expected: { ...expected, target }, key, trustedPublicKey,
  });
  assert.throws(() => sign(archive, "win32-x64"), /Invalid universal/);
  for (const files of [
    { "capability.json": declaration, "bin/hyperframes-runtime": Buffer.from("VM") },
    { "capability.json": Buffer.from(declaration.toString().replace("protocol\":1", "protocol\":2")) },
    { "capability.json": Buffer.from(declaration + "\n") },
    { "other.json": declaration },
  ]) assert.throws(() => sign(Buffer.from(zipSync(files))), /Invalid universal/);
});

test("verified local release produces one catalog entry and three immutable Qiniu keys", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "hyperframes-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "universal", "hyperframes");
  await mkdir(dir, { recursive: true });
  const { signature, manifestBytes } = createSignedDesktopPluginRelease({ archive, expected, key, trustedPublicKey });
  await writeFile(path.join(dir, "package.zip"), archive);
  await writeFile(path.join(dir, "release.json"), manifestBytes);
  await writeFile(path.join(dir, "release.sig"), signature);
  const load = version => loadHyperframesRelease(root, version, trustedPublicKey);
  const { objects, catalog } = await load(expected.version);
  const base = "desktop-plugins/v1/jugglework/hyperframes/1.0.0/universal/";
  const url = `https://downloads.jugglework.cn/${base}`;
  assert.deepEqual(objects.map(o => o.key), ["package.zip", "release.sig", "release.json"].map(name => base + name));
  assert.deepEqual(catalog, { schemaVersion: 1, entries: [{ id: "hyperframes", name: "宣传视频助手",
    target: "universal", version: "1.0.0", archive: url + "package.zip", signature: url + "release.sig", manifest: url + "release.json" }] });
  await assert.rejects(load("1.0.1"), /release identity/);
  await assert.rejects(load("../1.0.0"), /Required/);
  await writeFile(path.join(dir, "release.sig"), Buffer.alloc(64));
  await assert.rejects(load(expected.version), /signature/);
});
