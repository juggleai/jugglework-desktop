import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { verifyDesktopPluginPackage } from "../electron/desktopPluginPackage.mjs";
import { assertVideoWorkshopDeclaration } from "../electron/videoWorkshopPlugin.mjs";
import { devReleaseEntry } from "../electron/desktopPluginDevCatalog.mjs";
import { isWorkshopId, isWorkshopVersion, juggle3DPluginId } from "../electron/juggle3DDeclaration.mjs";
import { assertHyperframesDeclaration, hyperframesId } from "./buildHyperframesPlugin.mjs";

// Build the development catalog and upload plan from the same verified release.
export async function loadHyperframesRelease(releases, version, trustedPublicKey) {
  return loadDevRelease(releases, hyperframesId, version, "universal", trustedPublicKey);
}

export async function loadDevRelease(releases, id, version, target, trustedPublicKey) {
  if (!path.isAbsolute(releases ?? "") || !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(version ?? "")) {
    throw new Error("Required: --releases <absolute-dir> --hyperframes <version>");
  }
  const entry = devReleaseEntry(id, version, target);
  const expected = { publisher: "jugglework", id, version, target };
  const objects = [];
  for (const [field, name, type] of [
    ["archive", "package.zip", "application/zip"],
    ["signature", "release.sig", "application/octet-stream"],
    ["manifest", "release.json", "application/json"],
  ]) {
    const file = path.join(releases, target, id, name);
    const key = new URL(entry[field]).pathname.slice(1);
    objects.push({ file, key, type, bytes: await readFile(file) });
  }
  const [archive, signature, manifestBytes] = objects.map(object => object.bytes);
  const { manifest, files } = verifyDesktopPluginPackage({ expected, trustedPublicKey, archive, signature, manifestBytes });
  if (id === "jugglemotion") assertVideoWorkshopDeclaration(manifest, files.get("capability.json"));
  if (id === hyperframesId) assertHyperframesDeclaration(manifest, files.get("capability.json"));
  return { objects, catalog: { schemaVersion: 1, entries: [entry] } };
}

// Both CLIs use repeatable --workshop <id>@<version>. The release tree has one slot per ID.
export function workshopReleases({ workshop = [], juggle3d = undefined }) {
  const selected = new Map();
  const specs = juggle3d === undefined ? workshop : [`${juggle3DPluginId}@${juggle3d}`, ...workshop];
  for (const spec of specs) {
    const [id, version, extra] = spec.split("@");
    if (!isWorkshopId(id) || !isWorkshopVersion(version) || extra !== undefined || selected.has(id)) {
      throw new Error("Expected a unique --workshop <id>@<2.x.y>");
    }
    selected.set(id, version);
  }
  return selected;
}

export async function buildDevCatalog(options, trustedPublicKey) {
  const { releases, hyperframes, jugglemotion, jugglegame, target = `${process.platform}-${process.arch}` } = options;
  const entries = [];
  for (const [id, version] of workshopReleases(options)) {
    entries.push(...(await loadDevRelease(releases, id, version, "universal", trustedPublicKey)).catalog.entries);
  }
  if (jugglemotion !== undefined) entries.push(...(await loadDevRelease(releases, "jugglemotion", jugglemotion, "universal", trustedPublicKey)).catalog.entries);
  if (hyperframes !== undefined) entries.push(...(await loadHyperframesRelease(releases, hyperframes, trustedPublicKey)).catalog.entries);
  if (jugglegame !== undefined) entries.push(...(await loadDevRelease(releases, "jugglegame", jugglegame, target, trustedPublicKey)).catalog.entries);
  if (!entries.length || entries.length > 64) throw new Error("Specify 1–64 releases: --workshop <id>@<version>, --juggle3d, --jugglemotion, --hyperframes or --jugglegame");
  return { schemaVersion: 1, entries };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { releases: { type: "string" }, hyperframes: { type: "string" },
    workshop: { type: "string", multiple: true },
    jugglemotion: { type: "string" }, jugglegame: { type: "string" }, juggle3d: { type: "string" }, target: { type: "string" } } });
  const trustedPublicKey = await readFile(new URL("../electron/desktop-plugin-release-public.pem", import.meta.url));
  const catalog = await buildDevCatalog(values, trustedPublicKey);
  console.log(JSON.stringify(catalog, null, 2));
}
