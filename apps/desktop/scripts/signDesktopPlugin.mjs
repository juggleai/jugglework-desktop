import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { unzipSync } from "fflate";
import { assertHyperframesDeclaration, hyperframesId } from "./buildHyperframesPlugin.mjs";
import { hyperFramesRuntimeId, isOfficialDesktopPluginId, unpackWorkshopArchive, verifyDesktopPluginPackage } from "../electron/desktopPluginPackage.mjs";
import { assertVideoWorkshopDeclaration, videoWorkshopDeclarationFile, videoWorkshopPluginId } from "../electron/videoWorkshopPlugin.mjs";

const releasePublicKey = new URL("../electron/desktop-plugin-release-public.pem", import.meta.url);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
import { juggleDesignPluginId, juggleDesignVersion } from "../electron/juggleDesignDeclaration.mjs";
import { assertWorkshopFiles, isWorkshopId, isWorkshopVersion, workshopMaxArchive } from "../electron/juggle3DDeclaration.mjs";

async function main() {
  const { values: args } = parseArgs({ options: {
    id: { type: "string" }, version: { type: "string" }, target: { type: "string" }, archive: { type: "string" },
    out: { type: "string" }, grant: { type: "string", multiple: true },
  }, strict: true });
  if (!isOfficialDesktopPluginId(args.id) || !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(args.version ?? "") ||
      !/^(universal|(darwin|win32|linux)-(arm64|x64))$/.test(args.target ?? "") || !args.archive || !args.out ||
      [args.version, args.target].some(value => value !== value.trim())) {
    throw new Error("Required: --id --version --target --archive --out (new directory)");
  }
  if (args.id === "toon-factory" && args.target === "universal") throw new Error("Toon Factory requires a platform-specific target");
  if (args.id === hyperFramesRuntimeId && args.target === "universal") throw new Error("HyperFrames requires a platform-specific target");
  if (args.id === hyperframesId && args.target !== "universal") throw new Error("hyperframes requires a universal target");
  if (args.id === juggleDesignPluginId && (args.target !== "universal" || args.version !== juggleDesignVersion)) throw new Error("Invalid JuggleDesign release coordinates");
  if (isWorkshopId(args.id) && (args.target !== "universal" || !isWorkshopVersion(args.version))) throw new Error("Invalid workshop release coordinates");
  const keyFile = process.env.JUGGLEWORK_PLUGIN_SIGNING_KEY_FILE;
  if (!keyFile || !path.isAbsolute(keyFile)) throw new Error("Set JUGGLEWORK_PLUGIN_SIGNING_KEY_FILE to an absolute private-key path outside the checkout");
  const resolvedKey = await realpath(keyFile);
  const repo = await realpath(fileURLToPath(new URL("../../../", import.meta.url)));
  const relative = path.relative(repo, resolvedKey);
  if (!relative || (!path.isAbsolute(relative) && !relative.startsWith(`..${path.sep}`))) throw new Error("Signing key must be outside the checkout");
  const keyStat = await lstat(keyFile);
  if (!keyStat.isFile() || (process.platform !== "win32" && (keyStat.mode & 0o077) !== 0)) throw new Error("Signing key must be a private regular file (0600 on Unix)");
  const keyBytes = await readFile(keyFile);
  let key;
  try { key = createPrivateKey(keyBytes); } finally { keyBytes.fill(0); }
  const trustedPublicKey = createPublicKey(await readFile(releasePublicKey));
  if (key.asymmetricKeyType !== "ed25519" || !createPublicKey(key).equals(trustedPublicKey)) throw new Error("Signing key does not match the embedded release public key");

  const stat = await lstat(args.archive);
  const limit = isWorkshopId(args.id) ? workshopMaxArchive : 128 * 1024 * 1024;
  if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new Error("Invalid release ZIP size");
  const archive = await readFile(args.archive);
  if (archive.length !== stat.size) throw new Error("Release ZIP size changed during read");
  const expected = { publisher: "jugglework", id: args.id, version: args.version, target: args.target };
  const { manifestBytes, signature } = createSignedDesktopPluginRelease({ archive, expected, key, trustedPublicKey, grants: args.grant });

  await mkdir(args.out, { mode: 0o700 });
  try {
    for (const [name, bytes] of /** @type {const} */ ([["package.zip", archive], ["release.json", manifestBytes], ["release.sig", signature]])) {
      await writeFile(path.join(args.out, name), bytes, { flag: "wx", mode: 0o600 });
    }
  } catch (error) {
    await rm(args.out, { recursive: true, force: true });
    throw error;
  }
  console.log(`Signed and verified ${args.id} ${args.version} (${args.target}): ${args.out}`);
}

function unpackRelease(archive, id) {
  if (isWorkshopId(id)) {
    const files = unpackWorkshopArchive(archive, id);
    return { files, total: [...files.values()].reduce((n, bytes) => n + bytes.length, 0) };
  }
  let total = 0;
  const names = new Set();
  const unpacked = unzipSync(archive, { filter(entry) {
    total += entry.originalSize;
    if (total > 256 * 1024 * 1024 || names.size >= 8192 || names.has(entry.name) || entry.name.endsWith("/")) {
      throw new Error("Invalid release ZIP inventory: use unique file entries without directory records");
    }
    names.add(entry.name);
    return true;
  } });
  const files = new Map();
  for (const name of names) {
    if (!Object.hasOwn(unpacked, name)) throw new Error("Invalid release ZIP file entry");
    files.set(name, unpacked[name]);
  }
  return { files, total };
}

// The CLI pins the production trust key; fixtures can supply their own in-memory pair.
export function createSignedDesktopPluginRelease({ archive, expected, key, trustedPublicKey, grants = [] }) {
  if (!isOfficialDesktopPluginId(expected.id) || expected.publisher !== "jugglework") throw new Error("DESKTOP_PLUGIN_INVALID_DECLARATION");
  const { files: unpacked, total } = unpackRelease(archive, expected.id);
  const files = [...unpacked.keys()].sort().map(path => {
    const bytes = unpacked.get(path);
    return { path, bytes: bytes.length, sha256: digest(bytes) };
  });
  // Approval must be supplied independently, never copied out of the ZIP or catalog.
  if (!Array.isArray(grants) || (grants.length && !isWorkshopId(expected.id)) || Object.hasOwn(expected, "workshopGrants")) {
    throw new Error("WORKSHOP_INVALID_DECLARATION");
  }
  const manifest = { schemaVersion: 1, ...expected, ...(grants.length ? { workshopGrants: [...grants].sort() } : {}), bytes: archive.length,
    sha256: digest(archive), unpackedBytes: total, files };
  if (expected.id === videoWorkshopPluginId) assertVideoWorkshopDeclaration(manifest, unpacked.get(videoWorkshopDeclarationFile));
  if (expected.id === hyperframesId) assertHyperframesDeclaration(manifest, unpacked.get("capability.json"));
  if (isWorkshopId(expected.id)) {
    assertWorkshopFiles(manifest, unpacked);
    if (key.asymmetricKeyType !== "ed25519" || !createPublicKey(key).equals(
      trustedPublicKey?.type === "public" ? trustedPublicKey : createPublicKey(trustedPublicKey))) {
      throw new Error("Workshop signing key does not match the trusted release key");
    }
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifest) + "\n");
  const signature = sign(null, manifestBytes, key);
  verifyDesktopPluginPackage({ manifestBytes, signature, archive, trustedPublicKey, expected });

  return { archive, manifestBytes, signature, trustedPublicKey, expected };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
