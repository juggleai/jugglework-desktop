import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMotionEdit } from "./motion-edits.js";
import { readMotionProject } from "./motion-project.js";

const scene = { id: "b", title: "Intro", frames: 30, asset: { key: 3 } };
const initial = { id: "clip", revision: 1, fps: 30, tracks: [1], scenes: [{ ...scene, id: "a" }, scene] };
const edit = { revision: 1, sceneId: "b", title: "新标题" };
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "motion-edit-"));
  await writeFile(join(root, "motion.json"), JSON.stringify(initial));
});
afterEach(() => rm(root, { recursive: true, force: true }));

test("edits and persisted undo preserve extensions and advance revisions", async () => {
  const first = await applyMotionEdit(root, "clip", edit);
  expect(first).toEqual({ ...initial, revision: 2, scenes: [initial.scenes[0], { ...scene, title: edit.title }] });
  await applyMotionEdit(root, "clip", { revision: 2, sceneId: "a", frames: 108000 });
  const moved = join(root, "reopened");
  // Reopen under a different path to exercise on-disk history.
  await mkdir(moved);
  for (const file of ["motion.json", ".motion-undo-1.json"]) await rename(join(root, file), join(moved, file));
  const undo = (revision: number) => applyMotionEdit(moved, "clip", { revision, undo: true });
  await expect(undo(2)).rejects.toThrow("MOTION_CONFLICT");
  await expect(applyMotionEdit(moved, "other", { revision: 3, undo: true })).rejects.toThrow("MOTION_CONFLICT");
  expect(await undo(3)).toEqual({ ...first, revision: 4 });
  expect(await undo(4)).toEqual({ ...initial, revision: 5 });
  await expect(undo(5)).rejects.toThrow("MOTION_NO_UNDO");
  expect(await readMotionProject(moved)).toEqual({ ...initial, revision: 5 });
});

test("project format edits undo explicit values and missing settings independently", async () => {
  const target = { sceneId: "b" };
  const portrait = await applyMotionEdit(root, "clip", { ...target, revision: 1, aspectRatio: "9:16" });
  expect(portrait).toStrictEqual({ ...initial, revision: 2, aspectRatio: "9:16" });
  const hd = await applyMotionEdit(root, "clip", { ...target, revision: 2, resolution: 1080 });
  expect(hd).toStrictEqual({ ...portrait, revision: 3, resolution: 1080 });
  const square = await applyMotionEdit(root, "clip", { ...edit, revision: 3, aspectRatio: "1:1", resolution: 720 });
  expect(square).toStrictEqual({ ...initial, revision: 4, aspectRatio: "1:1", resolution: 720,
    scenes: [initial.scenes[0], { ...scene, title: edit.title }] });
  for (const [i, prior] of [hd, portrait, initial].entries()) {
    expect(await applyMotionEdit(root, "clip", { revision: 4 + i, undo: true })).toStrictEqual({ ...prior, revision: 5 + i });
  }
  expect(await readMotionProject(root)).toStrictEqual({ ...initial, revision: 7 });
});

test("invalid project format changes reject the whole patch", async () => {
  for (const field of [{ aspectRatio: "4:3" }, { aspectRatio: null }, { resolution: "1080" }, { resolution: null }, { resolution: 2160 }]) {
    await expect(applyMotionEdit(root, "clip", { ...edit, ...field })).rejects.toThrow("MOTION_INVALID_EDIT");
  }
  await expect(applyMotionEdit(root, "clip", { revision: 1, resolution: 720 })).rejects.toThrow("MOTION_INVALID_EDIT");
  expect(await readMotionProject(root)).toStrictEqual(initial);
});

