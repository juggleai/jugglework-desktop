import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { applyMotionEdit } from "./motion-edits.js";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cancelMotionExport, getMotionExport, listMotionOutputs, startMotionExport } from "./motion-export.js";

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "motion-test-"))); });
afterEach(() => { cancelMotionExport(root); rmSync(root, { recursive: true, force: true }); });
const project = () => ({ id: "../../x", revision: 7, fps: 24, scenes: [
  { id: "a", title: "中文", frames: 2 }, { id: "b", title: "测试 '%{pts};$(exit 1)\\", frames: 3 },
] });

test("reject invalid snapshots before starting", async () => {
  expect(getMotionExport(root)).toBeNull();
  expect(cancelMotionExport(root)).toBeNull();
  for (const axis of ["titleX", "titleY"]) {
    for (const value of [NaN, Infinity, -0.01, 1.01, null, "0.5"]) {
      const input = project();
      Object.assign(input.scenes[0], { [axis]: value });
      await expect(startMotionExport(root, input)).rejects.toThrow();
    }
  }
  for (const frames of [-1, 1.5, 18000, Infinity]) {
    const input = project();
    input.scenes[0].frames = frames;
    await expect(startMotionExport(root, input)).rejects.toThrow();
  }
  expect(readdirSync(root)).toEqual([]);
});

test.skipIf(process.platform === "win32")("reject linked roots and artifacts", async () => {
  const folder = join(root, "real");
  mkdirSync(folder);
  const link = join(root, "artifacts");
  symlinkSync(folder, link);
  await expect(startMotionExport(link, project())).rejects.toThrow();
  expect((await startMotionExport(root, project())).status).toBe("failed");
  expect(readdirSync(folder)).toEqual([]);
});

const name = (revision: number) => `motion-r${revision}-12345678-1234-4567-89ab-123456789abc.mp4`;

test("recover the latest 20 by modification time without job state", () => {
  expect(listMotionOutputs(root)).toEqual([]);
  const folder = join(root, "artifacts");
  mkdirSync(folder);
  for (let i = 1; i <= 22; i++) {
    const file = join(folder, name(i));
    writeFileSync(file, Buffer.alloc(i));
    utimesSync(file, 100, 100 - i);
  }
  expect(getMotionExport(root)).toBeNull();
  expect(listMotionOutputs(root)).toEqual(Array.from({ length: 20 }, (_, i) => ({
    path: `artifacts/${name(i + 1)}`, revision: i + 1, bytes: i + 1,
  })));
  rmSync(join(folder, name(1)));
  expect(listMotionOutputs(root).map(o => o.revision)).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));
});

test.skipIf(process.platform === "win32")("isolate projects and exclude links, directories and invalid names", () => {
  const other = join(root, "other");
  const folder = join(root, "artifacts");
  mkdirSync(join(other, "artifacts"), { recursive: true });
  mkdirSync(folder);
  const outside = join(other, "artifacts", name(1));
  writeFileSync(outside, "data");
  symlinkSync(outside, join(folder, name(2)));
  const source = join(other, "source");
  writeFileSync(source, "data");
  linkSync(source, join(folder, name(3)));
  mkdirSync(join(folder, name(4)));
  writeFileSync(join(folder, name(5)), "");
  for (const bad of [name(0), name(2 ** 53), name(6) + ".tmp", "motion-r1-x.mp4"]) writeFileSync(join(folder, bad), "data");
  expect(listMotionOutputs(other)).toEqual([{ path: `artifacts/${name(1)}`, revision: 1, bytes: 4 }]);
  expect(listMotionOutputs(root)).toEqual([]);
  expect(listMotionOutputs(`${root}/artifacts/../other`)).toEqual([]);
  renameSync(folder, join(root, "old"));
  symlinkSync(join(other, "artifacts"), folder);
  expect(listMotionOutputs(root)).toEqual([]);
});

