import { createHash, createPublicKey, verify } from "node:crypto";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { unzipSync } from "fflate";
import { assertJuggleDesignManifest, juggleDesignPluginId } from "./juggleDesignDeclaration.mjs";
import { assertWorkshopFiles, assertWorkshopManifest, isWorkshopId, workshopDeclarationFile, workshopMaxArchive,
  workshopMaxManifest, workshopMaxModule, workshopModules } from "./juggle3DDeclaration.mjs";

const MAX_ARCHIVE = 128 * 1024 * 1024;
const MAX_FILES = 8192;
const MAX_OUTPUT = 256 * 1024 * 1024;
const MAX_MANIFEST = 2 * 1024 * 1024;
export const hyperFramesRuntimeId = "hyperframes-runtime";
const legacyIds = new Set(["toon-factory", "code-review", "jugglegame", "web-clone", "jugglemotion",
  juggleDesignPluginId, hyperFramesRuntimeId, "hyperframes"]);
export const isOfficialDesktopPluginId = id => legacyIds.has(id) || isWorkshopId(id);

export function hyperFramesEntry(target) {
  assert(typeof target === "string" && /^(darwin|linux|win32)-(arm64|x64)$/.test(target), "HyperFrames target");
  return `bin/hyperframes-runtime${target.startsWith("win32-") ? ".exe" : ""}`;
}
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const isSha256 = value => typeof value === "string" && value.length === 64 && !/[^a-f0-9]/.test(value);

function assert(condition, reason) {
  if (!condition) throw new Error(`Invalid desktop plugin package: ${reason}`);
}

function safePath(name) {
  return typeof name === "string" && name.length <= 240 && name.split("/").every(segment =>
    segment.length > 0 && !/[^a-z0-9_@.-]/i.test(segment) && !segment.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment));
}

/** The caller supplies the trust key and selected release identity, never the archive. */
export function verifyDesktopPluginManifest({ manifestBytes, signature, trustedPublicKey, expected }) {
  assert(isOfficialDesktopPluginId(expected?.id), "unsupported plugin id");
  const limit = isWorkshopId(expected.id) ? workshopMaxManifest : MAX_MANIFEST;
  assert(Buffer.isBuffer(manifestBytes) && manifestBytes.length <= limit, "manifest size");
  assert(Buffer.isBuffer(signature) && signature.length === 64, "signature format");
  const key = trustedPublicKey?.type === "public" ? trustedPublicKey : createPublicKey(trustedPublicKey);
  assert(key.asymmetricKeyType === "ed25519" && verify(null, manifestBytes, key, signature), "signature");

  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  assert(manifest?.schemaVersion === 1, "manifest schema");
  assert(["publisher", "id", "version", "target"].every(field =>
    typeof expected?.[field] === "string" && expected[field].length > 0 && manifest[field] === expected[field]), "release identity");
  assert(Number.isSafeInteger(manifest.bytes) && manifest.bytes > 0 && manifest.bytes <= MAX_ARCHIVE, "archive size");
  assert(isSha256(manifest.sha256), "archive digest");
  if (manifest.id === juggleDesignPluginId) assertJuggleDesignManifest(manifest);
  if (isWorkshopId(manifest.id)) assertWorkshopManifest(manifest);
  assert(manifest.publisher === "jugglework", "publisher");
  if (manifest.id === hyperFramesRuntimeId) {
    const entry = hyperFramesEntry(manifest.target);
    assert(manifest.publisher === "jugglework" && typeof manifest.version === "string" &&
      /^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(manifest.version), "HyperFrames identity");
    const files = inventoryOf(manifest);
    assert(files.get(entry)?.bytes > 0 && [...files.keys()].every(name =>
      name === entry || name.startsWith("resources/")), "HyperFrames inventory");
  }
  return manifest;
}

function inventoryOf(manifest) {
  assert(Array.isArray(manifest.files) && manifest.files.length > 0 && manifest.files.length <= MAX_FILES, "file count");
  const inventory = new Map();
  const folded = new Set();
  let total = 0;
  for (const file of manifest.files) {
    assert(file && safePath(file.path) && !folded.has(file.path.toLowerCase()), "unsafe or duplicate file path");
    assert(Number.isSafeInteger(file.bytes) && file.bytes >= 0 && isSha256(file.sha256), "file metadata");
    folded.add(file.path.toLowerCase());
    inventory.set(file.path, file);
    total += file.bytes;
    assert(total <= MAX_OUTPUT, "unpacked size");
  }
  assert(manifest.unpackedBytes === total, "inventory size");
  for (const name of folded) {
    const parts = name.split("/");
    parts.pop();
    while (parts.length) {
      assert(!folded.has(parts.join("/")), "file and directory collision");
      parts.pop();
    }
  }

  return inventory;
}