test("undo restores media, zero volume, then absent scene and project fields", async () => {
  const visual = { media: "assets/片头 1.mp4", animation: "rise", transition: "fade" };
  const sound = { audio: "assets/背景 音乐.m4a", volume: 0 };
  const first = await applyMotionEdit(root, "clip", { revision: 1, sceneId: "b", ...visual, ...sound });
  expect(first).toStrictEqual({ ...initial, revision: 2, ...sound, scenes: [initial.scenes[0], { ...scene, ...visual }] });
  const second = await applyMotionEdit(root, "clip", {
    revision: 2, sceneId: "b", media: null, audio: null, animation: "none", transition: "cut", volume: 1,
  });
  expect(second).toStrictEqual({ ...initial, revision: 3, volume: 1,
    scenes: [initial.scenes[0], { ...scene, animation: "none", transition: "cut" }] });
  expect(await applyMotionEdit(root, "clip", { revision: 3, undo: true })).toStrictEqual({ ...first, revision: 4 });
  expect(await applyMotionEdit(root, "clip", { revision: 4, undo: true })).toStrictEqual({ ...initial, revision: 5 });
  expect(await readMotionProject(root)).toStrictEqual({ ...initial, revision: 5 });
});

const image = { id: "mark", path: "assets/水印.png", kind: "watermark" as const, x: 0.8, y: 0.1, width: 0.2, opacity: 0.6, aboveText: true };
const style = { titleFont: "serif", titleColor: "#abC123", titleSize: 64, images: [image],
  layers: [{ id: "caption", text: "字幕", x: 0, y: 1, font: "mono", size: 24, color: "#ffffff" }] };

test("image-only patches distinguish clear from absence and reject invalid changes atomically", async () => {
  const target = { sceneId: "b" };
  const added = await applyMotionEdit(root, "clip", { ...target, revision: 1, images: [image] });
  expect(added.scenes).toStrictEqual([initial.scenes[0], { ...scene, images: [image] }]);
  for (const images of [null, [image, image], [{ ...image, path: "assets/clip.mp4" }]]) {
    await expect(applyMotionEdit(root, "clip", { ...edit, revision: 2, images })).rejects.toThrow("MOTION_INVALID_EDIT");
  }
  expect(await readMotionProject(root)).toStrictEqual(added);
  const cleared = await applyMotionEdit(root, "clip", { ...target, revision: 2, images: [] });
  expect(cleared.scenes[1]).toStrictEqual({ ...scene, images: [] });
  expect(await applyMotionEdit(root, "clip", { revision: 3, undo: true })).toStrictEqual({ ...added, revision: 4 });
  expect(await applyMotionEdit(root, "clip", { revision: 4, undo: true })).toStrictEqual({ ...initial, revision: 5 });
});

test("insert, duplicate and delete undo in order, retaining nested scene data", async () => {
  const styled = await applyMotionEdit(root, "clip", { revision: 1, sceneId: "a", ...style });
  const inserted = await applyMotionEdit(root, "clip", { revision: 2, sceneId: "a", operation: "insert" });
  expect(inserted.scenes.map(s => s.frames)).toEqual([30, 120, 30]);
  const copy = await applyMotionEdit(root, "clip", { revision: 3, sceneId: "a", operation: "duplicate" });
  const [first, second] = copy.scenes;
  expect(second!.id).not.toBe(first!.id);
  expect(second).toStrictEqual({ ...first, id: second!.id });
  expect(second!.layers![0]).not.toBe(first!.layers![0]);
  expect(second!.images![0]).not.toBe(first!.images![0]);
  expect(second!.asset).not.toBe(first!.asset);
  const deleted = await applyMotionEdit(root, "clip", { revision: 4, sceneId: "a", operation: "delete" });
  expect(deleted.scenes).toStrictEqual(copy.scenes.slice(1));
  let revision = 5;
  for (const prior of [copy, inserted, styled, initial]) {
    const result = await applyMotionEdit(root, "clip", { revision, undo: true });
    expect(result).toStrictEqual({ ...prior, revision: ++revision });
  }
});

