import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, link, lstat, mkdtemp, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

type Analysis = { totalFrames: number; aspectRatio: "16:9" | "9:16" | "1:1"; cuts: number[]; thumbnails: string[] };
export type ReferenceMediaTools = Readonly<{ ffmpeg: string; ffprobe: string }>;

const toolDirs = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
const maxFrames = 18_000;
const maxCuts = 99; // The reference job cache allows at most 100 thumbnails.
const timeoutMs = 90_000;
const sampleSize = 48;
const sampleBytes = sampleSize * sampleSize * 3;
const timeline = "setpts=PTS-STARTPTS,fps=fps=30:start_time=0:round=near:eof_action=pass";
const limits = ["-v", "error", "-max_alloc", "134217728"];
const mov = ["-protocol_whitelist", "file", "-threads", "2", "-max_pixels", "16777216", "-max_streams", "8",
  "-probesize", "8388608", "-analyzeduration", "5000000", "-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0"];

async function localTool(name: "ffmpeg" | "ffprobe") {
  for (const dir of toolDirs) {
    const path = join(dir, name);
    try {
      if (!(await lstat(path)).isDirectory()) {
        await access(path, constants.X_OK);
        return path;
      }
    } catch { /* Try the next fixed system location. */ }
  }
  throw new Error(`${name} unavailable`);
}

function distance(a: Buffer, b: Buffer) {
  if (a.equals(b)) return 0;
  let sum = 0;
  for (let i = 0; i < sampleBytes; i += 3) {
    sum += Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
  }
  return sum / (sampleSize * sampleSize * 255);
}

function mostlyWhite(frame: Buffer) {
  let bright = 0;
  for (let i = 0; i < sampleBytes; i += 3) {
    if (frame[i] >= 225 && frame[i + 1] >= 225 && frame[i + 2] >= 225) bright++;
  }
  return bright >= sampleSize * sampleSize * 0.9;
}

const cutFloor = 0.24;
const flashSpan = 6; // At 30 fps, require the scene to recover within 200 ms.

function isPeak(scores: number[], i: number) {
  return scores[i] >= cutFloor && scores[i] >= 1.8 * Math.max(scores[i - 1], scores[i + 1] ?? 0);
}

// Compare the spatial arrangement of brightness, not just the absolute color
// delta. Averaging 4x4 cells removes fine texture; correlation ignores uniform
// exposure changes. Flat images have no reliable structure to compare.
function layout(frame: Buffer) {
  const side = sampleSize / 4;
  const values = new Float32Array(side * side);
  let mean = 0;
  for (let y = 0; y < sampleSize; y++) {
    for (let x = 0; x < sampleSize; x++) {
      const i = (y * sampleSize + x) * 3;
      const light = (2 * frame[i] + 5 * frame[i + 1] + frame[i + 2]) / 128;
      values[(y >> 2) * side + (x >> 2)] += light;
      mean += light;
    }
  }
  mean /= values.length;
  let energy = 0;
  for (let i = 0; i < values.length; i++) {
    values[i] -= mean;
    energy += values[i] ** 2;
  }
  if (energy < values.length * 8 ** 2) return undefined;
  const norm = Math.sqrt(energy);
  for (let i = 0; i < values.length; i++) values[i] /= norm;
  return values;
}

function layoutDistance(a: Float32Array | undefined, b: Float32Array | undefined) {
  if (!a || !b) return 0;
  let correlation = 0;
  for (let i = 0; i < a.length; i++) correlation += a[i] * b[i];
  return Math.max(0, 1 - correlation);
}

// A flash can be local or colored. Require both recovery of the image and a
// positive light excursion in the same pixels, not just a large frame delta.
function isLightPulse(before: Buffer, peak: Buffer, after: Buffer) {
  let rise = 0, fall = 0;
  for (let i = 0; i < sampleBytes; i += 3) {
    const luminance = (f: Buffer) => (2 * f[i] + 5 * f[i + 1] + f[i + 2]) / 8;
    const base = Math.max(luminance(before), luminance(after));
    const value = luminance(peak);
    rise += Math.max(0, value - base);
    fall += Math.max(0, Math.min(luminance(before), luminance(after)) - value);
  }
  return rise >= 2 * fall && rise >= sampleSize * sampleSize * 255 * (cutFloor / 4);
}

// A balanced expression keeps even worst-case selections small enough for argv and cheap per frame.
function selectFrames(frames: number[], start = 0, end = frames.length): string {
  if (end - start === 1) return `eq(n,${frames[start]})`;
  const mid = (start + end) >>> 1;
  return `if(lt(n,${frames[mid]}),${selectFrames(frames, start, mid)},${selectFrames(frames, mid, end)})`;
}

