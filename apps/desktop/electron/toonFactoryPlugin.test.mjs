import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { zipSync } from "fflate";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { prepareToonFactoryInstallation, resolveInstalledToonFactory } from "./toonFactoryPlugin.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const target = `${process.platform}-${process.arch}`;
const invalidPackage = { code: "TOON_FACTORY_PLUGIN_INVALID_PACKAGE" };

test("prepares a real host build and rechecks the release proof and exact inventory on launch", async t => {
  const source = fileURLToPath(new URL("../resources/toonFactoryV2/", import.meta.url));
  const buildBytes = await readFile(path.join(source, "build-manifest.json")).catch(error => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (!buildBytes) return t.skip("requires a local Toon Factory build");
  const build = JSON.parse(buildBytes.toString("utf8"));
  if (`${build.target.platform}-${build.target.arch}` !== target) return t.skip("requires a build for the host target");
  const directory = await mkdtemp(path.join(os.tmpdir(), "toon-plugin-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const registry = createDesktopPluginRegistry(directory, { prepareInstallation: prepareToonFactoryInstallation });
  const { publicKey: trustedPublicKey, privateKey } = generateKeyPairSync("ed25519");
  const contents = Object.fromEntries(await Promise.all(build.files.map(async ({ path: name }) => [name, await readFile(path.join(source, name))])));
  contents["build-manifest.json"] = buildBytes;
  const expected = { publisher: "jugglework", id: "toon-factory", version: "1.0.0", target };
  const release = assets => {
    const archive = Buffer.from(zipSync(assets, { level: 1 }));
    const files = Object.entries(assets).map(([path, data]) => ({ path, bytes: data.length, sha256: sha256(data) }));
    const manifestBytes = Buffer.from(JSON.stringify({ ...expected, schemaVersion: 1, bytes: archive.length, sha256: sha256(archive),
      files, unpackedBytes: files.reduce((sum, file) => sum + file.bytes, 0) }));
    return { expected, archive, manifestBytes, signature: sign(null, manifestBytes, privateKey), trustedPublicKey };
  };
  const resolve = () => resolveInstalledToonFactory({ registry, target, trustedPublicKey });
  const bunName = process.platform === "win32" ? "bun.exe" : "bun";
  await assert.rejects(resolve(), { code: "TOON_FACTORY_PLUGIN_NOT_INSTALLED" });
  await assert.rejects(registry.install(release({ [bunName]: Buffer.from("not Bun"), "build-manifest.json": buildBytes,
    "server/jugglework.js": Buffer.from("inert") })), /pinned upstream release/);
  const signedRelease = release(contents);
  await registry.install(signedRelease);
  const { root, executablePath } = await resolve();
  assert.equal(executablePath, path.join(root, bunName));
  const server = path.join(root, "server", "jugglework.js");
  if (process.platform !== "win32") {
    assert.equal((await lstat(executablePath)).mode & 0o777, 0o700);
    assert.equal((await lstat(server)).mode & 0o111, 0);
    await chmod(server, 0o700);
    await assert.rejects(resolve(), invalidPackage);
    await chmod(server, 0o600);
  }
  const signature = path.join(root, ".runtime-proof", "release.sig");
  await writeFile(signature, Buffer.alloc(64));
  await assert.rejects(resolve(), invalidPackage);
  await writeFile(signature, signedRelease.signature);
  const unsigned = path.join(root, "server", "extra.js");
  await writeFile(unsigned, "");
  await assert.rejects(resolve(), invalidPackage);
  await rm(unsigned);
  const changed = Buffer.from(contents["server/jugglework.js"]);
  changed[0] ^= 1;
  await writeFile(server, changed);
  await assert.rejects(resolve(), invalidPackage);
});
