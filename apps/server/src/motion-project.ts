import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";

export const motionMaxBytes = 1024 * 1024;

// One literal filename, never a URL, encoded path or nested directory.
function assetPath(extensions: string[]) {
  return z.string().regex(/^assets\/[\p{L}\p{N}_()-][\p{L}\p{M}\p{N} _().-]*\.[a-zA-Z0-9]+$/u)
    .refine(path => !path.includes("..") && extensions.includes(path.slice(path.lastIndexOf(".") + 1).toLowerCase()));
}

// Missing axes mean 0.5. Keep them absent so partial edits and undo round-trip.
const coordinate = z.number().min(0).max(1);
const font = z.enum(["sans", "serif", "mono"]);
const size = z.int().min(12).max(144);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const layer = z.looseObject({
  id: z.string().refine(nonempty), text: z.string().min(1).max(96).refine(nonempty),
  x: coordinate, y: coordinate, font, size, color,
});
const imageLayer = z.looseObject({
  id: z.string().refine(nonempty),
  path: assetPath(["png", "jpeg", "jpg"]),
  kind: z.enum(["image", "logo", "watermark"]),
  x: coordinate, y: coordinate,
  width: z.number().min(0.02).max(1),
  opacity: z.number().min(0).max(1),
  aboveText: z.boolean(),
});
function uniqueIds(items: { id: string }[]) {
  return new Set(items.map(item => item.id)).size === items.length;
}
const visual = z.object({
  titleX: coordinate.optional(),
  titleY: coordinate.optional(),
  titleFont: font.optional(),
  titleSize: size.optional(),
  titleColor: color.optional(),
  layers: z.array(layer).max(7).refine(uniqueIds).optional(),
  images: z.array(imageLayer).max(8).refine(uniqueIds).optional(),
  media: assetPath(["png", "jpg", "jpeg", "mp4"]).optional(),
  animation: z.enum(["none", "fade", "rise"]).optional(),
  transition: z.enum(["cut", "fade"]).optional(),
});
export const motionComposition = z.strictObject({
  kind: z.literal("html").optional(),
  projectId: z.string().uuid(),
  workspaceId: z.string().min(1).max(256),
  sessionId: z.string().min(1).max(256),
  turnId: z.string().min(1).max(256),
  revision: z.int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const motionScene = visual.extend({
  composition: motionComposition.optional(),
  id: z.string().refine(nonempty), title: z.string().refine(nonempty), frames: z.int().positive(),
  mediaOffsetFrames: z.int().nonnegative().optional(),
}).loose();

export const motionStructure = z.strictObject({
  operation: z.enum(["insert", "delete", "duplicate", "split"]),
  atFrame: z.int().positive().optional(),
}).refine(c => (c.operation === "split") === (c.atFrame !== undefined));
export const motionProjectSettings = z.object({
  aspectRatio: z.enum(["16:9", "9:16", "1:1"]).optional(),
  resolution: z.literal([720, 1080]).optional(),
  audio: assetPath(["mp3", "wav", "m4a"]).optional(),
  volume: z.number().min(0).max(1).optional(),
});

export const motionChanges = z.strictObject({
  moveTo: z.int().nonnegative().optional(),
  title: z.string().refine(value => value.trim().length > 0).optional(),
  frames: z.int().positive().optional(),
  ...visual.shape, ...motionProjectSettings.shape,
  media: visual.shape.media.nullish(),
  audio: motionProjectSettings.shape.audio.nullish(),
});

export function hasMotionChanges(value: z.infer<typeof motionChanges>) {
  return motionChanges.keyof().options.some(key => value[key] !== undefined);
}

export type MotionProject = z.infer<typeof motionProjectSettings> & {
  id: string;
  revision: number;
  fps: number;
  scenes: Array<z.infer<typeof motionScene>>;
  [key: string]: unknown;
};

// Resolve defaults without materializing them in the manifest or changing its history hash.
export function motionOutputSettings({ aspectRatio = "16:9", resolution = 720 }: Pick<MotionProject, "aspectRatio" | "resolution">) {
  return { aspectRatio, resolution };
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function motionProjectId(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return;
  const { id, revision, fps, scenes } = value as Record<string, unknown>;
  if (!nonempty(id) || !positiveInteger(revision) || !positiveInteger(fps) || fps > 120 ||
      !Array.isArray(scenes) || scenes.length < 1 || scenes.length > 1000 || !motionProjectSettings.safeParse(value).success) return;
  const ids = new Set<string>();
  for (const scene of scenes) {
    if (!motionScene.safeParse(scene).success || ids.has(scene.id) || scene.frames > fps * 3600) return;
    if (scene.composition && (scene.composition.kind === "html" ? !!scene.media : !scene.media?.toLowerCase().endsWith(".mp4"))) return;
    ids.add(scene.id);
  }
  return id;
}

export async function readMotionJson(root: string, name: "motion.json" | ".motion-undo-0.json" | ".motion-undo-1.json"): Promise<unknown> {
  root = resolve(root);
  try {
    if (!(await lstat(root)).isDirectory()) throw Error("MOTION_INVALID_PROJECT");
    const path = join(root, name);
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > motionMaxBytes) throw Error("MOTION_INVALID_PROJECT");
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > motionMaxBytes || stat.ino !== info.ino || stat.dev !== info.dev) throw Error("MOTION_INVALID_PROJECT");
      // Bound the read even if the file grows after stat.
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) throw Error("MOTION_INVALID_PROJECT");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset));
      return JSON.parse(text);
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readMotionProject(root: string): Promise<MotionProject | undefined> {
  try {
    const value = await readMotionJson(root, "motion.json");
    if (motionProjectId(value)) return value as MotionProject;
  } catch {
    // Missing, unreadable or malformed manifests do not make a folder a project.
    return undefined;
  }
}

export async function detectMotionProject(root: string): Promise<string | undefined> {
  return (await readMotionProject(root))?.id;
}
