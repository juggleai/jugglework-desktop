import { expect, test } from "bun:test";
import { mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectMotionProject, motionOutputSettings, motionProjectId } from "./motion-project.js";
import { buildWorkspaceInfos } from "./workspaces.js";

const scene = { id: "a", title: "Intro", frames: 3600 };
const project = { id: "clip", revision: 1, fps: 1, scenes: [scene] };

test("motion manifest validates integer ranges, scene count and unique IDs", () => {
  const scenes = Array.from({ length: 1001 }, (_, i) => ({ ...scene, id: String(i), frames: 432000 }));
  expect(motionProjectId({ ...project, fps: 120, scenes: scenes.slice(1) })).toBe("clip");
  for (const invalid of [
    { id: " " }, { revision: 0 }, { revision: 1.5 }, { fps: 0 }, { fps: 1.5 }, { fps: 121 },
    { scenes: [] }, { scenes: [null] }, { scenes: [scene, scene] }, { fps: 120, scenes },
  ]) expect(motionProjectId({ ...project, ...invalid })).toBeUndefined();
  for (const invalid of [{ id: " " }, { title: "" }, { frames: 0 }, { frames: 1.5 }, { frames: 3601 }]) {
    expect(motionProjectId({ ...project, scenes: [{ ...scene, ...invalid }] })).toBeUndefined();
  }
});

test("output settings default independently and accept only supported formats", () => {
  expect(motionOutputSettings({})).toEqual({ aspectRatio: "16:9", resolution: 720 });
  expect(motionOutputSettings({ resolution: 1080 })).toEqual({ aspectRatio: "16:9", resolution: 1080 });
  expect(motionOutputSettings({ aspectRatio: "9:16" })).toEqual({ aspectRatio: "9:16", resolution: 720 });
  for (const aspectRatio of ["16:9", "9:16", "1:1"]) {
    for (const resolution of [720, 1080]) expect(motionProjectId({ ...project, aspectRatio, resolution })).toBe("clip");
  }
  for (const fields of [{ aspectRatio: "4:3" }, { aspectRatio: null }, { resolution: "720" }, { resolution: 480 }, { resolution: null }]) {
    expect(motionProjectId({ ...project, ...fields })).toBeUndefined();
  }
});

test("image overlays require unique IDs, normalized geometry and safe still-image paths", () => {
  const image = { id: "logo", path: "assets/品牌 1.PNG", kind: "logo", x: 0, y: 1, width: 0.02, opacity: 0, aboveText: false };
  const check = (images: unknown) => motionProjectId({ ...project, scenes: [{ ...scene, images }] });
  const eight = Array.from({ length: 8 }, (_, i) => ({ ...image, id: String(i) }));
  expect(check(eight)).toBe("clip");
  expect(check([{ ...image, kind: "image", path: "assets/a.jpg", width: 1, opacity: 1 },
    { ...image, id: "mark", kind: "watermark", path: "assets/b.jpeg", aboveText: true }])).toBe("clip");
  for (const images of [null, [image, image], [...eight, image]]) expect(check(images)).toBeUndefined();
  for (const field of [{ id: " " }, { kind: "video" }, { x: -0.1 }, { y: 1.1 }, { width: 0.019 }, { width: 1.01 },
    { opacity: -1 }, { opacity: 1.01 }, { aboveText: 1 }, { aboveText: undefined },
    ...["assets/a.mp4", "assets/a.svg", "assets/../a.png", "assets/sub/a.jpg", "assets/a\\b.png", "assets/%2Fa.jpg",
      "https://example.org/a.png", "/assets/a.png"].map(path => ({ path }))]) {
    expect(check([{ ...image, ...field }])).toBeUndefined();
  }
});