test("relative MP4 splits accumulate offsets and media replacement and styling undo exactly", async () => {
  const start = await applyMotionEdit(root, "clip", { revision: 1, sceneId: "b", media: "assets/电影.MP4", ...style });
  const split = await applyMotionEdit(root, "clip", { revision: 2, sceneId: "b", operation: "split", atFrame: 1 });
  expect(split.scenes[1]).toStrictEqual({ ...start.scenes[1], frames: 1 });
  const tail = split.scenes[2]!;
  expect(tail.id).not.toBe("b");
  expect(tail).toStrictEqual({ ...start.scenes[1], id: tail.id, frames: 29, mediaOffsetFrames: 1 });
  expect(tail.images![0]).not.toBe(split.scenes[1]!.images![0]);
  const again = await applyMotionEdit(root, "clip", { revision: 3, sceneId: tail.id, operation: "split", atFrame: 28 });
  const last = again.scenes[3]!;
  expect(last.frames).toBe(1);
  expect(last.mediaOffsetFrames).toBe(29);
  const replaced = await applyMotionEdit(root, "clip", { revision: 4, sceneId: last.id, media: "assets/new.mp4", layers: [] });
  expect(replaced.scenes[3]!.mediaOffsetFrames).toBe(0);
  expect(replaced.scenes[3]!.layers).toEqual([]);
  for (const [i, prior] of [again, split, start, initial].entries()) {
    expect(await applyMotionEdit(root, "clip", { revision: 5 + i, undo: true })).toStrictEqual({ ...prior, revision: 6 + i });
  }
});

test("structural boundaries and stale or mixed edits cannot change project or history", async () => {
  const only = await applyMotionEdit(root, "clip", { revision: 1, sceneId: "a", operation: "delete" });
  const base = { revision: 2, sceneId: "b", operation: "split" };
  await expect(applyMotionEdit(root, "clip", { ...base, revision: 1, atFrame: 2 })).rejects.toThrow("MOTION_CONFLICT");
  for (const fields of [{}, { operation: "delete" }, { operation: "insert", atFrame: 1 }, { operation: "duplicate", title: "x" },
    ...[0, -1, 1.5, 30, 31].map(atFrame => ({ atFrame }))]) {
    await expect(applyMotionEdit(root, "clip", { ...base, ...fields })).rejects.toThrow("MOTION_INVALID_EDIT");
  }
  for (const fields of [{ mediaOffsetFrames: 2 }, { titleSize: 11 }, { layers: [...style.layers, ...style.layers] }]) {
    await expect(applyMotionEdit(root, "clip", { revision: 2, sceneId: "b", ...fields })).rejects.toThrow("MOTION_INVALID_EDIT");
  }
  expect(await readMotionProject(root)).toStrictEqual(only);
  expect(await applyMotionEdit(root, "clip", { revision: 2, undo: true })).toStrictEqual({ ...initial, revision: 3 });
});

test("moveTo uses final indices and undo restores order, zero and missing axes", async () => {
  const a = { ...scene, id: "a" };
  const c = { ...scene, id: "c", titleY: 0.5 };
  const start = { ...initial, scenes: [a, scene, c] };
  await writeFile(join(root, "motion.json"), JSON.stringify(start));
  const first = await applyMotionEdit(root, "clip", { revision: 1, sceneId: "b", titleX: 0 });
  expect(first.scenes).toStrictEqual([a, { ...scene, titleX: 0 }, c]);
  const moved = await applyMotionEdit(root, "clip", { revision: 2, sceneId: "b", moveTo: 2 });
  expect(moved.scenes).toStrictEqual([a, c, { ...scene, titleX: 0 }]);
  const combined = await applyMotionEdit(root, "clip", { revision: 3, sceneId: "b", moveTo: 0, titleX: 0.25, titleY: 1 });
  expect(combined.scenes).toStrictEqual([{ ...scene, titleX: 0.25, titleY: 1 }, a, c]);
  const undo = (revision: number) => applyMotionEdit(root, "clip", { revision, undo: true });
  expect(await undo(4)).toStrictEqual({ ...moved, revision: 5 });
  expect(await undo(5)).toStrictEqual({ ...first, revision: 6 });
  expect(await undo(6)).toStrictEqual({ ...start, revision: 7 });
  expect(await readMotionProject(root)).toStrictEqual({ ...start, revision: 7 });
});