function displayGeometry(data: Buffer) {
  const { streams } = JSON.parse(data.toString("utf8")) as { streams?: Array<{
    width?: number; height?: number; sample_aspect_ratio?: string; side_data_list?: Array<{ rotation?: number }>;
  }> };
  const video = streams?.[0];
  if (!video?.width || !video.height || video.width <= 0 || video.height <= 0) throw new Error("No reference video stream");
  const [num, den] = (video.sample_aspect_ratio ?? "").split(":").map(Number);
  const sar = num > 0 && den > 0 ? num / den : 1;
  const angle = (video.side_data_list?.find(side => Number.isFinite(side.rotation))?.rotation ?? 0) * Math.PI / 180;
  const sin = Math.abs(Math.sin(angle)), cos = Math.abs(Math.cos(angle));
  const w = video.width * sar, h = video.height;
  const ratio = (w * cos + h * sin) / (h * cos + w * sin);
  const shapes = [["16:9", 16 / 9], ["9:16", 9 / 16], ["1:1", 1]] as const;
  const [aspectRatio] = shapes.reduce((best, shape) =>
    Math.abs(Math.log(ratio / shape[1])) < Math.abs(Math.log(ratio / best[1])) ? shape : best);
  const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));
  return { aspectRatio, width: even(256 * Math.min(1, ratio)), height: even(256 * Math.min(1, 1 / ratio)) };
}

