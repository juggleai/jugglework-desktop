import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, realpath, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

const limit = 64 * 1024 * 1024;
const png = Buffer.from("89504e470d0a1a0a", "hex");
const jpeg = Buffer.from("ffd8ff", "hex");

function checkSignature(ext: string, data: Buffer) {
  const tag = (offset: number) => data.toString("latin1", offset, offset + 4);
  switch (ext) {
    case "png": if (data.subarray(0, 8).equals(png)) return; break;
    case "jpg": case "jpeg": if (data.subarray(0, 3).equals(jpeg)) return; break;
    case "wav": if (tag(0) === "RIFF" && tag(8) === "WAVE") return; break;
    case "mp3":
      if (data.toString("latin1", 0, 3) === "ID3" ||
          (data.length >= 4 && data[0] === 0xff && (data[1] & 0xe6) === 0xe2 && (data[1] & 0x18) !== 8)) return;
      break;
    case "mp4": case "m4a":
      if (tag(4) === "ftyp" && (/^(isom|iso[2-9]|mp4[12])$/.test(tag(8)) ||
          (ext === "m4a" ? tag(8) === "M4A " : /^(avc1|M4V |dash)$/.test(tag(8))))) return;
  }
  throw new Error("Invalid motion asset signature or extension");
}

function extensionOf(path: string) {
  const match = typeof path === "string" && /^assets\/([a-zA-Z0-9_\u4e00-\u9fff -]+)\.(png|jpe?g|mp4|mp3|wav|m4a)$/.exec(path);
  if (!match || match[1].trim() !== match[1] || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(match[1])) {
    throw new Error("Invalid motion asset path");
  }
  return match[2];
}

async function directory(root: string, create = false) {
  const base = resolve(root);
  if (!(await lstat(base)).isDirectory()) throw new Error("Invalid motion root");
  const dir = join(await realpath(base), "assets");
  if (create) {
    try { await mkdir(dir, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  if (!(await lstat(dir)).isDirectory() || await realpath(dir) !== dir) throw new Error("Invalid assets directory");
  return dir;
}

async function verifyFile(path: string, stat: Stats) {
  const entry = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || !entry.isFile() || entry.nlink !== 1 ||
      entry.dev !== stat.dev || entry.ino !== stat.ino || await realpath(path) !== path) {
    throw new Error("Unsafe motion asset");
  }
}

async function readAsset(dir: string, path: string, headerOnly: boolean) {
  const ext = extensionOf(path);
  const target = join(dir, path.slice("assets/".length));
  return readCheckedFile(target, ext, headerOnly);
}

async function readCheckedFile(target: string, ext: string, headerOnly: boolean, maximum = limit) {
  const entry = await lstat(target);
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > maximum) throw new Error("Invalid motion asset file");
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    await verifyFile(target, stat);
    if (stat.size > maximum) throw Error("Motion asset too large");
    // Bound reads even if another process appends to the open file.
    const data = Buffer.alloc(headerOnly ? Math.min(12, stat.size) : stat.size);
    for (let pos = 0; pos < data.length;) {
      const { bytesRead } = await file.read(data, pos, data.length - pos, pos);
      if (!bytesRead) throw new Error("Truncated motion asset");
      pos += bytesRead;
    }
    checkSignature(ext, data);
    const after = await file.stat();
    if (after.size !== stat.size || after.nlink !== 1) throw new Error("Motion asset changed");
    return data;
  } finally { await file.close(); }
}

export async function readMotionAsset(root: string, path: string): Promise<Buffer> {
  return readAsset(await directory(root), path, false);
}

export async function importMotionAsset(root: string, extension: string, data: Buffer): Promise<string> {
  if (!Buffer.isBuffer(data) || data.length > limit) throw new Error("Invalid motion asset size");
  checkSignature(extension, data);
  const bytes = Buffer.from(data);
  const dir = await directory(root, true);
  if (extension === "mp4") return storeVideo(dir, digest(bytes), () => Promise.resolve({ bytes }));
  return writeAsset(dir, `${randomUUID()}.${extension}`, bytes);
}

async function writeAsset(dir: string, name: string, bytes: Buffer) {
  const target = join(dir, name);
  const file = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await verifyFile(target, await file.stat());
    await file.writeFile(bytes);
    await verifyFile(target, await file.stat());
    return `assets/${name}`;
  } catch (error) {
    try {
      await verifyFile(target, await file.stat());
      await unlink(target);
    } catch { /* Never remove a replacement entry. */ }
    throw error;
  } finally { await file.close(); }
}

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const videoWrites = new Map<string, Promise<string>>();
const run = promisify(execFile);
type VideoSource = { bytes: Buffer; original?: string };

// Keep a self-contained asset. Clones share blocks until either file is changed,
// unlike hard links, which would break undo and the single-link safety check.
async function cloneVideo(original: string, target: string) {
  if (process.platform === "darwin") {
    // libuv reports ENOSYS for FICLONE_FORCE on macOS. cp -c uses clonefile.
    await run("/bin/cp", ["-c", "-n", "-P", original, target], { timeout: 15000 });
  } else {
    await copyFile(original, target, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL);
  }
}

async function storeVideo(dir: string, hash: string, load: () => Promise<VideoSource>, legacy?: string) {
  const name = `video-${hash}.mp4`;
  const target = join(dir, name);
  const pending = videoWrites.get(target);
  if (pending) return pending;
  const write = (async () => {
    // Never trust filenames or project metadata as a content check.
    if (legacy && /^assets\/[a-zA-Z0-9_-]+\.mp4$/.test(legacy) && legacy !== "assets/" + name) {
      const existing = await readAsset(dir, legacy, false).catch(() => null);
      if (existing && digest(existing) === hash) return legacy;
    }
    try {
      const existing = await readCheckedFile(target, "mp4", false);
      if (digest(existing) !== hash) throw Error("Modified video asset");
      return "assets/" + name;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const { bytes, original } = await load();
    if (!original) return writeAsset(dir, name, bytes);
    try {
      await cloneVideo(original, target);
    } catch {
      // Unsupported filesystem or cross-device copy. Exclusive create avoids
      // overwriting any competing file, including a symlink.
      return writeAsset(dir, name, bytes);
    }
    if (digest(await readCheckedFile(target, "mp4", false)) !== hash) throw Error("Video changed during clone");
    return "assets/" + name;
  })();
  videoWrites.set(target, write);
  try { return await write; } finally { videoWrites.delete(target); }
}

const animationPath = /^artifacts\/hyperframes-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-r[1-9][0-9]*-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.mp4$/;

export async function importLocalAnimation(root: string, workspace: string, path: string, hash: string, legacy?: string) {
  if (typeof path !== "string" || !animationPath.test(path) || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) {
    throw Error("Invalid animation receipt");
  }
  const dir = await directory(root, true);
  return storeVideo(dir, hash, async () => {
    const original = join(await realpath(workspace), path);
    const bytes = await readCheckedFile(original, "mp4", false, 16 * 1024 * 1024);
    if (bytes.length < 16 || digest(bytes) !== hash) throw Error("Animation checksum mismatch");
    return { bytes, original };
  }, legacy);
}

export async function listMotionAssets(root: string): Promise<string[]> {
  let dir: string;
  try { dir = await directory(root); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const paths: string[] = [];
  for (const name of await readdir(dir)) {
    const path = `assets/${name}`;
    try { await readAsset(dir, path, true); } catch { continue; }
    paths.push(path);
  }
  return paths.sort();
}
