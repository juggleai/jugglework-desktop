import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readdirSync, realpathSync, unlinkSync, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { extname, join } from "node:path";
import { crc32 } from "node:zlib";
import { ApiError } from "../errors.js";
import { readWorkspaceArtifact } from "./artifact-file.js";

export const MAX_GLB_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SENSITIVE = /(?:^|[._ -])(?:credentials?|secrets?|passwords?|tokens?|private[-_ ]?key|api[-_ ]?key|id_(?:rsa|dsa|ecdsa|ed25519)|pem|p12|pfx|key)(?:[._ -]|$)/i;
const DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

// The shared reader checks containment and the open handle. Also exclude aliases
// (including in-workspace links into hidden directories) and non-regular files before open.
async function statRegular(root: string, path: string) {
  let parent = root;
  for (const part of path.split("/").slice(0, -1)) {
    parent = join(parent, part);
    if (!(await lstat(parent)).isDirectory() || await realpath(parent) !== parent) throw new Error("unsafe_3d_directory");
  }
  const file = join(root, path);
  const before = await lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || await realpath(file) !== file) throw new Error("unsafe_3d_file");
  return before;
}

async function readRegular(root: string, path: string, maxBytes: number, expectedBytes?: number) {
  const before = await statRegular(root, path);
  if (before.size > BigInt(maxBytes)) throw new ApiError(413, "3d_file_too_large", "文件超过大小限制。");
  const bytes = await readWorkspaceArtifact({
    workspaceRoot: root, relativePath: path, maxBytes, expectedBytes, expectedFile: before,
    pathError: "unsafe_3d_file", artifactError: "invalid_3d_file",
  });
  const file = join(root, path);
  const after = await lstat(file, { bigint: true });
  if (!sameFile(before, after) || after.nlink !== 1n || after.ctimeNs !== before.ctimeNs || await realpath(file) !== file) {
    throw new Error("unsafe_3d_file");
  }
  return bytes;
}

function visiblePathParts(path: string) {
  const parts = path.split(/[\\/]/);
  if (parts.some(part => !part || part.startsWith(".") || /[:\x00-\x1f]|[. ]$/.test(part) || DEVICE.test(part))) return null;
  return parts;
}

function glbPath(path: string) {
  const parts = visiblePathParts(path);
  if (!parts || !/\.glb$/i.test(path)) throw new ApiError(400, "invalid_3d_path", "需要工作区内的 GLB 相对路径。");
  return parts.join("/");
}

export function parseGlbArtifact(artifact: string) {
  try {
    const entry = JSON.parse(artifact);
    const path = glbPath(entry.path);
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || entry.bytes > MAX_GLB_BYTES) return null;
    return { path, bytes: Number(entry.bytes) };
  } catch { return null; }
}

// Listing must not open or decode potentially large models. Treat stale or corrupt rows as absent.
export async function inspectGlbArtifact(root: string, artifact: string) {
  const entry = parseGlbArtifact(artifact);
  if (!entry) return null;
  try {
    const { path } = entry;
    const info = await statRegular(root, path);
    if (info.size !== BigInt(entry.bytes)) return null;
    return entry;
  } catch { return null; }
}

export async function readGlbPreview(root: string, relativePath: string) {
  const path = glbPath(relativePath);
  try {
    return await readRegular(root, path, MAX_GLB_BYTES);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(404, "3d_file_not_found", "GLB 文件不存在或不可用。");
  }
}

type ImageInfo = { format: string; width: number; height: number };
type DecodeImage = (bytes: Uint8Array) => Promise<ImageInfo>;
export type ThreeDSourceImage = { mime: "image/png" | "image/jpeg" | "image/webp"; base64: string };

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("invalid_3d_image");
}

function dimensions(format: string, width: number, height: number): ImageInfo {
  check(width >= 128 && width <= 5000 && height >= 128 && height <= 5000);
  return { format, width, height };
}

// Validate the entire static container before handing any data to a pixel decoder.
function inspectPng(data: Buffer): ImageInfo {
  check(data.toString("hex", 0, 8) === "89504e470d0a1a0a");
  let info: ImageInfo | undefined;
  let pixels = 0;
  let ended = false;
  for (let pos = 8; pos + 12 <= data.length;) {
    const size = data.readUInt32BE(pos);
    const tag = data.toString("latin1", pos + 4, pos + 8);
    const end = pos + 8 + size;
    check(end + 4 <= data.length && crc32(data.subarray(pos + 4, end)) === data.readUInt32BE(end));
    if (pos === 8) {
      check(tag === "IHDR" && size === 13);
      info = dimensions("png", data.readUInt32BE(16), data.readUInt32BE(20));
      check(data[26] === 0 && data[27] === 0 && data[28] <= 1);
    } else if (tag === "IEND") {
      check(info && size === 0 && end + 4 === data.length && pixels > 0);
      return info;
    } else if (tag === "IDAT") {
      check(!ended);
      pixels += size;
    } else {
      check(tag === "PLTE" || (/^[a-z][a-zA-Z]{3}$/.test(tag) && !["acTL", "fcTL", "fdAT"].includes(tag)));
      if (pixels) ended = true;
    }
    pos = end + 4;
  }
  throw new Error("invalid_3d_image");
}

