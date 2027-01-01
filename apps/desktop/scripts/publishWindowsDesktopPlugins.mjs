import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { verifyDesktopPluginPackage } from "../electron/desktopPluginPackage.mjs";
import { createQshellAdapter } from "./qiniu-release/qshell.mjs";
import { loadHyperframesRelease, loadDevRelease, workshopReleases } from "./hyperframesDevCatalog.mjs";

const { values } = parseArgs({ options: {
  juggledesign: { type: "string" }, juggle3d: { type: "string" }, workshop: { type: "string", multiple: true },
  releases: { type: "string" }, "code-review": { type: "string" }, hyperframes: { type: "string" }, jugglemotion: { type: "string" },
  "toon-factory": { type: "string" }, jugglegame: { type: "string" }, upload: { type: "boolean" },
} });
const ids = ["code-review", "toon-factory", "jugglegame"];
const universal = workshopReleases(values);
if (values.juggledesign !== undefined) universal.set("juggledesign", values.juggledesign);
const windows = (!universal.size && values.hyperframes === undefined && values.jugglemotion === undefined) || ids.some(id => values[id] !== undefined);
if (!path.isAbsolute(values.releases ?? "") || (windows && ids.some(id => !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(values[id] ?? "")))) {
  throw new Error("Required: --releases <absolute-dir> (--code-review <version> --toon-factory <version> --jugglegame <version> | --hyperframes <version> | --jugglemotion <version> | --juggledesign <version> | --juggle3d <version> | --workshop <id>@<version>) [--upload]");
}
const mime = { "package.zip": "application/zip", "release.sig": "application/octet-stream", "release.json": "application/json" };
const origin = "https://downloads.jugglework.cn";
const trustedPublicKey = await readFile(new URL("../electron/desktop-plugin-release-public.pem", import.meta.url));

// Validate every selected release before touching Qiniu.
const objects = values.hyperframes === undefined ? [] :
  (await loadHyperframesRelease(values.releases, values.hyperframes, trustedPublicKey)).objects;
if (values.jugglemotion !== undefined) {
  objects.push(...(await loadDevRelease(values.releases, "jugglemotion", values.jugglemotion, "universal", trustedPublicKey)).objects);
}
for (const target of windows ? ["win32-x64", "win32-arm64"] : []) {
  for (const id of ids) {
    const version = values[id];
    const prefix = `desktop-plugins/v1/jugglework/${id}/${version}/${target}`;
    const files = Object.fromEntries(await Promise.all(Object.entries(mime).map(async ([name, type]) => {
      const file = path.join(values.releases, target, id, name);
      return [name, { file, type, key: `${prefix}/${name}`, bytes: await readFile(file) }];
    })));
    verifyDesktopPluginPackage({ trustedPublicKey, expected: { publisher: "jugglework", id, target, version },
      archive: files["package.zip"].bytes, manifestBytes: files["release.json"].bytes, signature: files["release.sig"].bytes });
    objects.push(...Object.values(files));
  }
}

for (const [id, version] of universal) {
  objects.push(...(await loadDevRelease(values.releases, id, version, "universal", trustedPublicKey)).objects);
}

if (values.upload) {
  const qiniu = createQshellAdapter({ bucket: "jugglework" });
  const missing = [];
  // Refuse conflicts before the first write; exact existing bytes allow a retry
  // after a partial upload. fput itself is still invoked without overwrite.
  for (const object of objects) {
    const existing = await qiniu.readContent(object.key);
    if (!existing) await qiniu.assertObjectAbsent(object.key);
    else if (!existing.equals(object.bytes)) throw new Error(`Immutable Qiniu object differs: ${object.key}`);
    if (!existing) missing.push(object);
  }
  for (const object of missing) {
    if (!(await readFile(object.file)).equals(object.bytes)) throw new Error(`Local release changed: ${object.file}`);
    await qiniu.uploadFile(object.key, object.file, object.type);
    console.log(`Uploaded ${object.key}`);
  }
  for (const object of objects) {
    const url = `${origin}/${object.key}`;
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
    if (response.status !== 200 || !Buffer.from(await response.arrayBuffer()).equals(object.bytes)) {
      throw new Error(`CDN readback failed: ${url}`);
    }
    console.log(`Verified ${url}`);
  }
} else {
  for (const { key } of objects) console.log(`Verified local release for ${origin}/${key}`);
  console.log("Local verification only; pass --upload to publish immutable objects and verify CDN readback.");
}
