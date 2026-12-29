import { afterEach, beforeEach, expect, test } from "bun:test";
import { link, mkdir, mkdtemp, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importMotionAsset, listMotionAssets, readMotionAsset } from "./motion-assets.js";

let root: string;
let assets: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "motion-assets-"));
  assets = join(root, "assets");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const png = Buffer.from("89504e470d0a1a0a", "hex");
const jpg = Buffer.from("ffd8ffe0", "hex");
const mp4 = Buffer.from("\0\0\0\x10ftypisom0000");

test("round trips all allowed extensions with unique relative paths", async () => {
  expect(await listMotionAssets(root)).toEqual([]);
  const samples = { png, jpg, jpeg: jpg, mp4, mp3: Buffer.from("ID3\x04"),
    wav: Buffer.from("RIFF0000WAVE"), m4a: Buffer.from("\0\0\0\x10ftypM4A 0000") };
  const paths = await Promise.all(Object.entries(samples).map(async ([ext, bytes]) => {
    const path = await importMotionAsset(root, ext, bytes);
    expect(path).toMatch(new RegExp(`^assets/[a-zA-Z0-9_-]+\\.${ext}$`));
    expect(await readMotionAsset(root, path)).toEqual(bytes);
    return path;
  }));
  const extra = await importMotionAsset(root, "png", png);
  expect(paths).not.toContain(extra);
  expect(await listMotionAssets(root)).toEqual([...paths, extra].sort());
});

test("reads legacy video and Chinese names; filters invalid entries", async () => {
  await mkdir(assets);
  await writeFile(join(assets, "video.mp4"), mp4);
  await writeFile(join(assets, "背景 01.png"), png);
  await writeFile(join(assets, "wrong.jpg"), png);
  await writeFile(join(assets, ".hidden.png"), png);
  await mkdir(join(assets, "folder.png"));
  expect(await readMotionAsset(root, "assets/video.mp4")).toEqual(mp4);
  expect(await readMotionAsset(root, "assets/背景 01.png")).toEqual(png);
  expect(await listMotionAssets(root)).toEqual(["assets/video.mp4", "assets/背景 01.png"]);
  for (const path of ["assets/wrong.jpg", "assets/folder.png", "assets/.hidden.png", "assets/../assets/video.mp4",
    "assets//video.mp4", "assets/./video.mp4", "assets\\video.mp4", join(assets, "video.mp4"), "assets/video.mp4\0"]) {
    await expect(readMotionAsset(root, path)).rejects.toThrow();
  }
});

test("rejects unsafe extensions and mismatched signatures before creation", async () => {
  for (const ext of ["PNG", ".png", "../png", "svg", "mp4", "jpg", "wav", "mp3", "m4a"]) {
    await expect(importMotionAsset(root, ext, png)).rejects.toThrow();
  }
  await expect(importMotionAsset(root, "png", Buffer.alloc(0))).rejects.toThrow();
  expect(await readdir(root)).toEqual([]);
});

test("rejects symlinks and hard links", async () => {
  await mkdir(assets);
  const outside = join(root, "outside.png");
  await writeFile(outside, png);
  await symlink(outside, join(assets, "soft.png"));
  await link(outside, join(assets, "hard.png"));
  for (const name of ["soft", "hard"]) await expect(readMotionAsset(root, `assets/${name}.png`)).rejects.toThrow();
  expect(await listMotionAssets(root)).toEqual([]);
});

test("does not follow a linked assets directory", async () => {
  const other = join(root, "other");
  await mkdir(other);
  await writeFile(join(other, "a.png"), png);
  await symlink(other, assets, "dir");
  await expect(importMotionAsset(root, "png", png)).rejects.toThrow();
  await expect(readMotionAsset(root, "assets/a.png")).rejects.toThrow();
  await expect(listMotionAssets(root)).rejects.toThrow();
  expect(await readdir(other)).toEqual(["a.png"]);
});

test("accepts exactly 64 MiB and rejects one byte more", async () => {
  const size = 64 * 1024 * 1024;
  const data = Buffer.alloc(size + 1);
  png.copy(data);
  await expect(importMotionAsset(root, "png", data)).rejects.toThrow();
  const path = await importMotionAsset(root, "png", data.subarray(0, size));
  expect((await readMotionAsset(root, path)).length).toBe(size);
  await truncate(join(root, path), size + 1);
  await expect(readMotionAsset(root, path)).rejects.toThrow();
  expect(await listMotionAssets(root)).toEqual([]);
});

test("identical MP4 uploads share a path across concurrent imports but never overwrite a changed file", async () => {
  const results = await Promise.all(Array.from({ length: 6 }, () => importMotionAsset(root, "mp4", mp4)));
  expect(new Set(results).size).toBe(1);
  expect(await listMotionAssets(root)).toEqual([results[0]]);
  const other = Buffer.concat([mp4, Buffer.from("new")]);
  expect(await importMotionAsset(root, "mp4", other)).not.toBe(results[0]);
  await writeFile(join(root, results[0]), other);
  await expect(importMotionAsset(root, "mp4", mp4)).rejects.toThrow();
  expect(await readMotionAsset(root, results[0])).toEqual(other);
});