// fflate's unzip filter sees only the central name and size, not link attributes,
// mismatched local paths or hidden records. Accept a small, unambiguous ZIP subset
// for both the workshop signer and installer, and bound actual output during inflation.
export function unpackWorkshopArchive(zip, id) {
  const declarationFile = workshopDeclarationFile(id);
  assert(Buffer.isBuffer(zip) && zip.length >= 22 && zip.length <= workshopMaxArchive, "workshop ZIP size");
  const u16 = offset => zip.readUInt16LE(offset);
  const u32 = offset => zip.readUInt32LE(offset);
  const end = zip.length - 22;
  const start = u32(end + 16);
  const names = new Set([declarationFile, ...workshopModules]);
  assert(u32(end) === 0x06054b50 && !u32(end + 4) && !u16(end + 20) && u16(end + 8) === names.size &&
    u16(end + 10) === names.size && start + u32(end + 12) === end, "workshop ZIP directory");
  const records = [];
  let pos = start;
  while (names.size) {
    assert(pos + 46 <= end && u32(pos) === 0x02014b50 && !u16(pos + 34), "workshop ZIP record");
    const flags = u16(pos + 8);
    const method = u16(pos + 10);
    const size = u32(pos + 24);
    const length = u16(pos + 28);
    const attrs = u32(pos + 38);
    const local = u32(pos + 42);
    const next = pos + 46 + length;
    assert(next <= end && !u16(pos + 30) && !u16(pos + 32) && !(flags & ~0x806) && (method === 0 || method === 8) &&
      !(attrs & 0x418) && [0, 8].includes(attrs >>> 28), "workshop ZIP encoding or file type");
    const name = zip.toString("latin1", pos + 46, next);
    assert(names.delete(name) && size > 0 && size <= (name === declarationFile ? 1024 : workshopMaxModule), "workshop ZIP path or size");
    const offset = local + 30 + length;
    assert(offset <= start && u32(local) === 0x04034b50 && !u16(local + 28) &&
      zip.subarray(local + 6, local + 28).equals(zip.subarray(pos + 8, pos + 30)) &&
      zip.subarray(local + 30, offset).equals(zip.subarray(pos + 46, next)), "workshop ZIP local header");
    records.push({ name, local, offset, size, method, packed: u32(pos + 20), crc: u32(pos + 16) });
    pos = next;
  }
  assert(pos === end, "workshop ZIP directory length");
  const files = new Map();
  let cursor = 0;
  for (const { name, local, offset, size, method, packed, crc } of records.sort((a, b) => a.local - b.local)) {
    assert(local === cursor && offset + packed <= start, "workshop ZIP layout");
    cursor = offset + packed;
    let bytes = zip.subarray(offset, cursor);
    if (method === 8) {
      const result = /** @type {unknown} */ (inflateRawSync(bytes, { maxOutputLength: size, info: true }));
      const { buffer, engine } = /** @type {{buffer: Buffer, engine: {bytesWritten: number}}} */ (result);
      assert(engine.bytesWritten === packed, "workshop ZIP compressed size");
      bytes = buffer;
    }
    assert(bytes.length === size && crc32(bytes) === crc, "workshop ZIP content");
    files.set(name, bytes);
  }
  assert(cursor === start, "workshop ZIP unregistered data");
  return files;
}

export function verifyDesktopPluginPackage(input) {
  const manifest = verifyDesktopPluginManifest(input);
  const { archive } = input;
  assert(Buffer.isBuffer(archive) && manifest.bytes === archive.length, "archive size");
  assert(digest(archive) === manifest.sha256, "archive digest");
  if (isWorkshopId(manifest.id)) {
    const files = unpackWorkshopArchive(archive, manifest.id);
    assertWorkshopFiles(manifest, files);
    return { manifest, files };
  }
  const inventory = inventoryOf(manifest);
  const seen = new Set();
  const unpacked = unzipSync(archive, { filter(entry) {
    const file = inventory.get(entry.name);
    assert(file && !seen.has(entry.name) && file.bytes === entry.originalSize, "unexpected ZIP entry");
    seen.add(entry.name);
    return true;
  } });
  assert(seen.size === inventory.size, "missing ZIP entry");
  const files = new Map();
  for (const [name, file] of inventory) {
    const bytes = Object.hasOwn(unpacked, name) ? unpacked[name] : undefined;
    assert(bytes && bytes.length === file.bytes && digest(bytes) === file.sha256, "file digest");
    files.set(name, bytes);
  }
  return { manifest, files };
}

/** Stage regular files under a host-owned private root. Does not make the package active. */
export async function stageDesktopPluginPackage(stagingRoot, input) {
  const { manifest, files } = verifyDesktopPluginPackage(input);
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  if (isWorkshopId(manifest.id)) assert((await lstat(stagingRoot)).isDirectory(), "workshop staging directory");
  const directory = await mkdtemp(path.join(stagingRoot, "plugin-"));
  try {
    for (const [name, bytes] of files) {
      const target = path.join(directory, ...name.split("/"));
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
    }
    return { directory, manifest };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