async function finished() {
  const end = Date.now() + 12000;
  let job = getMotionExport(root)!;
  while (job.status === "running" && Date.now() < end) {
    await Bun.sleep(10);
    const next = getMotionExport(root)!;
    expect(next.progress).toBeGreaterThanOrEqual(job.progress);
    job = next;
  }
  return job;
}

const integration = test.skipIf(process.platform !== "darwin" || !existsSync("/opt/homebrew/bin/ffmpeg"));
const ff = (...args: string[]) => execFileSync("/opt/homebrew/bin/ffmpeg", ["-nostdin", "-v", "error", ...args], { timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
async function render(input: Parameters<typeof startMotionExport>[1]) {
  await startMotionExport(root, input);
  const job = await finished();
  expect(job.status).toBe("completed");
  return join(root, job.path!);
}

integration("HTML cuts stay editable and render once at final export even when split", async () => {
  const input = project();
  writeFileSync(join(root, "motion.json"), JSON.stringify(input));
  const composition = { kind: "html" as const, projectId: randomUUID(), workspaceId: "ws", sessionId: "s",
    turnId: "t", revision: 1, sha256: "c".repeat(64) };
  const apply = (edit: unknown) => applyMotionEdit(root, input.id, edit);
  const command = { sceneId: "b", revision: 7, composition, duration: 1, append: false };
  await expect(apply({ ...command, media: "assets/test.mp4" })).rejects.toThrow();
  const linked = await apply(command);
  expect(linked.scenes[1]?.media).toBeUndefined();
  expect(existsSync(join(root, "assets"))).toBe(false);
  const split = await apply({ revision: 8, sceneId: "b", operation: "split", atFrame: 1 });
  expect(split.scenes[2]).toMatchObject({ composition, mediaOffsetFrames: 1 });
  await expect(startMotionExport(root, split)).rejects.toThrow();
  let calls = 0;
  await startMotionExport(root, split, undefined, async clip => {
    expect(clip).toEqual(composition);
    calls++;
    return ff("-f", "lavfi", "-i", "color=c=blue:s=320x180:r=24", "-frames:v", "24", "-c:v", "libx264",
      "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1");
  });
  expect((await finished()).status).toBe("completed");
  expect(calls).toBe(1);
  expect(split.scenes[1]?.media).toBeUndefined();
  await apply({ revision: 9, undo: true });
  expect((await apply({ revision: 10, undo: true })).scenes).toEqual(input.scenes);
});

integration("reference timings survive animation replacement, split, mixed export and undo", async () => {
  const input = project();
  writeFileSync(join(root, "motion.json"), JSON.stringify(input));
  mkdirSync(join(root, "assets"));
  const media = "assets/intro.mp4";
  ff("-f", "lavfi", "-i", "color=c=black:s=320x180:r=24", "-frames:v", "24", "-c:v", "libx264", join(root, media));
  const sha256 = createHash("sha256").update(readFileSync(join(root, media))).digest("hex");
  const composition = { projectId: randomUUID(), workspaceId: "ws", sessionId: "s", turnId: "t", revision: 1, sha256 };
  const command = { sceneId: "b", revision: 7, composition, media, duration: 1, append: false };
  const apply = (edit: unknown) => applyMotionEdit(root, input.id, edit);
  await expect(apply({ ...command, composition: { ...composition, sha256: "0".repeat(64) } })).rejects.toThrow();
  const updated = await apply(command);
  expect(updated.scenes[1]).toMatchObject({ frames: 3, composition, media });
  const split = await apply({ revision: 8, sceneId: "b", operation: "split", atFrame: 1 });
  expect(split.scenes[2]).toMatchObject({ composition, mediaOffsetFrames: 1 });
  const output = await render(split);
  const pixels = ff("-i", output, "-vf", "scale=160:90", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1");
  expect(pixels.length).toBe(5 * 160 * 90);
  expect(pixels.subarray(2 * 160 * 90).every(n => n < 40)).toBe(true);
  await expect(render({ ...split, scenes: split.scenes.map(scene => scene.composition
    ? { ...scene, composition: { ...composition, sha256: "0".repeat(64) } } : scene) })).rejects.toThrow();
  await apply({ revision: 9, undo: true });
  expect((await apply({ revision: 10, undo: true })).scenes).toEqual(input.scenes);
  const appended = await apply({ ...command, revision: 11, append: true });
  expect(appended.scenes[2]).toMatchObject({ composition, frames: 24 });
  expect((await apply({ revision: 12, undo: true })).scenes).toEqual(input.scenes);
  const inserted = await apply({ ...command, sceneId: input.scenes[0]!.id, revision: 13, append: true, insertAfter: true });
  expect(inserted.scenes[1]).toMatchObject({ composition, frames: 24 });
  expect(inserted.scenes[2]).toEqual(input.scenes[1]);
  expect((await apply({ revision: 14, undo: true })).scenes).toEqual(input.scenes);
});

const layer = { id: "badge", text: "HH", x: 0.25, y: 0.25, font: "mono" as const, size: 96, color: "#00ff00" };

const picture = { id: "base", path: "assets/red.png", kind: "image" as const, x: 0.5, y: 0.5, width: 0.5, opacity: 1, aboveText: false };

test("reject invalid picture stacks and unsafe references", async () => {
  for (const images of [
    Array.from({ length: 9 }, (_, i) => ({ ...picture, id: String(i) })), [picture, picture],
    ...[{ path: "assets/../bad.png" }, { path: "assets/movie.mp4" }, { path: "https://invalid/a.jpg" },
      { kind: "other" }, { aboveText: 1 }, { x: NaN }, { y: -1 }, { opacity: 1.1 }, { width: 0.019 },
      { width: 1.01 }].map(change => [{ ...picture, ...change }]),
  ]) {
    const input = project();
    Object.assign(input.scenes[0], { images });
    await expect(startMotionExport(root, input)).rejects.toThrow();
  }
  expect(readdirSync(root)).toEqual([]);
});

integration("decode eight picture layers: order, alpha, clipping, aspect, snapshot and fade", async () => {
  const dir = join(root, "assets");
  mkdirSync(dir);
  for (const [file, color] of [["red.png", "red"], ["blue.jpg", "blue"], ["alpha.png", "white@0.5"]]) {
    ff("-f", "lavfi", "-i", `color=${color}:s=200x100,format=rgba`, "-frames:v", "1", join(dir, file));
  }
  const blue = { ...picture, path: "assets/blue.jpg", kind: "logo" as const };
  const images = [
    { ...blue, id: "under" },
    { ...picture, id: "front", aboveText: true, width: 0.2 },
    picture,
    { ...blue, id: "top", aboveText: true, width: 0.2 },
    { ...picture, id: "corner", x: 0, y: 0, width: 0.4 },
    { ...picture, id: "alpha", path: "assets/alpha.png", kind: "watermark" as const, x: 0.8, y: 0.8, width: 0.2, opacity: 0.5 },
    { ...picture, id: "hidden", width: 1, opacity: 0, aboveText: true },
    { ...blue, id: "edge", width: 0.02, x: 1, y: 1 },
  ];
  const scene = { id: "a", title: "HH", titleSize: 96, frames: 5, images, transition: "fade" as const,
    layers: [{ ...layer, x: 0.5, y: 0.5 }] };
  await startMotionExport(root, { id: "pictures", revision: 1, fps: 8, aspectRatio: "1:1", scenes: [
    scene, { ...scene, id: "b", images: [picture], frames: 1 },
  ] });
  images[3].path = "assets/missing.png";
  images.reverse();
  const job = await finished();
  expect(job.status).toBe("completed");
  const rgb = ff("-i", join(root, job.path!), "-vf", "scale=360:360", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
  expect(rgb.length).toBe(6 * 360 * 360 * 3);
  const pixel = (x: number, y: number, frame = 2) => {
    const i = ((frame * 360 + y) * 360 + x) * 3;
    return [...rgb.subarray(i, i+3)];
  };
  expect(pixel(110, 180)[0]).toBeGreaterThan(220);
  expect(pixel(110, 125)[0]).toBeLessThan(20);
  expect(pixel(65, 30)[0]).toBeGreaterThan(220);
  expect(pixel(80, 30)[0]).toBeLessThan(20);
  expect(Math.abs(pixel(288, 288)[0] - 64)).toBeLessThan(12);
  expect(pixel(180, 180, 0)[2] + pixel(180, 180, 4)[2]).toBeLessThan(15);
  expect(Math.abs(pixel(180, 180, 1)[2] - 128)).toBeLessThan(15);
  const centerGreen = (frame: number) => {
    let hits = 0;
    for (let y = 165; y < 195; y++) for (let x = 150; x < 210; x++) if (pixel(x, y, frame)[1] > 150) hits++;
    return hits;
  };
  expect(centerGreen(2)).toBe(0);
  expect(centerGreen(5)).toBeGreaterThan(100);
}, 20000);

for (const [aspectRatio, resolution, width, height] of [
  ["16:9", 720, 1280, 720], ["16:9", 1080, 1920, 1080],
  ["9:16", 720, 720, 1280], ["9:16", 1080, 1080, 1920],
  ["1:1", 720, 720, 720], ["1:1", 1080, 1080, 1080],
] as const) {
  integration(`decode native ${width}x${height} cover and text`, async () => {
    mkdirSync(join(root, "assets"));
    ff("-f", "lavfi", "-i", "color=red:s=640x180,drawbox=x=160:y=0:w=320:h=180:c=black:t=fill", "-frames:v", "1", join(root, "assets", "wide.png"));
    const input: Parameters<typeof startMotionExport>[1] = { ...project(), aspectRatio, resolution, scenes: [{
      id: "s", frames: 1, title: "HH", titleFont: "mono", titleX: 0.75, titleY: 0.75,
      media: "assets/wide.png", layers: [layer],
    }] };
    await startMotionExport(root, input);
    input.aspectRatio = "16:9";
    input.resolution = 720;
    const job = await finished();
    expect(job.status).toBe("completed");
    // PPM retains the actual decoded width/height; no resize or probe dependency.
    const frame = ff("-i", join(root, job.path!), "-frames:v", "1", "-c:v", "ppm", "-f", "image2pipe", "pipe:1");
    const header = `P6\n${width} ${height}\n255\n`;
    expect(frame.toString("ascii", 0, header.length)).toBe(header);
    const rgb = frame.subarray(header.length);
    expect(rgb.length).toBe(width * height * 3);
    expect(rgb[3 * (width * height / 2 + 24)]).toBeLessThan(30);
    function inkHeight(position: number, channel: number) {
      let rows = 0;
      for (let y = height * position - 100; y < height * position + 100; y++) {
        for (let x = width * position - 100; x < width * position + 100; x++) {
          if (rgb[3 * (width * y + x) + channel] > 150) { rows++; break; }
        }
      }
      return rows * 720 / resolution;
    }
    expect(Math.abs(inkHeight(0.75, 0) - 47)).toBeLessThan(4);
    expect(Math.abs(inkHeight(0.25, 1) - 70)).toBeLessThan(4);
  }, 20000);
}

test("reject malformed styles, layers and fractional media offsets", async () => {
  for (const patch of [
    { titleSize: 11 }, { titleSize: 145 }, { titleSize: 15.5 }, { titleColor: "#ffff00;movie=x" },
    { titleFont: "../../font" }, { mediaOffsetFrames: -1 }, { mediaOffsetFrames: 1.5 },
    { layers: Array.from({ length: 8 }, (_, i) => ({ ...layer, id: String(i) })) },
    ...[{ x: -1 }, { y: 1.1 }, { size: 200 }, { font: "constructor" }, { color: "red" },
      { text: "" }, { text: "A".repeat(97) }].map(change => ({ layers: [{ ...layer, ...change }] })),
  ]) {
    const input = project();
    Object.assign(input.scenes[0], patch);
    await expect(startMotionExport(root, input)).rejects.toThrow();
  }
  expect(readdirSync(root)).toEqual([]);
});

integration("decode static layer order, placement, snapshot, title size and full-frame fade", async () => {
  const layers = [{ ...layer, id: "lower", color: "#ff0000" }, { ...layer }];
  const title = { title: "HH", titleFont: "serif" as const, titleColor: "#0000FF", titleSize: 112 };
  await startMotionExport(root, { id: "styles", revision: 4, fps: 8, scenes: [
    { ...title, id: "a", frames: 6, animation: "rise", layers },
    { ...title, id: "b", frames: 5, titleSize: 56, transition: "fade", layers },
    { ...title, id: "c", frames: 1, titleFont: "mono", titleSize: 96, titleX: 0.25, titleY: 0.25, layers },
  ] });
  layers[1].color = "#ff0000";
  layers.reverse();
  const job = await finished();
  expect(job.status).toBe("completed");
  const pixels = ff("-i", join(root, job.path!), "-vf", "scale=320:180", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
  const stride = 320 * 180 * 3;
  expect(pixels.length).toBe(12 * stride);
  function count(frame: number, channel: number, cx = 80, cy = 45) {
    let hits = 0;
    for (let y = cy - 20; y < cy + 20; y++) for (let x = cx - 30; x < cx + 30; x++) {
      if (pixels[frame * stride + (320*y + x)*3 + channel] > 150) hits++;
    }
    return hits;
  }
  expect(count(0, 1)).toBeGreaterThan(80);
  expect(count(0, 0)).toBeLessThan(10);
  expect(count(5, 1)).toBeGreaterThan(80);
  expect(count(0, 2, 160, 90)).toBe(0);
  expect(count(8, 2, 160, 90)).toBeGreaterThan(10);
  expect(count(5, 2, 160, 90)).toBeGreaterThan(count(8, 2, 160, 90) * 2);
  expect(count(6, 1) + count(10, 1)).toBe(0);
  expect(count(8, 1)).toBeGreaterThan(80);
  expect(count(11, 2)).toBeLessThan(10);
  expect(count(11, 1)).toBeGreaterThan(80);
}, 20000);

integration("split across loops at project fps preserves the unsplit frame sequence", async () => {
  mkdirSync(join(root, "assets"));
  ff("-f", "lavfi", "-i", "color=red:s=160x90:r=4:d=0.5,drawbox=c=blue:t=fill:enable='eq(n,1)'", "-c:v", "libx264", join(root, "assets", "cycle.mp4"));
  const clip = { title: "test", media: "assets/cycle.mp4", layers: [layer] };
  const file = await render({ id: "split", revision: 1, fps: 8, scenes: [
    { ...clip, id: "whole", frames: 12 }, { ...clip, id: "left", frames: 7 },
    { ...clip, id: "right", frames: 5, mediaOffsetFrames: 7 },
  ] });
  const pixels = ff("-i", file, "-vf", "scale=16:10", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
  expect(pixels.length).toBe(24 * 480);
  const colors = Array.from({ length: 24 }, (_, i) => pixels[i*480] > 160 ? "r" : "b").join("");
  expect(colors).toBe("rrbb".repeat(6));
}, 20000);

integration("decode rise, fade, short shots and both fade-to-black edges", async () => {
  const dir = join(root, "assets");
  mkdirSync(dir);
  ff("-f", "lavfi", "-i", "color=red:s=320x90,drawbox=x=80:y=0:w=160:h=90:c=gray:t=fill", "-frames:v", "1", join(dir, "宽图.png"));
  const file = await render({ id: "dynamic", revision: 2, fps: 8, scenes: [
    { id: "a", title: "中文", frames: 6, animation: "rise", titleX: 0.75, titleY: 0.25 },
    { id: "b", title: "中文", frames: 6, animation: "fade" },
    { id: "c", title: "中文", frames: 5, transition: "fade", media: "assets/宽图.png" },
    { id: "d", title: "中文", frames: 1, transition: "fade", animation: "rise" },
  ] });
  const frames = ff("-i", file, "-vf", "scale=320:180", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1");
  const size = 320 * 180;
  expect(frames.length).toBe(18 * size);
  function text(i: number) {
    let sum = 0, x = 0, y = 0;
    frames.subarray(i * size, (i+1) * size).forEach((v, j) => {
      if (v > 20) { sum += v; x += v * (j % 320); y += v * Math.floor(j / 320); }
    });
    return { sum, x: x / sum, y: y / sum };
  }
  expect(Math.abs(text(10).x - 160)).toBeLessThan(2);
  expect(Math.abs(text(10).y - 90)).toBeLessThan(2);
  expect(text(0).sum).toBe(0);
  expect(text(2).sum / text(4).sum).toBeCloseTo(0.5, 1);
  expect(text(2).y - text(4).y).toBeCloseTo(7.5, 0);
  expect(text(2).x - text(4).x).toBeCloseTo(0, 0);
  expect(text(4).x - text(10).x).toBeCloseTo(80, 0);
  expect(text(4).y - text(10).y).toBeCloseTo(-45, 0);
  expect(text(8).y).toBeCloseTo(text(10).y, 0);
  expect(text(8).sum / text(10).sum).toBeCloseTo(0.5, 1);
  expect(text(17).sum).toBeGreaterThan(1000);
  for (const [i, expected] of [0, 64, 128, 64, 0].entries()) {
    expect(Math.abs(frames[(12+i)*size+20] - expected)).toBeLessThan(6);
  }
}, 20000);

integration("decode video loop and restart, mute original track, loop and trim AAC", async () => {
  const dir = join(root, "assets");
  mkdirSync(dir);
  ff("-f", "lavfi", "-i", "color=red:s=160x90:r=8:d=0.25,drawbox=c=blue:t=fill:enable='eq(n,1)'", "-f", "lavfi", "-i", "sine=f=990:d=0.25", "-c:v", "libx264", "-c:a", "aac", join(dir, "clip.mp4"));
  ff("-f", "lavfi", "-i", "sine=f=440:r=48000:d=0.1", join(dir, "tone.wav"));
  const scene = { id: "a", title: "中文", frames: 5, media: "assets/clip.mp4" };
  const input = { id: "m", revision: 3, fps: 8, scenes: [scene, { ...scene, id: "b", frames: 3 }] };
  const file = await render({ ...input, audio: "assets/tone.wav" });
  const pixels = ff("-i", file, "-vf", "scale=16:10", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
  expect(pixels.length).toBe(8 * 480);
  expect(Array.from({length: 8}, (_, i) => pixels[480*i] > 160 ? "r" : "b").join("")).toBe("rbrbrrbr");
  const pcm = ff("-i", file, "-map", "0:a", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1");
  expect(Math.abs(pcm.length / 2 - 48000)).toBeLessThan(1024);
  const peak = (b: Buffer) => {
    let max = 0;
    for (let i=0; i<b.length; i+=2) max = Math.max(max, Math.abs(b.readInt16LE(i)));
    return max;
  };
  const level = peak(pcm.subarray(81000, 89000));
  expect(level).toBeGreaterThan(1200);
  expect(level).toBeLessThan(2300);
  const silent = await render({ ...input, scenes: [scene] });
  expect(readFileSync(silent).includes("mp4a")).toBe(false);
}, 30000);

integration("JPEG, MP3 and M4A snapshots, AAC gain and sample trim", async () => {
  const dir = join(root, "assets");
  mkdirSync(dir);
  ff("-f", "lavfi", "-i", "color=green:s=90x160", "-frames:v", "1", join(dir, "still.jpeg"));
  for (const [volume, ext] of [[0, "mp3"], [1, "m4a"]] as const) {
    ff("-f", "lavfi", "-i", "sine=f=440:r=48000:d=1", join(dir, `tone.${ext}`));
    const input = { ...project(), volume, audio: `assets/tone.${ext}`, scenes: [{ id: "a", frames: 6, title: "A", media: "assets/still.jpeg" }] };
    const file = await render(input);
    expect(readFileSync(file).includes("mp4a")).toBe(true);
    const pixels = ff("-i", file, "-vf", "scale=16:10", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
    expect(pixels[1]).toBeGreaterThan(100);
    const pcm = ff("-i", file, "-map", "0:a", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1");
    expect(Math.abs(pcm.length / 2 - 12000)).toBeLessThan(1024);
    expect(pcm.some(x => x !== 0)).toBe(volume > 0);
  }
}, 30000);

test("reject invalid gains and references before rendering", async () => {
  for (const volume of [NaN, Infinity, -0.01, 1.01]) {
    await expect(startMotionExport(root, { ...project(), volume })).rejects.toThrow();
  }
  for (const media of ["https://example.invalid/x.png", "assets/../x.jpg", "assets/x.wav", "assets/x\\a.mp4"]) {
    await expect(startMotionExport(root, { ...project(), scenes: [{ ...project().scenes[0], media }] })).rejects.toThrow();
  }
  expect(readdirSync(root)).toEqual([]);
});
integration("cancel, restart, snapshot exact frames and preserve earlier versions", async () => {
  const input = project();
  const first = await startMotionExport(root, input);
  first.status = "completed";
  await expect(startMotionExport(root, input)).rejects.toThrow("already running");
  expect(cancelMotionExport(root)?.status).toBe("cancelled");
  expect(listMotionOutputs(root)).toEqual([]);
  await startMotionExport(root, input);
  input.revision++;
  input.scenes[0].frames = 30;
  const job = await finished();
  expect(job).toMatchObject({ status: "completed", revision: 7, progress: 1 });
  expect(job.path).toMatch(/^artifacts\/motion-r7-[\da-f-]+\.mp4$/);
  const path = join(root, job.path!);
  const saved = readFileSync(path);
  const recovered = execFileSync(process.execPath, ["-e", `
    import { listMotionOutputs } from "./motion-export.ts";
    console.log(JSON.stringify(listMotionOutputs(process.argv[1])));
  `, root], { cwd: import.meta.dir, encoding: "utf8" });
  expect(JSON.parse(recovered)).toEqual([{ path: job.path, revision: 7, bytes: saved.length }]);
  const pixels = execFileSync("/opt/homebrew/bin/ffmpeg", ["-v", "error", "-i", path, "-vf", "scale=160:90", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"]);
  const size = 160 * 90;
  expect(pixels.length).toBe(5 * size);
  const bright = (i: number) => pixels.subarray(i * size, (i+1) * size).filter(x => x > 90).length;
  expect(bright(0)).toBeGreaterThan(5);
  expect(bright(2)).toBeGreaterThan(bright(1) * 2);
  await startMotionExport(root, project());
  expect((await finished()).status).toBe("completed");
  expect(readFileSync(path)).toEqual(saved);
  expect(readdirSync(join(root, "artifacts"))).toHaveLength(2);
  expect(listMotionOutputs(root)).toHaveLength(2);
}, 30000);

integration("refuse directory swap during encoding", async () => {
  await startMotionExport(root, project());
  const target = join(root, "artifacts");
  const old = join(root, "old");
  renameSync(target, old);
  symlinkSync(old, target);
  expect((await finished()).status).toBe("failed");
  expect(readdirSync(old)).toEqual([]);
}, 15000);
