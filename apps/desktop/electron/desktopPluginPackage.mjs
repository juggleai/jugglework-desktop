import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";
import { assertJuggleDesignManifest, juggleDesignPluginId } from "./juggleDesignDeclaration.mjs";

const MAX_ARCHIVE = 128 * 1024 * 1024;
const MAX_FILES = 8192;
const MAX_OUTPUT = 256 * 1024 * 1024;
const MAX_MANIFEST = 2 * 1024 * 1024;
export const hyperFramesRuntimeId = "hyperframes-runtime";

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
  assert(Buffer.isBuffer(manifestBytes) && manifestBytes.length <= MAX_MANIFEST, "manifest size");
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

export function verifyDesktopPluginPackage(input) {
  const manifest = verifyDesktopPluginManifest(input);
  const { archive } = input;
  assert(Buffer.isBuffer(archive) && manifest.bytes === archive.length, "archive size");
  assert(digest(archive) === manifest.sha256, "archive digest");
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
