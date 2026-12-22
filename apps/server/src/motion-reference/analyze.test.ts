import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { analyzeReference } from "./analyze.js";

function tool(name: string) {
  return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(dir => join(dir, name)).find(path => {
    try { accessSync(path, constants.X_OK); return true; } catch { return false; }
  });
}

const ffmpeg = tool("ffmpeg"), ffprobe = tool("ffprobe");
const integration = test.skipIf(!ffmpeg || !ffprobe);
let root: string, output: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "motion-reference-test-"));
  output = join(root, "shot output %d");
  await mkdir(output);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function ff(...args: string[]) {
  return execFileSync(ffmpeg!, ["-nostdin", "-v", "error", ...args], { timeout: 10_000, killSignal: "SIGKILL" });
}

function video(graph: string, ...args: string[]) {
  const file = join(root, "- source %.mp4");
  ff("-f", "lavfi", "-i", graph, "-c:v", "mpeg4", "-threads", "1", ...args, file);
  return file;
}

const hardCut = "color=red:s=160x90:r=30:d=1[a];color=blue:s=160x90:r=30:d=1[b];[a][b]concat=n=2:v=1:a=0";
const analyze = (file: string) => analyzeReference(file, output, new AbortController().signal);

async function thumbnails(names: string[]) {
  expect((await readdir(output)).sort()).toEqual([...names].sort());
  expect(new Set(names).size).toBe(names.length);
  for (const name of names) {
    expect(basename(name)).toBe(name);
    expect(name).toMatch(/^reference-[a-f0-9-]+-\d{5}\.jpg$/);
    const image = await readFile(join(output, name));
    expect(image.subarray(0, 2).toString("hex")).toBe("ffd8");
    expect(image.subarray(-2).toString("hex")).toBe("ffd9");
  }
}

integration("hard cut is the first frame of the next shot, with ordered JPEG thumbnails", async () => {
  const { cuts, totalFrames, aspectRatio, thumbnails: names } = await analyze(video(hardCut));
  expect({ cuts, totalFrames, aspectRatio }).toEqual({ cuts: [30], totalFrames: 60, aspectRatio: "16:9" });
  expect(names).toHaveLength(2);
  await thumbnails(names);
  const pixels = names.map(name => ff("-i", join(output, name), "-vf", "scale=1:1,format=rgb24", "-f", "rawvideo", "pipe:1"));
  expect(pixels[0][0]).toBeGreaterThan(200);
  expect(pixels[1][2]).toBeGreaterThan(200);
});

integration("no-cut square clip at 24 fps produces one thumbnail and a 30 fps frame count", async () => {
  const result = await analyze(video("color=green:s=96x96:r=24:d=1"));
  expect(result).toMatchObject({ cuts: [], totalFrames: 30, aspectRatio: "1:1" });
  expect(result.thumbnails).toHaveLength(1);
  await thumbnails(result.thumbnails);
});

integration("variable-rate samples preserve the cut's display time rather than its source frame index", async () => {
  const file = video(`${hardCut},select='if(lt(n,30),not(mod(n,3)),not(mod(n,2))+eq(n,59))'`, "-fps_mode", "vfr");
  const stored = execFileSync(ffprobe!, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames",
    "-of", "csv=p=0", file], { timeout: 10_000 }).toString().trim();
  expect(Number(stored)).toBe(26);
  const result = await analyze(file);
  expect(result).toMatchObject({ cuts: [30], totalFrames: 60 });
  expect(result.thumbnails).toHaveLength(2);
  await thumbnails(result.thumbnails);
});

integration("display rotation makes both the aspect classification and JPEG portrait", async () => {
  const file = video("testsrc2=s=160x90:r=30:d=1");
  const rotated = join(root, "rotated.mp4");
  ff("-display_rotation:v:0", "90", "-i", file, "-c", "copy", rotated);
  const result = await analyze(rotated);
  expect(result).toMatchObject({ cuts: [], totalFrames: 30, aspectRatio: "9:16" });
  expect(result.thumbnails).toHaveLength(1);
  await thumbnails(result.thumbnails);
  const size = execFileSync(ffprobe!, ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0",
    join(output, result.thumbnails[0])], { timeout: 10_000 }).toString().trim();
  expect(size).toBe("144,256");
});

integration("two white flash frames and a gradual fade do not create cuts", async () => {
  const result = await analyze(video("color=red:s=160x90:r=30:d=2,drawbox=c=white:t=fill:enable='between(n,15,16)',fade=t=out:s=30:n=25"));
  expect(result).toMatchObject({ cuts: [], totalFrames: 60 });
  expect(result.thumbnails).toHaveLength(1);
  await thumbnails(result.thumbnails);
});