function inspectJpeg(data: Buffer): ImageInfo {
  check(data.readUInt16BE(0) === 0xffd8);
  let info: ImageInfo | undefined;
  let scans = 0;
  let pos = 2;
  while (pos < data.length) {
    check(data[pos++] === 0xff);
    while (data[pos] === 0xff) pos++;
    const marker = data[pos++];
    if (marker === 0xd9) {
      check(info && scans && pos === data.length);
      return info;
    }
    const length = data.readUInt16BE(pos);
    const end = pos + length;
    check(length >= 2 && end <= data.length);
    if (marker >= 0xc0 && marker <= 0xc2) {
      // Baseline, extended sequential or progressive. No second frame or deferred height.
      check(!info && length >= 11 && length === 8 + 3 * data[pos + 7] && data[pos + 2] === 8);
      info = dimensions("jpeg", data.readUInt16BE(pos + 5), data.readUInt16BE(pos + 3));
    } else if (marker === 0xda) {
      check(info && length >= 8 && length === 6 + 2 * data[pos + 2] && ++scans <= 256);
      pos = end;
      // Skip entropy data (stuffed FF and restart markers are not segment boundaries).
      while (pos < data.length) {
        if (data[pos] !== 0xff) { pos++; continue; }
        const next = data[pos + 1];
        if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
        pos += 2;
      }
      check(pos > end);
      continue;
    } else {
      check((marker >= 0xe0 && marker <= 0xef) || [0xc4, 0xdb, 0xdd, 0xfe].includes(marker));
    }
    pos = end;
  }
  throw new Error("invalid_3d_image");
}