/** Analyze a cached local MP4. Tools come only from the in-process host; null disables analysis. */
export async function analyzeReference(file: string, dir: string, signal: AbortSignal, tools?: ReferenceMediaTools | null): Promise<Analysis> {
  const deadline = performance.now() + timeoutMs;
  const timeout = new Error("Reference analysis timed out");
  const check = () => {
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw timeout;
  };
  function run(tool: string, args: string[], stage: string, cwd: string, onData: (chunk: Buffer) => void = () => {}) {
    check();
    return new Promise<void>((accept, reject) => {
      const child = spawn(tool, args, { cwd, env: {}, shell: false, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      let failure: { reason: unknown } | undefined;
      const stop = (reason: unknown) => {
        if (failure) return;
        failure = { reason };
        child.kill("SIGKILL");
      };
      const abort = () => stop(signal.reason);
      const timer = setTimeout(() => stop(timeout), Math.max(0, Math.ceil(deadline - performance.now())));
      signal.addEventListener("abort", abort, { once: true });
      child.on("error", () => stop(new Error(`${stage} failed`)));
      child.stdout.on("error", () => stop(new Error(`${stage} failed`)));
      child.stdout.on("data", (chunk: Buffer) => {
        if (failure) return;
        try { check(); onData(chunk); } catch (error) { stop(error); }
      });
      // Wait for the child and its pipes to close before rejecting or deleting its working files.
      child.once("close", code => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        try {
          if (failure) throw failure.reason;
          check();
          if (code !== 0) throw new Error(`${stage} failed`);
          accept();
        } catch (error) { reject(error); }
      });
      if (signal.aborted) abort();
    });
  }

  check();
  if (tools === null || (tools !== undefined && (!isAbsolute(tools.ffmpeg) || !isAbsolute(tools.ffprobe)))) {
    throw new Error("Trusted reference media tools unavailable");
  }
  file = resolve(file);
  dir = resolve(dir);
  const info = await lstat(file);
  if (!info.isFile() || info.size === 0) throw new Error("Expected a nonempty local MP4 file");
  const [ffmpeg, ffprobe] = tools === undefined
    ? await Promise.all([localTool("ffmpeg"), localTool("ffprobe")])
    : [tools.ffmpeg, tools.ffprobe];
  const probe: Buffer[] = [];
  let probeBytes = 0;
  await run(ffprobe, [...limits, ...mov, "-select_streams", "V:0", "-show_entries",
    "stream=width,height,sample_aspect_ratio:stream_side_data=rotation", "-of", "json", "-i", file],
  "Reference MP4 probe", dir, chunk => {
    probeBytes += chunk.length;
    if (probeBytes > 65536) throw new Error("Reference probe output too large");
    probe.push(chunk);
  });
  const { aspectRatio, width, height } = displayGeometry(Buffer.concat(probe));

  // Both passes use the same presented video stream (no attached cover art) and frame grid.
  const decode = ["-nostdin", "-n", ...limits, "-xerror", "-filter_threads", "2",
    "-err_detect", "explode", "-reinit_filter", "0", ...mov, "-i", file, "-map", "0:V:0", "-an", "-sn", "-dn"];
  const scores: number[] = [];
  const flashEdges = new Set<number>();
  const layoutEdges = new Set<number>();
  const history = Array.from({ length: 2 * flashSpan + 1 }, () => Buffer.alloc(sampleBytes));
  const layouts = Array<Float32Array | undefined>(history.length);
  const at = (i: number) => history[i % history.length];
  const layoutChange = (a: number, b: number) => layoutDistance(layouts[a % history.length], layouts[b % history.length]);
  function reviewEdge(edge: number, end: number) {
    if (edge < 1) return;
    const step = layoutChange(edge - 1, edge);
    // Require the new layout to persist, and both sides to be more coherent
    // than the boundary to avoid treating steady movement as a cut.
    const structural = edge >= 3 && edge + 3 <= end && scores[edge] >= 0.05 && step >= 0.25 &&
      step >= 3 * Math.max(layoutChange(edge - 2, edge - 1), layoutChange(edge, edge + 1),
        layoutChange(edge - 3, edge - 1), layoutChange(edge, edge + 3)) &&
      layoutChange(edge - 3, edge + 3) >= step / 2;
    if (structural) layoutEdges.add(edge);
    if (!structural && !isPeak(scores, edge)) return;
    for (let start = Math.max(0, edge - flashSpan); start < edge; start++) {
      for (let stop = Math.max(edge, start + 2); stop <= Math.min(end, start + flashSpan); stop++) {
        if (distance(at(start), at(stop)) > Math.max(scores[edge] / 2, structural ? 0.05 : 0)) continue;
        for (let peak = start + 1; peak < stop; peak++) {
          if (isLightPulse(at(start), at(peak), at(stop))) {
            flashEdges.add(edge);
            return;
          }
        }
      }
    }
  }
  let frame = Buffer.alloc(sampleBytes), previous = Buffer.alloc(sampleBytes), used = 0;
  let whiteStart = -1, beforeFlash: Buffer | undefined;
  await run(ffmpeg, [...decode, "-vf", `${timeline},scale=${sampleSize}:${sampleSize}:flags=area,format=rgb24`,
    "-fps_mode", "passthrough", "-frames:v", String(maxFrames + 1), "-c:v", "rawvideo", "-threads", "1", "-f", "rawvideo", "pipe:1"],
  "Reference MP4 decode", dir, chunk => {
    for (let offset = 0; offset < chunk.length;) {
      const bytes = Math.min(sampleBytes - used, chunk.length - offset);
      chunk.copy(frame, used, offset, offset + bytes);
      used += bytes;
      offset += bytes;
      if (used < sampleBytes) continue;
      const i = scores.length;
      if (i === maxFrames) throw new Error(`Reference exceeds ${maxFrames} display frames`);
      frame.copy(at(i));
      layouts[i % history.length] = layout(frame);
      scores.push(i === 0 ? 0 : distance(previous, frame));
      if (mostlyWhite(frame)) {
        if (whiteStart < 0) {
          whiteStart = i;
          if (i > 0) beforeFlash = Buffer.from(previous);
        }
      } else if (whiteStart >= 0) {
        // Bridge 1–3 white frames. A real change across the flash remains a single cut.
        if (i - whiteStart <= 3) {
          scores.fill(0, whiteStart, i);
          scores[i] = beforeFlash ? distance(beforeFlash, frame) : 0;
        }
        whiteStart = -1;
        beforeFlash = undefined;
      }
      reviewEdge(i - flashSpan, i);
      [frame, previous] = [previous, frame];
      used = 0;
    }
  });
  const totalFrames = scores.length;
  if (!totalFrames || used) throw new Error("No complete reference display frames");
  if (whiteStart >= 0 && totalFrames - whiteStart <= 3) scores.fill(0, whiteStart);
  for (let i = Math.max(1, totalFrames - flashSpan); i < totalFrames; i++) reviewEdge(i, totalFrames - 1);
  const cuts: number[] = [];
  for (let i = 1; i < totalFrames; i++) {
    // Require an abrupt peak rather than a sustained change such as a dissolve or camera move.
    if (flashEdges.has(i) || (!isPeak(scores, i) && !layoutEdges.has(i))) continue;
    const last = cuts.at(-1);
    if (last !== undefined && i - last < 6) {
      if (scores[i] > scores[last]) cuts[cuts.length - 1] = i;
    } else cuts.push(i);
  }
  if (cuts.length > maxCuts) {
    const strongest = cuts.sort((a, b) => scores[b] - scores[a] || a - b).slice(0, maxCuts);
    cuts.splice(0, cuts.length, ...strongest.sort((a, b) => a - b));
  }
  const bounds = [0, ...cuts, totalFrames];
  const representatives = bounds.slice(0, -1).map((start, i) => Math.floor((start + bounds[i + 1] - 1) / 2));

  check();
  const scratch = await mkdtemp(join(dir, ".reference-"));
  const thumbnails: string[] = [];
  const prefix = `reference-${randomUUID()}`;
  try {
    await run(ffmpeg, [...decode, "-vf", `${timeline},select='${selectFrames(representatives)}',scale=${width}:${height}:flags=area,setsar=1`,
      "-fps_mode", "passthrough", "-frames:v", String(representatives.length), "-c:v", "mjpeg", "-threads", "1",
      "-q:v", "4", "-f", "image2", "shot-%05d.jpg"], "Reference thumbnail encoding", scratch);
    for (let i = 0; i < representatives.length; i++) {
      check();
      const index = String(i + 1).padStart(5, "0");
      const source = join(scratch, `shot-${index}.jpg`);
      const basename = `${prefix}-${index}.jpg`;
      if (!(await lstat(source)).size) throw new Error("Empty reference thumbnail");
      await link(source, join(dir, basename)); // Publish without overwriting any existing file.
      thumbnails.push(basename);
    }
    await rm(scratch, { recursive: true, force: true });
    check();
    return { totalFrames, aspectRatio, cuts, thumbnails };
  } catch (error) {
    await Promise.all([rm(scratch, { recursive: true, force: true }), ...thumbnails.map(name => rm(join(dir, name), { force: true }))]);
    throw error;
  }
}
