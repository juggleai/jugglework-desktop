import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { zipSync } from "fflate";
import { prepareFullCodeReviewInstallation } from "../electron/codeReviewPlugin.mjs";
import { stageDesktopPluginPackage } from "../electron/desktopPluginPackage.mjs";
import { juggleGameReleaseFiles, prepareJuggleGameInstallation } from "../electron/juggleGamePlugin.mjs";
import { prepareToonFactoryInstallation } from "../electron/toonFactoryPlugin.mjs";
import { juggleGameSkillPath } from "./juggleGamePackage.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const repo = path.resolve(desktop, "../..");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function readRegular(file) {
  const info = await lstat(file);
  if (!info.isFile()) throw new Error(`Not a regular file: ${file}`);
  if (info.size > 256 * 1024 * 1024) throw new Error(`Plugin file too large: ${file}`);
  return readFile(file);
}

async function readTree(root, entries = new Map(), relative = "") {
  const directory = path.join(root, relative);
  if (!(await lstat(directory)).isDirectory()) throw new Error(`Not a regular directory: ${directory}`);
  for (const name of await readdir(directory)) {
    const entry = relative ? `${relative}/${name}` : name;
    const file = path.join(root, entry);
    if ((await lstat(file)).isDirectory()) await readTree(root, entries, entry);
    else entries.set(entry, await readRegular(file));
  }
  return entries;
}

async function writeCandidate(entries, { id, target, prepare }, key, staging, out) {
  const files = [...entries.keys()].sort().map(name => {
    const bytes = entries.get(name);
    return { path: name, bytes: bytes.length, sha256: sha256(bytes) };
  });
  const unpackedBytes = files.reduce((total, file) => total + file.bytes, 0);
  if (!files.length || files.length > 8192 || unpackedBytes > 256 * 1024 * 1024) {
    throw new Error(`Payload inventory exceeds desktop limits: ${id} ${target}`);
  }
  const archive = Buffer.from(zipSync(Object.fromEntries(files.map(file => [file.path, entries.get(file.path)])), {
    level: 6, mtime: new Date(2000, 0, 1),
  }));
  // Ephemeral test proof for the real staging and runtime-specific installer.
  // Never export it or use it as a production signature.
  const expected = { publisher: "jugglework", id, version: "0.0.0", target };
  const manifestBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, ...expected,
    bytes: archive.length, sha256: sha256(archive), unpackedBytes, files }));
  const proof = { expected, manifestBytes, signature: sign(null, manifestBytes, key.privateKey), trustedPublicKey: key.publicKey };
  const { directory } = await stageDesktopPluginPackage(staging, { ...proof, archive });
  try {
    if (await prepare(directory, proof) !== true) throw new Error(`No runtime installer accepted ${id} ${target}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  const destination = path.join(out, target);
  await mkdir(destination, { recursive: true });
  await writeFile(path.join(destination, `${id}.zip`), archive, { flag: "wx" });
  console.log(`Verified unsigned candidate ${target}/${id}.zip (${archive.length} bytes, ${sha256(archive)})`);
}

const { values } = parseArgs({ options: { "toon-build": { type: "string" }, out: { type: "string" } } });
if (!/^[a-z0-9][a-z0-9-]{0,63}$/i.test(values["toon-build"] ?? "") || !path.isAbsolute(values.out ?? "")) {
  throw new Error("Usage: packageWindowsDesktopPlugins.mjs --toon-build <build-output-name> --out <new-absolute-directory>");
}
const out = values.out;
const toon = path.join(repo, "out/toon-factory-plugin", values["toon-build"]);
const game = path.join(desktop, "resources/juggleGame");
const reviewFiles = await readTree(path.join(repo, "plugins/code-review/dist-workbench"));
const gameFiles = new Map(await Promise.all(juggleGameReleaseFiles.map(async name => [name,
  await readRegular(name === "SKILL.md" ? juggleGameSkillPath(desktop) : path.join(game, name)),
])));
const key = generateKeyPairSync("ed25519");
const staging = await mkdtemp(path.join(os.tmpdir(), "jw-desktop-plugin-"));
let created = false;
try {
  await mkdir(out);
  created = true;
  for (const target of ["win32-x64", "win32-arm64"]) {
    for (const [id, entries, prepare] of [
      ["code-review", reviewFiles, prepareFullCodeReviewInstallation],
      ["jugglegame", gameFiles, prepareJuggleGameInstallation],
      ["toon-factory", await readTree(path.join(toon, target, "toonFactoryV2")), prepareToonFactoryInstallation],
    ]) {
      await writeCandidate(entries, { id, target, prepare }, key, staging, out);
    }
  }
} catch (error) {
  if (created) await rm(out, { recursive: true, force: true });
  throw error;
} finally {
  await rm(staging, { recursive: true, force: true });
}
