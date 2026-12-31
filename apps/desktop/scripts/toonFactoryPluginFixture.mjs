// Local smoke infrastructure only; never imported by the desktop entry point.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import { createDesktopPluginCatalog } from "../electron/desktopPluginCatalog.mjs";
import { createDesktopPluginRegistry } from "../electron/desktopPluginRegistry.mjs";
import { verifyToonFactoryBundle } from "../electron/toonFactoryBundle.mjs";

const origin = "https://toon-plugin-smoke.invalid";
const publisher = "jugglework";
const id = "toon-factory";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export async function createToonFactoryPluginFixture(temporary, moduleRoot) {
  const { manifest } = verifyToonFactoryBundle(moduleRoot, process);
  const target = `${process.platform}-${process.arch}`;
  const feed = path.join(temporary, "local-feed");
  await mkdir(feed, { mode: 0o700 });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const content = Object.fromEntries(await Promise.all([...manifest.files.map(file => file.path), "build-manifest.json"]
    .map(async name => [name, await readFile(path.join(moduleRoot, name))])));
  const archive = Buffer.from(zipSync(content, { level: 1 }));
  const files = Object.entries(content).map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: sha256(bytes) }));
  await writeFile(path.join(feed, "toon-factory.zip"), archive);
  const manifestBase = { schemaVersion: 1, publisher, id, target, bytes: archive.length, sha256: sha256(archive), files,
    unpackedBytes: files.reduce((sum, file) => sum + file.bytes, 0) };
  const registry = createDesktopPluginRegistry(path.join(temporary, "installed-plugins"));
  const catalog = createDesktopPluginCatalog({ catalogUrl: `${origin}/catalog.json`, trustedPublicKey: publicKey, target, registry,
    async fetcher(url) {
      assert.equal(url.origin, origin);
      assert.match(url.pathname, /^\/(catalog\.json|toon-factory\.zip|release\.json|release\.sig)$/);
      return new Response(await readFile(path.join(feed, url.pathname.slice(1))));
    } });

  return {
    async publish(version, { invalidSignature = false } = {}) {
      const bytes = Buffer.from(JSON.stringify({ ...manifestBase, version }));
      await writeFile(path.join(feed, "release.json"), bytes);
      await writeFile(path.join(feed, "release.sig"), invalidSignature ? Buffer.alloc(64) : sign(null, bytes, privateKey));
      await writeFile(path.join(feed, "catalog.json"), JSON.stringify({ schemaVersion: 1, entries: [{ id, target, version,
        name: "Toon Factory", archive: `${origin}/toon-factory.zip`, manifest: `${origin}/release.json`, signature: `${origin}/release.sig` }] }));
    },
    async install(version) {
      await catalog.install(id, version, async () => {});
      assert.equal((await catalog.list()).entries[0].installedVersion, version);
      const installed = await registry.resolve(publisher, id);
      assert.equal(installed.version, version);
      // The host chooses this one known interpreter. ZIP mode bits are never trusted.
      if (process.platform !== "win32") await chmod(path.join(installed.directory, "bun"), 0o700);
      verifyToonFactoryBundle(installed.directory, process);
      return installed.directory;
    },
    resolve: () => registry.resolve(publisher, id),
    async uninstall() {
      await catalog.uninstall(id, async () => {});
      assert.equal(await registry.resolve(publisher, id), null);
    },
  };
}
