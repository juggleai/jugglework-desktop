import { randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { motionProjectId } from "./motion-project.js";
import { compose, type RenderHtml, type Project } from "./motion-export-compose.js";

export type Job = {
  revision: number;
  status: "running" | "completed" | "failed" | "cancelled";
  progress: number;
  path?: string;
  error?: string;
};
type Task = { job: Job; controller: AbortController };
const latest = new Map<string, Task>();

// The caller authorizes the absolute project directory. Never use project IDs as paths.
function directory(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || realpathSync.native(path) !== path) throw new Error("Unsafe motion directory");
  return `${path}:${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function key(root: string) {
  if (!isAbsolute(root) || root.split(/[\\/]/).includes("..")) throw new Error("Invalid motion root");
  return directory(resolve(root));
}

const outputName = /^motion-r([1-9]\d{0,15})-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.mp4$/;
type MotionOutput = { path: string; revision: number; bytes: number };

export function listMotionOutputs(root: string): MotionOutput[] {
  try {
    const identity = key(root);
    const folder = join(resolve(root), "artifacts");
    const original = directory(folder);
    const recent: Array<{ time: number; output: MotionOutput }> = [];
    for (const name of readdirSync(folder)) {
      const match = outputName.exec(name);
      if (!match) continue;
      const revision = Number(match[1]);
      if (!Number.isSafeInteger(revision)) continue;
      const stat = lstatSync(join(folder, name), { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.nlink !== 1 || stat.size <= 0) continue;
      const output = { path: `artifacts/${name}`, revision, bytes: stat.size };
      recent.push({ time: stat.mtimeMs, output });
      recent.sort((a, b) => b.time - a.time || a.output.path.localeCompare(b.output.path));
      if (recent.length > 20) recent.pop();
    }
    if (key(root) !== identity || directory(folder) !== original) return [];
    return recent.map(entry => entry.output);
  } catch {
    return [];
  }
}

export function getMotionExport(root: string): Job | null {
  const task = latest.get(key(root));
  return task ? { ...task.job } : null;
}

export function cancelMotionExport(root: string): Job | null {
  const task = latest.get(key(root));
  if (!task) return null;
  if (task.job.status === "running") {
    task.job.status = "cancelled";
    task.controller.abort();
  }
  return { ...task.job };
}

function outputDirectory(root: string) {
  const path = join(root, "artifacts");
  try { mkdirSync(path, { mode: 0o700 }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return directory(path);
}

// Publish only after successful encoding. Never give the encoder a filesystem destination.
function publish(root: string, identity: string, folder: string, revision: number, data: Buffer) {
  const relative = `artifacts/motion-r${revision}-${randomUUID()}.mp4`;
  const path = join(root, relative);
  const verify = () => {
    if (directory(root) !== identity || directory(join(root, "artifacts")) !== folder) throw new Error("Directory changed");
  };
  verify();
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    const own = fstatSync(fd, { bigint: true });
    const matches = () => {
      verify();
      const st = lstatSync(path, { bigint: true });
      return st.isFile() && st.ino === own.ino && st.dev === own.dev && st.nlink === 1n;
    };
    if (!matches()) throw new Error("Unsafe output");
    try { writeFileSync(fd, data); } catch (error) {
      if (matches()) unlinkSync(path);
      throw error;
    }
    if (!matches()) throw new Error("Output changed");
    return relative;
  } finally { closeSync(fd); }
}

const visual = /^assets\/[^/\\:\x00-\x1f]+\.(?:png|jpe?g|mp4)$/i;
const sound = /^assets\/[^/\\:\x00-\x1f]+\.(?:mp3|wav|m4a)$/i;

const unsafeText = /[\p{Cs}\x00-\x08\x0b-\x1f]/u;

function validImages(images: Project["scenes"][number]["images"]) {
  if (images === undefined) return true;
  if (!Array.isArray(images) || images.length > 8) return false;
  const ids = new Set<string>();
  for (const image of images) {
    if (!image || typeof image.id !== "string" || !image.id.trim() || ids.has(image.id) ||
        typeof image.path !== "string" || !/^assets\/[^/\\:\x00-\x1f]+\.(png|jpe?g)$/i.test(image.path) ||
        !["image", "logo", "watermark"].includes(image.kind) || typeof image.aboveText !== "boolean" ||
        [image.x, image.y, image.width, image.opacity].some(v => !Number.isFinite(v) || v < 0 || v > 1) ||
        image.width < 0.02) return false;
    ids.add(image.id);
  }
  return true;
}

export async function startMotionExport(root: string, project: Project, ffmpeg?: string | null, renderHtml?: RenderHtml): Promise<Job> {
  if (!renderHtml && project.scenes.some(s => s.composition?.kind === "html")) throw Error("Missing animation renderer");
  const identity = key(root);
  const current = latest.get(identity);
  if (current?.job.status === "running") throw new Error("Motion export already running");
  if (!motionProjectId(project) || project.scenes.length > 100 ||
      (project.aspectRatio !== undefined && !["16:9", "9:16", "1:1"].includes(project.aspectRatio)) ||
      (project.resolution !== undefined && project.resolution !== 720 && project.resolution !== 1080) ||
      (project.volume !== undefined && (!Number.isFinite(project.volume) || project.volume < 0 || project.volume > 1)) ||
      (project.audio !== undefined && (typeof project.audio !== "string" || !sound.test(project.audio))) ||
      project.scenes.some(s => s.title.length > 96 || unsafeText.test(s.title) || s.layers?.some(l => unsafeText.test(l.text)) ||
        !validImages(s.images) || (s.mediaOffsetFrames ?? 0) > 432000 ||
        [s.titleX, s.titleY].some(v => v !== undefined && (!Number.isFinite(v) || v < 0 || v > 1)) ||
        (s.media !== undefined && (typeof s.media !== "string" || !visual.test(s.media))) ||
        (s.animation !== undefined && !["none", "fade", "rise"].includes(s.animation)) ||
        (s.transition !== undefined && !["cut", "fade"].includes(s.transition))) ||
      project.scenes.reduce((n, s) => n + s.frames, 0) > 18000) throw new Error("Invalid or oversized motion project");
  const snapshot = { ...project, scenes: project.scenes.map(s => ({
    ...s, title: s.title.trim().replace(/\s+/gu, " "),
    images: s.images?.map(image => ({ ...image })),
    layers: s.layers?.map(({ id, text, x, y, font, size, color }) => ({
      id, text: text.trim().replace(/\s+/gu, " "), x, y, font, size, color,
    })),
  })) };
  const job: Job = { revision: snapshot.revision, status: "running", progress: 0 };
  const task = { job, controller: new AbortController() };
  latest.set(identity, task);
  const path = resolve(root);
  let failure = "无法创建安全的 artifacts 目录";
  try {
    const folder = outputDirectory(path);
    failure = ffmpeg === null ? "随包 FFmpeg 不可用，无法导出 MP4"
      : "本地渲染失败，请检查素材、FFmpeg、libx264、AAC 和中文字体，或缩短工程";
    void compose(path, snapshot, task.controller.signal, progress => {
      if (job.status === "running") job.progress = progress;
    }, ffmpeg, renderHtml).then(data => {
      if (job.status !== "running") return;
      failure = "无法安全写入 MP4 产物";
      job.path = publish(path, identity, folder, snapshot.revision, data);
      job.progress = 1;
      job.status = "completed";
    }).catch(() => {
      task.controller.abort();
      if (job.status === "running") Object.assign(job, { status: "failed", error: failure });
    });
  } catch {
    job.status = "failed";
    job.error = failure;
  }
  return { ...job };
}