function inspectWebp(data: Buffer): ImageInfo {
  check(data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP" &&
    data.readUInt32LE(4) + 8 === data.length);
  let canvas: ImageInfo | undefined;
  let frame: ImageInfo | undefined;
  for (let pos = 12; pos < data.length;) {
    const tag = data.toString("latin1", pos, pos + 4);
    const size = data.readUInt32LE(pos + 4);
    const start = pos + 8;
    const end = start + size;
    check(end <= data.length && (!(size & 1) || data[end] === 0));
    if (tag === "VP8X") {
      check(pos === 12 && size === 10 && !(data[start] & 0xc3)); // no animation or reserved flags
      canvas = dimensions("webp", 1 + data.readUIntLE(start + 4, 3), 1 + data.readUIntLE(start + 7, 3));
    } else if (tag === "VP8L") {
      check(!frame && size > 5 && data[start] === 0x2f);
      const bits = data.readUInt32LE(start + 1);
      check((bits >>> 29) === 0);
      frame = dimensions("webp", 1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
    } else if (tag === "VP8 ") {
      check(!frame && size > 10 && !(data[start] & 1) && data.readUIntBE(start + 3, 3) === 0x9d012a);
      check((data.readUIntLE(start, 3) >>> 5) < size - 10);
      frame = dimensions("webp", data.readUInt16LE(start + 6) & 0x3fff, data.readUInt16LE(start + 8) & 0x3fff);
    } else {
      check(canvas && tag !== "ANIM" && tag !== "ANMF");
    }
    pos = end + (size & 1);
  }
  check(frame && (!canvas || (frame.width === canvas.width && frame.height === canvas.height)));
  return frame;
}

// The server's pinned bun-types predates the desktop runtime's Bun.Image API.
type ImageDecoder = new (bytes: Uint8Array) => {
  metadata(): Promise<ImageInfo>;
  resize(width: number, height: number): { png(): { bytes(): Promise<Uint8Array> } };
};

export function parseThreeDSourceImage({ mime, base64 }: ThreeDSourceImage) {
  // Buffer's decoder also accepts whitespace, base64url and non-zero padding bits.
  check(base64.length > 0 && base64.length % 4 === 0 && base64.length <= 4 * Math.ceil(MAX_IMAGE_BYTES / 3));
  const bytes = Buffer.from(base64, "base64");
  check(bytes.length <= MAX_IMAGE_BYTES && bytes.toString("base64") === base64);
  const format = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpeg" : mime === "image/webp" ? "webp" : null;
  check(format);
  return { bytes, format } as const;
}

export async function validateThreeDImage(
  bytes: Uint8Array, format: "png" | "jpeg" | "webp", decode?: DecodeImage,
): Promise<Uint8Array> {
  if (!decode) {
    const Image = (globalThis as { Bun?: { Image?: ImageDecoder } }).Bun?.Image;
    if (!Image) throw new Error("3d_image_decoder_unavailable");
    decode = async bytes => {
      const image = new Image(bytes);
      const info = await image.metadata();
      dimensions(info.format, info.width, info.height);
      await image.resize(1, 1).png().bytes();
      return info;
    };
  }
  try {
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const expected = format === "png" ? inspectPng(data) : format === "webp" ? inspectWebp(data) : inspectJpeg(data);
    // Buffer.slice() aliases the upload; the decoder must only receive a copy.
    const actual = await decode(new Uint8Array(bytes));
    check(actual.format === expected.format && actual.width === expected.width && actual.height === expected.height);
    return bytes;
  } catch {
    throw new Error("invalid_3d_image");
  }
}

export async function readThreeDImage(
  workspaceRoot: string, relativePath: string, decode?: DecodeImage,
): Promise<Uint8Array> {
  const parts = visiblePathParts(relativePath);
  if (!parts || parts.some(part => SENSITIVE.test(part)) ||
      !/\.(?:jpe?g|png|webp)$/i.test(relativePath)) throw new Error("invalid_3d_image_path");
  const ext = extname(relativePath).toLowerCase();
  let bytes: Uint8Array;
  try {
    bytes = await readRegular(await realpath(workspaceRoot), parts.join("/"), MAX_IMAGE_BYTES);
  } catch {
    throw new Error("invalid_3d_image");
  }
  return validateThreeDImage(bytes, ext === ".png" ? "png" : ext === ".webp" ? "webp" : "jpeg", decode);
}

function checkDirectory(dir: string, original: BigIntStats) {
  const current = lstatSync(dir, { bigint: true });
  if (!current.isDirectory() || !sameFile(original, current) || realpathSync(dir) !== dir) throw new Error("unsafe_3d_directory");
}

function removeStage(dir: string, directory: BigIntStats, stage: string, own: BigIntStats) {
  checkDirectory(dir, directory);
  const entry = lstatSync(stage, { bigint: true, throwIfNoEntry: false });
  if (entry?.isFile() && sameFile(entry, own)) unlinkSync(stage);
}

async function tryPublish(dir: string, directory: BigIntStats, stage: string, target: string, bytes: Uint8Array) {
  const handle = await open(stage, "wx", 0o600);
  try {
    const own = await handle.stat({ bigint: true });
    const verify = (path: string, size: number, links: bigint) => {
      checkDirectory(dir, directory);
      const current = lstatSync(path, { bigint: true });
      if (!current.isFile() || current.nlink > links || current.size !== BigInt(size) || !sameFile(current, own)) {
        throw new Error("unsafe_3d_stage");
      }
    };
    try {
      verify(stage, 0, 1n);
      await handle.writeFile(bytes);
      await handle.sync();
      verify(stage, bytes.byteLength, 1n);
      // Unlike rename, link atomically fails if another publisher has won.
      try { linkSync(stage, target); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      }
      verify(target, bytes.byteLength, 2n);
      return true;
    } finally { removeStage(dir, directory, stage, own); }
  } finally { await handle.close(); }
}

export async function publishGlb(workspaceRoot: string, jobId: string, bytes: Uint8Array): Promise<{
  path: string; mimeType: "model/gltf-binary"; bytes: number;
}> {
  if (!jobId.startsWith("3d_") || !UUID.test(jobId.slice(3))) throw new Error("invalid_3d_job_id");
  const path = `artifacts/${jobId}.glb`;
  const result = { path, mimeType: "model/gltf-binary" as const, bytes: bytes.byteLength };
  const root = await realpath(workspaceRoot);
  const dir = join(root, "artifacts");
  const target = join(root, path);
  try { await mkdir(dir, { mode: 0o700 }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const directory = await lstat(dir, { bigint: true });
  checkDirectory(dir, directory);
  const prefix = `.${jobId}.`;
  const suffix = ".partial";
  if (!lstatSync(target, { throwIfNoEntry: false })) {
    const stage = join(dir, `${prefix}${randomUUID()}${suffix}`);
    if (await tryPublish(dir, directory, stage, target, bytes)) return result;
  }

  checkDirectory(dir, directory);
  const existing = lstatSync(target, { bigint: true });
  if (!existing.isFile() || existing.size !== BigInt(bytes.byteLength)) throw new Error("3d_artifact_conflict");
  // A crash between link and unlink can leave our own staging name as a second link.
  if (existing.nlink === 2n) {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(prefix) && name.endsWith(suffix) && UUID.test(name.slice(prefix.length, -suffix.length))) {
        removeStage(dir, directory, join(dir, name), existing);
      }
    }
  }
  const saved = await readRegular(root, path, bytes.byteLength, bytes.byteLength);
  checkDirectory(dir, directory);
  if (Buffer.compare(saved, bytes) !== 0) throw new Error("3d_artifact_conflict");
  return result;
}
