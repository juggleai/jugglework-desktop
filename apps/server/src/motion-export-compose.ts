import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { titleCard, type CanvasSize, type Font, type TextRun } from "./motion-export-card.js";
import { readMotionAsset } from "./motion-assets.js";

type ImageLayer = {
  id: string; path: string; kind: "image" | "logo" | "watermark";
  x: number; y: number; width: number; opacity: number; aboveText: boolean;
};
type Clip = NonNullable<import("./motion-project.js").MotionProject["scenes"][number]["composition"]>;
export type RenderHtml = (clip: Clip, signal: AbortSignal) => Promise<Uint8Array>;
type Scene = {
  id: string; title: string; frames: number; media?: string; composition?: Clip;
  titleX?: number; titleY?: number;
  titleFont?: Font; titleSize?: number; titleColor?: string;
  layers?: Array<Required<TextRun> & { id: string }>;
  images?: ImageLayer[];
  mediaOffsetFrames?: number;
  animation?: "none" | "fade" | "rise"; transition?: "cut" | "fade";
};
export type Project = {
  id: string; revision: number; fps: number; scenes: Scene[]; audio?: string; volume?: number;
  aspectRatio?: "16:9" | "9:16" | "1:1"; resolution?: 720 | 1080;
};

function canvasSize({ aspectRatio = "16:9", resolution = 720 }: Project): CanvasSize {
  const long = resolution * 16 / 9;
  return {
    width: aspectRatio === "16:9" ? long : resolution,
    height: aspectRatio === "9:16" ? long : resolution,
    scale: resolution / 720,
  };
}
const MiB = 1024 * 1024;
const outputLimit = 128 * MiB;
const formats = new Map(Object.entries({ png: "png_pipe", jpg: "jpeg_pipe", jpeg: "jpeg_pipe", mp4: "mov", m4a: "mov", wav: "wav", mp3: "mp3" }));

