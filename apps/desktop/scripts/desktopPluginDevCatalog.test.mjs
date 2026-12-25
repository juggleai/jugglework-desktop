import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { DOMESTIC_DESKTOP_PLUGIN_CATALOG } from "../electron/codeReviewAcceptanceCatalog.mjs";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN } from "../electron/desktopPluginCatalog.mjs";
import { devCatalogOptions } from "../electron/desktopPluginDevCatalog.mjs";
import { createDesktopPluginRegistry } from "../electron/desktopPluginRegistry.mjs";
import { prepareHyperFramesInstallation, readHyperFramesVerifiedState } from "../electron/hyperframesPlugin.mjs";
import { juggleGameReleaseFiles, prepareJuggleGameInstallation, resolveInstalledJuggleGame } from "../electron/juggleGamePlugin.mjs";
import { buildHyperframesPluginArchive } from "./buildHyperframesPlugin.mjs";
import { buildDevCatalog } from "./hyperframesDevCatalog.mjs";
import { juggleGameSkillPath, packageJuggleGame } from "./juggleGamePackage.mjs";
import { createSignedDesktopPluginRelease } from "./signDesktopPlugin.mjs";

test("development catalog is opt-in and ignored by packaged builds", () => {
  const env = { JUGGLEWORK_DESKTOP_PLUGIN_DEV_CATALOG: "relative.json" };
  assert.deepEqual(devCatalogOptions({ isPackaged: true, isDevMode: true, env }), {});
  assert.deepEqual(devCatalogOptions({ isPackaged: false, isDevMode: false, env }), {});
  assert.deepEqual(devCatalogOptions({ isPackaged: false, isDevMode: true, env: {} }), {});
  assert.throws(() => devCatalogOptions({ isPackaged: false, isDevMode: true, env }), /absolute/);
});

test("real game and declaration ZIPs install only on request through the development catalog", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "dev-catalog-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const desktop = fileURLToPath(new URL("../", import.meta.url));
  const output = path.join(root, "game");
  await packageJuggleGame({ source: path.resolve(desktop, "../../modules/juggleGame"), output });
  const game = {};
  for (const name of juggleGameReleaseFiles) {
    game[name] = await readFile(name === "SKILL.md" ? juggleGameSkillPath(desktop) : path.join(output, name));
  }
  const { privateKey: key, publicKey: trustedPublicKey } = generateKeyPairSync("ed25519");
  const target = "win32-arm64";
  const version = "1.2.3";
  const assets = new Map();
  for (const [id, platform, archive] of [["jugglegame", target, Buffer.from(zipSync(game))],
    ["hyperframes", "universal", buildHyperframesPluginArchive()]]) {
    const expected = { publisher: "jugglework", id, version, target: platform };
    const { signature, manifestBytes } = createSignedDesktopPluginRelease({ expected, archive, key, trustedPublicKey });
    const dir = path.join(root, platform, id);
    await mkdir(dir, { recursive: true });
    for (const [name, bytes] of Object.entries({ "package.zip": archive, "release.sig": signature, "release.json": manifestBytes })) {
      await writeFile(path.join(dir, name), bytes);
      assets.set(`https://downloads.jugglework.cn/desktop-plugins/v1/jugglework/${id}/${version}/${platform}/${name}`, bytes);
    }
  }
  const file = path.join(root, "catalog.json");
  const feed = await buildDevCatalog({ releases: root, target, jugglegame: version, hyperframes: version }, trustedPublicKey);
  await writeFile(file, JSON.stringify(feed));
  const registry = createDesktopPluginRegistry(path.join(root, "registry"), {
    prepareInstallation: (dir, input) => input.expected.id === "hyperframes"
      ? prepareHyperFramesInstallation(dir, input) : prepareJuggleGameInstallation(dir, input),
  });
  const options = { registry, trustedPublicKey, target };
  let downloads = 0;
  const catalog = createDesktopPluginCatalog({ ...options, catalogUrl: DOMESTIC_DESKTOP_PLUGIN_CATALOG,
    downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN, requiresRuntimeProof: () => true,
    ...devCatalogOptions({ isPackaged: false, isDevMode: true, target, env: { JUGGLEWORK_DESKTOP_PLUGIN_DEV_CATALOG: file },
      fetcher: async (url, init) => {
        assert.equal(init.redirect, "error");
        assert.ok(assets.has(url.href), url.href);
        downloads++;
        return new Response(assets.get(url.href));
      } }),
  });
  assert.deepEqual((await catalog.list()).entries.map(e => [e.id, e.installedVersion]), [["hyperframes", null], ["jugglegame", null]]);
  assert.equal(downloads, 0);
  assert.deepEqual(await registry.list(), []);
  for (const id of ["hyperframes", "jugglegame"]) {
    let checks = 0;
    await catalog.install(id, version, () => checks++);
    assert.equal(checks, 2);
  }
  assert.equal(downloads, 6);
  assert.equal((await readHyperFramesVerifiedState(options)).verifiedInstalled, true);
  assert.equal((await resolveInstalledJuggleGame(options)).version, version);
  for (const id of ["hyperframes", "jugglegame"]) await catalog.uninstall(id, () => {});
  assert.deepEqual(await registry.list(), []);
});
