import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { verifyDesktopPluginPackage } from "../electron/desktopPluginPackage.mjs";
import { devReleaseEntry } from "../electron/desktopPluginDevCatalog.mjs";
import { assertHyperframesDeclaration, hyperframesId } from "./buildHyperframesPlugin.mjs";

// Build the development catalog and upload plan from the same verified release.
export async function loadHyperframesRelease(releases, version, trustedPublicKey) {
  return loadDevRelease(releases, hyperframesId, version, "universal", trustedPublicKey);
}

async function loadDevRelease(releases, id, version, target, trustedPublicKey) {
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
  if (id === hyperframesId) assertHyperframesDeclaration(manifest, files.get("capability.json"));
  return { objects, catalog: { schemaVersion: 1, entries: [entry] } };
}

export async function buildDevCatalog({ releases, hyperframes, jugglegame, target = `${process.platform}-${process.arch}` }, trustedPublicKey) {
  const entries = [];
  if (hyperframes !== undefined) entries.push(...(await loadHyperframesRelease(releases, hyperframes, trustedPublicKey)).catalog.entries);
  if (jugglegame !== undefined) entries.push(...(await loadDevRelease(releases, "jugglegame", jugglegame, target, trustedPublicKey)).catalog.entries);
  if (!entries.length) throw new Error("Specify --hyperframes or --jugglegame with a version");
  return { schemaVersion: 1, entries };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { releases: { type: "string" }, hyperframes: { type: "string" },
    jugglegame: { type: "string" }, target: { type: "string" } } });
  const trustedPublicKey = await readFile(new URL("../electron/desktop-plugin-release-public.pem", import.meta.url));
  const catalog = await buildDevCatalog(values, trustedPublicKey);
  console.log(JSON.stringify(catalog, null, 2));
}