integration("a localized colored flash is suppressed without changing the hard-cut boundary", async () => {
  const graph = "color=black:s=160x90:r=30:d=1,drawbox=x=0:y=0:w=90:h=72:c=yellow:t=fill:enable='between(n,15,17)'[a];" +
    "color=blue:s=160x90:r=30:d=1[b];[a][b]concat=n=2:v=1:a=0";
  expect(await analyze(video(graph))).toMatchObject({ cuts: [30], totalFrames: 60 });
});

integration("a bright new scene that does not recover remains a cut", async () => {
  const graph = "color=black:s=160x90:r=30:d=1[a];color=yellow:s=160x90:r=30:d=1[b];[a][b]concat=n=2:v=1:a=0";
  expect(await analyze(video(graph))).toMatchObject({ cuts: [30], totalFrames: 60 });
});

integration("finds a layout cut between shots with the same low-contrast palette", async () => {
  const base = "color=0x506050:s=160x96:r=30:d=1";
  const graph = `${base},drawbox=w=80:h=96:c=0x809080:t=fill[a];` +
    `${base},drawbox=w=160:h=48:c=0x809080:t=fill[b];[a][b]concat=n=2:v=1:a=0`;
  expect(await analyze(video(graph))).toMatchObject({ cuts: [30], totalFrames: 60 });
});

integration("rejects an empty file, a renamed non-MP4 and an audio-only MP4", async () => {
  const file = join(root, "invalid.mp4");
  await writeFile(file, "");
  await expect(analyze(file)).rejects.toThrow(/nonempty/);
  ff("-f", "lavfi", "-i", "color=red:s=96x96:d=1", "-c:v", "mpeg4", "-f", "matroska", "-y", file);
  await expect(analyze(file)).rejects.toThrow(/probe/);
  ff("-f", "lavfi", "-i", "anullsrc", "-t", "0.2", "-y", file);
  await expect(analyze(file)).rejects.toThrow(/No reference video stream/);
  expect(await readdir(output)).toEqual([]);
});

integration("accepts 18000 display frames and rejects frame 18001, regardless of encoded sample count", async () => {
  const over = video("color=red:s=16x16:r=1:d=601");
  await expect(analyze(over)).rejects.toThrow(/18000 display frames/);
  expect(await readdir(output)).toEqual([]);
  const exact = video("color=red:s=16x16:r=1:d=600", "-y");
  const result = await analyze(exact);
  expect(result).toMatchObject({ totalFrames: 18000, cuts: [] });
  expect(result.thumbnails).toHaveLength(1);
  await thumbnails(result.thumbnails);
}, 15_000);

test("pre-cancelled analysis preserves the abort reason without touching files", async () => {
  const reason = new Error("cancelled");
  await expect(analyzeReference(join(root, "absent.mp4"), output, AbortSignal.abort(reason))).rejects.toBe(reason);
  expect(await readdir(output)).toEqual([]);
});

test("explicitly unavailable or relative reference tools do not fall back", async () => {
  const file = join(root, "input.mp4");
  await writeFile(file, "not empty");
  for (const tools of [null, { ffmpeg: "ffmpeg", ffprobe: join(root, "ffprobe") },
    { ffmpeg: join(root, "ffmpeg"), ffprobe: "ffprobe" }]) {
    await expect(analyzeReference(file, output, new AbortController().signal, tools))
      .rejects.toThrow("Trusted reference media tools unavailable");
  }
  expect(await readdir(output)).toEqual([]);
});

integration("uses both host-supplied absolute executable paths without falling back on failure", async () => {
  const file = video("color=green:s=96x96:r=24:d=1");
  const missing = join(root, "missing-tool");
  const run = (tools: { ffmpeg: string; ffprobe: string }) => analyzeReference(file, output, new AbortController().signal, tools);
  await expect(run({ ffmpeg: ffmpeg!, ffprobe: missing })).rejects.toThrow("Reference MP4 probe failed");
  await expect(run({ ffmpeg: missing, ffprobe: ffprobe! })).rejects.toThrow("Reference MP4 decode failed");
  expect(await readdir(output)).toEqual([]);
  const result = await run({ ffmpeg: ffmpeg!, ffprobe: ffprobe! });
  expect(result).toMatchObject({ cuts: [], totalFrames: 30, aspectRatio: "1:1" });
  await thumbnails(result.thumbnails);
});

integration("in-flight cancellation rejects with the caller's reason and leaves no thumbnails", async () => {
  const file = video("color=red:s=160x90:r=1:d=600");
  const controller = new AbortController();
  const reason = new Error("cancelled in flight");
  const timer = setTimeout(() => controller.abort(reason), 50);
  try {
    await expect(analyzeReference(file, output, controller.signal)).rejects.toBe(reason);
    expect(await readdir(output)).toEqual([]);
  } finally {
    clearTimeout(timer);
  }
});