test("invalid and stale moves leave the last coordinate edit and history intact", async () => {
  const saved = await applyMotionEdit(root, "clip", { revision: 1, sceneId: "a", titleY: 0.75 });
  expect(saved.scenes[0]).toStrictEqual({ ...initial.scenes[0], titleY: 0.75 });
  await expect(applyMotionEdit(root, "clip", { revision: 1, sceneId: "a", moveTo: 1 })).rejects.toThrow("MOTION_CONFLICT");
  for (const field of [{ moveTo: -1 }, { moveTo: 2 }, { moveTo: 0.5 }, { titleX: null }, { titleY: 1.1 }, { titleX: -1 }]) {
    await expect(applyMotionEdit(root, "clip", { ...edit, revision: 2, ...field })).rejects.toThrow("MOTION_INVALID_EDIT");
  }
  expect(await readMotionProject(root)).toStrictEqual(saved);
  expect(await applyMotionEdit(root, "clip", { revision: 2, undo: true })).toStrictEqual({ ...initial, revision: 3 });
});

test("old title and frame history survives audio-only edit and leaves other fields intact", async () => {
  const current = { ...initial, audio: "assets/旧.wav", volume: 0.5 };
  const text = JSON.stringify(current);
  await writeFile(join(root, "motion.json"), text);
  await writeFile(join(root, ".motion-undo-1.json"), JSON.stringify({
    hash: createHash("sha256").update(text).digest("hex"), stack: [{ sceneId: "b", title: "旧", frames: 10 }],
  }));
  await applyMotionEdit(root, "clip", { revision: 1, sceneId: "a", audio: null });
  expect(await applyMotionEdit(root, "clip", { revision: 2, undo: true })).toEqual({ ...current, revision: 3 });
  expect(await applyMotionEdit(root, "clip", { revision: 3, undo: true })).toEqual({ ...current, revision: 4,
    scenes: [initial.scenes[0], { ...scene, title: "旧", frames: 10 }] });
});

test("only one concurrent writer commits and creates undo history", async () => {
  const results = await Promise.allSettled([edit, { ...edit, frames: 45 }].map(c => applyMotionEdit(root, "clip", c)));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find(r => r.status === "rejected")?.reason.message).toBe("MOTION_CONFLICT");
  await expect(applyMotionEdit(root, "clip", edit)).rejects.toThrow("MOTION_CONFLICT");
  expect(await applyMotionEdit(root, "clip", { revision: 2, undo: true })).toEqual({ ...initial, revision: 3 });
});

test("rejects malformed, ambiguous and out-of-bounds commands without writing", async () => {
  for (const command of [null, { revision: 1, sceneId: "b" }, { ...edit, undo: true }, { ...edit, sceneId: "../x" },
    { revision: 1, volume: 0.5 }, { revision: 1, sceneId: "unknown", audio: null }, { ...edit, volume: null },
    { ...edit, media: "assets/../x.jpg" }, { ...edit, audio: "assets/video.mp4" }, { ...edit, volume: 1.1 },
    { ...edit, animation: null }, { ...edit, transition: null }, { ...edit, animation: "zoom" },
    { ...edit, title: " " }, { ...edit, title: "中".repeat(400000) }, ...[0, 1.5, 108001, "5"].map(frames => ({ ...edit, frames }))]) {
    await expect(applyMotionEdit(root, "clip", command)).rejects.toThrow();
  }
  expect(await readMotionProject(root)).toEqual(initial);
});

test("rejects linked history, project roots and hard-linked manifests", async () => {
  const path = join(root, "motion.json");
  await symlink(path, join(root, ".motion-undo-0.json"));
  await expect(applyMotionEdit(root, "clip", edit)).rejects.toThrow();
  expect(await readMotionProject(root)).toEqual(initial);
  const alias = join(root, "alias");
  await symlink(root, alias);
  expect(await readMotionProject(alias)).toBeUndefined();
  await expect(applyMotionEdit(alias, "clip", edit)).rejects.toThrow();
  await link(path, join(root, "copy"));
  expect(await readMotionProject(root)).toBeUndefined();
  await expect(applyMotionEdit(root, "clip", edit)).rejects.toThrow();
});
