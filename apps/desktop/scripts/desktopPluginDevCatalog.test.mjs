import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { DOMESTIC_DESKTOP_PLUGIN_CATALOG } from "../electron/codeReviewAcceptanceCatalog.mjs";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN, OFFICIAL_DESKTOP_PLUGIN_CATALOG, withWorkshopRelease } from "../electron/desktopPluginCatalog.mjs";
import { devCatalogOptions, devReleaseEntry } from "../electron/desktopPluginDevCatalog.mjs";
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

const target = "win32-x64";
const local3d = { id: "juggle3d", version: "2.2.0", target: "universal" };
function published(id, version, platform) {
  const base = `${OFFICIAL_DESKTOP_PLUGIN_CDN}/desktop-plugins/v1/jugglework/${id}/${version}/${platform}`;
  return { id, version, target: platform, name: id, archive: `${base}/package.zip`, manifest: `${base}/release.json`, signature: `${base}/release.sig` };
}

async function sources(t, remote, local = [local3d], packaged = false) {
  const root = await mkdtemp(path.join(tmpdir(), "dev-overlay-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "catalog.json");
  const update = entries => writeFile(file, JSON.stringify({ schemaVersion: 1, entries }));
  await update(local);
  const catalogUrl = packaged ? OFFICIAL_DESKTOP_PLUGIN_CATALOG : DOMESTIC_DESKTOP_PLUGIN_CATALOG;
  const downloads = [];
  const fetcher = async (url, init) => {
    assert.equal(init.redirect, "error");
    if (url.href !== catalogUrl) {
      downloads.push(url.href);
      return new Response(null, { status: 404 });
    }
    return typeof remote === "function" ? remote() : Response.json({ schemaVersion: 1, entries: remote });
  };
  const { publicKey: trustedPublicKey } = generateKeyPairSync("ed25519");
  const catalog = createDesktopPluginCatalog({ catalogUrl, downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN,
    registry: createDesktopPluginRegistry(path.join(root, "registry")), trustedPublicKey, target, fetcher,
    ...(!packaged && { mapEntries: withWorkshopRelease }),
    ...devCatalogOptions({ isPackaged: packaged, isDevMode: true, target, fetcher,
      env: { JUGGLEWORK_DESKTOP_PLUGIN_DEV_CATALOG: file } }),
  });
  const list = async () => (await catalog.list()).entries.map(e => [e.id, e.version]);
  return { list, catalog, downloads, update, file };
}

test("Dev keeps public packages, replaces only matching targets and rereads both sources before download", async t => {
  const remote = [published("jugglegame", "1.0.1", target), published("toon-factory", "1.0.2", target),
    published("jugglemotion", "1.0.0", "universal"), published("juggledesign", "1.0.0", "universal"),
    published("code-review", "1.0.1", target), published("juggle3d", "2.3.0", "universal")];
  const { list, catalog, downloads, update } = await sources(t, remote, [local3d,
    devReleaseEntry("jugglegame", "1.0.4", "universal"), devReleaseEntry("jugglegame", "1.0.5", "win32-arm64"),
    devReleaseEntry("workshop-notes", "2.0.0", "universal")]);
  assert.deepEqual(await list(), [["jugglegame", "1.0.1"], ["toon-factory", "1.0.2"], ["jugglemotion", "2.0.0"],
    ["juggledesign", "1.0.0"], ["code-review", "1.0.1"], ["juggle3d", "2.2.0"], ["workshop-notes", "2.0.0"]]);
  await update([devReleaseEntry("jugglegame", "1.0.6", target)]);
  await assert.rejects(catalog.install("juggle3d", "2.2.0", () => true), /release changed/);
  const current = await list();
  assert.deepEqual(current[0], ["jugglegame", "1.0.6"]);
  assert.deepEqual(current.at(-1), ["juggle3d", "2.3.0"]);
  assert.deepEqual(downloads, []);
});

test("packaged app ignores the local catalog even with the development flag", async t => {
  const { list } = await sources(t, [published("jugglegame", "1.0.1", target)], [local3d], true);
  assert.deepEqual(await list(), [["jugglegame", "1.0.1"]]);
});

test("unavailable or invalid public feed leaves the local release usable only via pinned CDN", async t => {
  let offline = true;
  const { list, catalog, downloads } = await sources(t, () => {
    if (offline) throw Error("offline");
    return Response.json({ schemaVersion: 1, entries: [{ ...published("jugglegame", "1.0.1", target), archive: "https://invalid.example/pkg" }] });
  }, [{ ...local3d, manifest: "https://invalid.example/other" }]);
  assert.deepEqual(await list(), [["juggle3d", "2.2.0"]]);
  offline = false;
  assert.deepEqual(await list(), [["juggle3d", "2.2.0"]]);
  await assert.rejects(catalog.install("juggle3d", "2.2.0", () => true), /download failed/);
  const entry = devReleaseEntry(local3d.id, local3d.version, local3d.target);
  assert.deepEqual(downloads, [entry.manifest, entry.signature]);
});

test("missing, malformed or duplicate local feed cannot hide the public list", async t => {
  const { list, file, update } = await sources(t, [published("jugglegame", "1.0.1", target)], [local3d, local3d]);
  const expected = [["jugglegame", "1.0.1"]];
  assert.deepEqual(await list(), expected);
  await update([{ ...local3d, publisher: "other" }]);
  assert.deepEqual(await list(), expected);
  await writeFile(file, "{");
  assert.deepEqual(await list(), expected);
  await rm(file);
  assert.deepEqual(await list(), expected);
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
        if (url.href === DOMESTIC_DESKTOP_PLUGIN_CATALOG) return Response.json({ schemaVersion: 1,
          entries: [published("jugglegame", "1.0.1", target)] });
        assert.ok(assets.has(url.href), url.href);
        downloads++;
        return new Response(assets.get(url.href));
      } }),
  });
  assert.deepEqual((await catalog.list()).entries.map(e => [e.id, e.installedVersion]), [["jugglegame", null], ["hyperframes", null]]);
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