test("validates title style, layers and source frame offsets", () => {
  const layer = { id: "x", text: "字".repeat(96), x: 0, y: 1, font: "mono", size: 12, color: "#aF0012" };
  const layers = Array.from({ length: 7 }, (_, i) => ({ ...layer, id: String(i) }));
  const check = (fields: object) => motionProjectId({ ...project, scenes: [{ ...scene, ...fields }] });
  expect(check({ titleFont: "serif", titleSize: 144, titleColor: "#ffffff", layers })).toBe("clip");
  for (const fields of [{ titleFont: "other" }, { titleSize: 11 }, { titleSize: 145 }, { titleSize: 12.5 },
    { titleColor: "#fff" }, { mediaOffsetFrames: -1 }, { mediaOffsetFrames: 0.1 }, { layers: [layer, layer] },
    { layers: [...layers, layer] }, { layers: null }]) expect(check(fields)).toBeUndefined();
  for (const invalid of [{ id: " " }, { text: "" }, { text: "x".repeat(97) }, { x: 1.1 }, { y: -1 },
    { font: "emoji" }, { size: 145 }, { color: "#12345Z" }]) expect(check({ layers: [{ ...layer, ...invalid }] })).toBeUndefined();
});

test("title center coordinates are independent normalized numbers", () => {
  for (const key of ["titleX", "titleY"]) {
    const check = (value: unknown) => motionProjectId({ ...project, scenes: [{ ...scene, [key]: value }] });
    for (const n of [0, 0.5, 1]) expect(check(n)).toBe("clip");
    for (const n of [-0.01, 1.01, Infinity, NaN, null, "0"]) expect(check(n)).toBeUndefined();
  }
});

test("optional motion fields accept local asset names and validate each scope", () => {
  for (const ext of ["png", "jpg", "JPEG", "mp4"]) {
    const item = { ...scene, media: `assets/镜头 01.${ext}`, animation: "fade", transition: "cut" };
    expect(motionProjectId({ ...project, scenes: [item] })).toBe("clip");
  }
  for (const ext of ["mp3", "wav", "m4a"]) {
    expect(motionProjectId({ ...project, audio: `assets/音乐 1.${ext}`, volume: 0.2 })).toBe("clip");
  }
  for (const media of [null, "", "assets/.png", "assets/sub/a.jpg", "assets/..\\a.png", "assets/%2e%2e%2fx.jpg",
    "assets/a.png?x.jpg", "assets/a#x.png", "assets/file:x.png", "https://host/x.png", "/assets/a.png", "assets/a.wav"]) {
    expect(motionProjectId({ ...project, scenes: [{ ...scene, media }] })).toBeUndefined();
  }
  for (const field of [{ animation: "cut" }, { transition: "rise" }, { transition: null }]) {
    expect(motionProjectId({ ...project, scenes: [{ ...scene, ...field }] })).toBeUndefined();
  }
  for (const field of [{ audio: null }, { audio: "assets/a.png" }, { audio: "assets/../a.wav" },
    ...[null, "0", NaN, Infinity, -0.01, 1.01].map(volume => ({ volume }))]) {
    expect(motionProjectId({ ...project, ...field })).toBeUndefined();
  }
});

test("motion detection ignores missing, malformed, oversized and linked files", async () => {
  const root = await mkdtemp(join(tmpdir(), "motion-"));
  const path = join(root, "motion.json");
  try {
    expect(await detectMotionProject(root)).toBeUndefined();
    await writeFile(path, "{");
    expect(await detectMotionProject(root)).toBeUndefined();
    const text = JSON.stringify(project).padEnd(1024 * 1024);
    await writeFile(path, text + " ");
    expect(await detectMotionProject(root)).toBeUndefined();
    await writeFile(path, text);
    expect(await detectMotionProject(root)).toBe("clip");
    await rename(path, join(root, "target"));
    await symlink(join(root, "target"), path);
    expect(await detectMotionProject(root)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only visible local motion bindings survive config normalization", () => {
  const entry = { path: "clip", projectType: "motion" as const, motionProjectId: "clip" };
  const items = buildWorkspaceInfos([
    { ...entry, hidden: true }, { ...entry, workspaceType: "remote" }, { ...entry, motionProjectId: " " },
    { ...entry, projectType: "game", gameProjectId: "game" },
  ], tmpdir());
  for (const item of items) expect(item).not.toHaveProperty("motionProjectId");
  expect(items[3]?.projectType).toBe("game");
});