function input(file: string, format: string, fps: number) {
  const image = format.endsWith("_pipe");
  return ["-protocol_whitelist", "file", "-threads", "2", "-max_pixels", "16777216", "-max_streams", "8",
    "-probesize", "8388608", "-analyzeduration", "5000000", "-f", format,
    ...(format === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    ...(image ? ["-framerate", String(fps)] : ["-stream_loop", "-1"]), "-i", file];
}

function graph(scene: Scene, fps: number, still: boolean, { width, height, scale }: CanvasSize) {
  const n = scene.frames;
  const a = scene.animation === "rise" || scene.animation === "fade" ? Math.min(Math.floor(fps / 2), n - 1) : 0;
  const d = scene.transition === "fade" ? Math.min(Math.floor(fps / 4), Math.floor((n - 1) / 2)) : 0;
  // Overlay counts from 1; fade and trim count from 0. Crop before scaling to bound panoramic inputs.
  // The title card is a full frame with its text centered.
  const x = Math.round(((scene.titleX ?? 0.5) - 0.5) * width);
  const y = Math.round(((scene.titleY ?? 0.5) - 0.5) * height);
  const rise = a && scene.animation === "rise" ? `+round(${60 * scale}*max(0,1-(n-1)/${a}))` : "";
  const offset = scene.mediaOffsetFrames ?? 0;
  const videoTrim = still ? "" : `fps=${fps},trim=start_frame=${offset}:end_frame=${offset+n},`;
  const background = scene.media
    ? `[0:v:0]setpts=PTS-STARTPTS,${videoTrim}crop=w='min(iw,ih*${width}/${height})':h='min(ih,iw*${height}/${width})',scale=${width}:${height},setsar=1,format=yuv420p` +
      (still ? `,loop=loop=-1:size=1:start=0` : "")
    : `color=c=0x020617:s=${width}x${height}:r=${fps}`;
  const titleIndex = scene.media ? 1 : 0;
  const layerIndex = titleIndex + (scene.composition ? 0 : 1);
  const imageIndex = layerIndex + (scene.layers?.length ? 1 : 0);
  const filters = [
    `${background},trim=end_frame=${n},setpts=N/(${fps}*TB)[bg]`,
  ];
  if (!scene.composition) filters.push(
    `[${titleIndex}:v]format=rgba,loop=loop=-1:size=1:start=0,trim=end_frame=${n}` +
      (a ? `,fade=in:s=0:n=${a}:alpha=1` : "") + "[title]",
  );
  let base = "bg";
  function overlay(source: string, position = "") {
    const out = `mix${filters.length}`;
    filters.push(`[${base}][${source}]overlay=${position}repeatlast=1:format=rgb[${out}]`);
    base = out;
  }
  function images(aboveText: boolean) {
    scene.images?.forEach((image, i) => {
      if (image.aboveText !== aboveText) return;
      const w = Math.round(image.width * width);
      const cx = Math.round(image.x * width), cy = Math.round(image.y * height);
      // A centered layer can show at most one canvas height on either side of its center.
      // Discard unreachable rows before scaling extremely tall images.
      filters.push(`[${imageIndex + i}:v]trim=end_frame=1,format=rgba,crop=iw:'min(ih,ceil(iw*${2 * height}/${w}))',` +
        `scale=${w}:'max(1,round(ih*${w}/iw))',setsar=1,colorchannelmixer=aa=${image.opacity.toFixed(8)}[pic${i}]`);
      overlay(`pic${i}`, `x=${cx}-w/2:y=${cy}-h/2:`);
    });
  }
  images(false);
  if (!scene.composition) overlay("title", `x=${x}:y='${y}${rise}':`);
  if (scene.layers?.length) overlay(`${layerIndex}:v`);
  images(true);
  // RGB overlays are full range; fade's YUV black is limited-range luma 16.
  filters.push(`[${base}]scale=iw:ih:out_range=tv,format=yuv420p,setrange=limited` +
    (d ? `,fade=in:s=0:n=${d},fade=out:s=${n - 1 - d}:n=${d}` : "") + "[video]");
  return filters.join(";");
}

export async function compose(root: string, project: Project, signal: AbortSignal, progress: (value: number) => void, configuredFfmpeg?: string | null, renderHtml?: RenderHtml) {
  // Only an omitted path opts into the fixed development locations. A failed
  // packaged verification (null) or a failed launch must never fall back.
  const ffmpeg = configuredFfmpeg === undefined
    ? ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].find(p => existsSync(p))
    : configuredFfmpeg;
  if (!ffmpeg || !isAbsolute(ffmpeg)) throw new Error("FFmpeg unavailable");
  const { fps, scenes, audio } = project;
  const canvas = canvasSize(project);
  const total = scenes.reduce((sum, scene) => sum + scene.frames, 0);
  const deadline = Date.now() + 600_000;
  const dir = await mkdtemp(join(tmpdir(), "motion-compose-"));
  const run = (args: string[], limit: number, expected: number, onFrame?: (frame: number) => void) => new Promise<Buffer>((accept, reject) => {
    signal.throwIfAborted();
    if (Date.now() >= deadline) throw new Error("Export timeout");
    const child = execFile(ffmpeg, ["-nostdin", "-n", "-v", "error", "-xerror", "-max_alloc", "134217728",
      "-filter_complex_threads", "2", "-filter_threads", "2", "-progress", "pipe:2", ...args], {
      shell: false, env: {}, cwd: dir, signal, killSignal: "SIGKILL", timeout: Math.max(1, deadline - Date.now()),
      encoding: "buffer", maxBuffer: limit,
    }, (err, data, log) => {
      const frames = Array.from(log.toString().matchAll(/^frame=(\d+)/gm)).at(-1);
      if (err || !log.includes("progress=end") || Number(frames?.[1]) !== expected) reject(new Error("Encoding failed"));
      else accept(data);
    });
    child.stderr?.on("data", chunk => {
      const frame = /^frame=(\d+)/m.exec(chunk.toString());
      if (frame) onFrame?.(Number(frame[1]));
    });
  });
  try {
    const assets = new Map<string, string[]>();
    let bytes = 0;
    const checksums = new Map<string, string>();
    // Only the disposable export snapshot gets a movie. Split clips share one render.
    for (const scene of scenes) {
      const { media, composition } = scene;
      if (composition?.kind === "html") {
        if (!renderHtml || media) throw new Error("Missing animation renderer");
        const key = JSON.stringify([composition.workspaceId, composition.sessionId, composition.projectId,
          composition.turnId, composition.revision, composition.sha256]) + ".mp4";
        scene.media = key;
        if (assets.has(key)) continue;
        signal.throwIfAborted();
        const data = Buffer.from(await renderHtml(composition, signal));
        signal.throwIfAborted();
        bytes += data.length;
        if (data.length < 16 || data.length > 16 * MiB || bytes > 256 * MiB ||
            data.toString("latin1", 4, 8) !== "ftyp") throw new Error("Invalid animation render");
        const file = `asset${assets.size}`;
        await writeFile(join(dir, file), data, { flag: "wx", mode: 0o600 });
        assets.set(key, input(file, "mov", fps));
        continue;
      }
      if (!composition) continue;
      if (!media || (checksums.has(media) && checksums.get(media) !== composition.sha256)) throw new Error("Invalid animation");
      checksums.set(media, composition.sha256);
    }
    const paths = scenes.flatMap(s => [s.media, ...(s.images ?? []).map(image => image.path)]);
    for (const path of [...paths, audio]) {
      if (!path || assets.has(path)) continue;
      signal.throwIfAborted();
      const data = await readMotionAsset(root, path);
      const format = formats.get(path.slice(path.lastIndexOf(".") + 1).toLowerCase());
      bytes += data.length;
      if (!format || !data.length || bytes > 256 * MiB) throw new Error("Invalid assets");
      if (checksums.has(path) && createHash("sha256").update(data).digest("hex") !== checksums.get(path)) {
        throw new Error("Animation asset changed");
      }
      const file = `asset${assets.size}`;
      await writeFile(join(dir, file), data, { flag: "wx", mode: 0o600 });
      assets.set(path, input(file, format, fps));
    }
    // Independent closed GOPs with identical geometry/timebase can be joined as Annex B.
    // No user-controlled concat manifest, timestamps or audio streams cross scene boundaries.
    let done = 0, remaining = outputLimit;
    for (const [i, scene] of scenes.entries()) {
      signal.throwIfAborted();
      if (Date.now() >= deadline) throw new Error("Export timeout");
      const cards: TextRun[][] = scene.composition ? [] : [[{ text: scene.title, x: 0.5, y: 0.5, font: scene.titleFont ?? "sans",
        color: scene.titleColor ?? "#FFFFFF", size: scene.titleSize }]];
      if (scene.layers?.length) cards.push(scene.layers);
      const inputs = [...(scene.media ? assets.get(scene.media)! : [])];
      for (const [index, runs] of cards.entries()) {
        const card = `card${i}-${index}`;
        await writeFile(join(dir, card), await titleCard(ffmpeg, runs, canvas, signal), { flag: "wx", mode: 0o600 });
        inputs.push(...input(card, "png_pipe", fps));
      }
      for (const image of scene.images ?? []) inputs.push(...assets.get(image.path)!);
      const segment = await run([...inputs,
        "-filter_complex", graph(scene, fps, !scene.media?.toLowerCase().endsWith(".mp4"), canvas), "-map", "[video]", "-an",
        "-frames:v", String(scene.frames), "-r", String(fps), "-c:v", "libx264", "-bf", "0", "-threads", "2",
        "-preset", "veryfast", "-pix_fmt", "yuv420p", "-f", "h264", "pipe:1"], remaining, scene.frames,
        frame => progress((done + Math.min(frame, scene.frames)) / (total + 1)));
      remaining -= segment.length;
      if (!segment.length || remaining <= 0) throw new Error("Invalid segment");
      await appendFile(join(dir, "track"), segment, { mode: 0o600 });
      done += scene.frames;
      progress(done / (total + 1));
    }
    const samples = Math.round(total * 48000 / fps);
    await run(["-protocol_whitelist", "file", "-f", "h264", "-framerate", String(fps), "-i", "track",
      ...(audio ? assets.get(audio)! : []), "-map", "0:v:0", "-c:v", "copy", "-map_metadata", "-1", "-map_chapters", "-1",
      ...(audio ? ["-map", "1:a:0", "-af", `aresample=48000,asetpts=N/SR/TB,atrim=end_sample=${samples},volume=${project.volume ?? 0.5}`,
        "-ac", "2", "-c:a", "aac", "-b:a", "160k"] : ["-an"]), "-fs", String(outputLimit), "-f", "mp4", "result"], MiB, total);
    const result = join(dir, "result");
    if ((await stat(result)).size >= outputLimit) throw new Error("Output too large");
    const data = await readFile(result);
    if (data.toString("ascii", 4, 8) !== "ftyp" || !data.includes("mdat")) throw new Error("Invalid MP4");
    return data;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
