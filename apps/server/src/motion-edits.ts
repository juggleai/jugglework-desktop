import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { readMotionAsset } from "./motion-assets.js";
import { motionComposition, hasMotionChanges, motionChanges, motionMaxBytes, motionProjectId, motionScene, motionStructure,
  motionProjectSettings, readMotionJson, readMotionProject, type MotionProject } from "./motion-project.js";

const revision = z.int().positive();
const patch = motionChanges.extend({ sceneId: z.string().min(1) });
const structure = motionStructure.safeExtend({ revision, sceneId: patch.shape.sceneId });
const edit = z.union([
  z.strictObject({ revision, undo: z.literal(true) }),
  z.strictObject({
    revision, sceneId: patch.shape.sceneId, composition: motionComposition,
    media: z.string().regex(/^assets\/[a-zA-Z0-9_-]+\.mp4$/).optional(),
    append: z.boolean(), insertAfter: z.literal(true).optional(), duration: z.number().positive().max(10),
  }),
  structure,
  patch.extend({ revision }).refine(hasMotionChanges),
]);
// History can restore absent optional fields with null.
const inverse = patch.extend({
  composition: motionComposition.nullish(),
  mediaOffsetFrames: motionScene.shape.mediaOffsetFrames.nullish(),
  titleFont: patch.shape.titleFont.nullish(),
  titleSize: patch.shape.titleSize.nullish(),
  titleColor: patch.shape.titleColor.nullish(),
  layers: patch.shape.layers.nullish(),
  images: patch.shape.images.nullish(),
  titleX: patch.shape.titleX.nullish(),
  titleY: patch.shape.titleY.nullish(),
  animation: patch.shape.animation.nullish(),
  transition: patch.shape.transition.nullish(),
  volume: patch.shape.volume.nullish(),
  aspectRatio: patch.shape.aspectRatio.nullish(),
  resolution: patch.shape.resolution.nullish(),
});
// A structural inverse replaces just the affected span, bound to the manifest hash.
const restore = z.strictObject({ index: z.int().nonnegative(), remove: z.int().min(0).max(2), original: motionScene.optional() });
const history = z.strictObject({ hash: z.string(), stack: z.array(z.union([inverse, restore])).max(100) });

function restructure(project: MotionProject, index: number, change: z.infer<typeof structure>): z.infer<typeof restore> {
  const { scenes, fps } = project;
  const original = scenes[index]!;
  if (change.operation === "delete") {
    if (scenes.length === 1) throw Error("MOTION_INVALID_EDIT");
    scenes.splice(index, 1);
    return { index, remove: 0, original };
  }
  if (scenes.length >= 1000) throw Error("MOTION_INVALID_EDIT");
  const id = randomUUID();
  if (change.operation === "split") {
    const at = change.atFrame;
    if (at === undefined || at >= original.frames) throw Error("MOTION_INVALID_EDIT");
    const second = { ...structuredClone(original), id, frames: original.frames - at };
    if (original.composition?.kind === "html" || original.media?.toLowerCase().endsWith(".mp4")) second.mediaOffsetFrames = (original.mediaOffsetFrames ?? 0) + at;
    scenes.splice(index, 1, { ...original, frames: at }, second);
    return { index, remove: 2, original };
  }
  const next = change.operation === "insert" ? { id, title: "新镜头", frames: fps * 4 } : { ...structuredClone(original), id };
  scenes.splice(index + 1, 0, next);
  return { index: index + 1, remove: 1 };
}

function slot(version: number) {
  return version % 2 ? ".motion-undo-1.json" : ".motion-undo-0.json";
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

async function replace(root: string, name: string, text: string) {
  const path = join(root, name);
  const temp = join(root, `.motion-${randomUUID()}.tmp`);
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    const info = await lstat(path).catch(error => {
      if (error.code !== "ENOENT" || name === "motion.json") throw error;
    });
    if (info && (!info.isFile() || info.nlink !== 1)) throw Error("MOTION_INVALID_PROJECT");
    await rename(temp, path);
  } catch (error) {
    await unlink(temp);
    throw error;
  }
}

export async function applyMotionEdit(root: string, projectId: string, command: unknown): Promise<MotionProject> {
  root = resolve(root);
  if (!(await lstat(root)).isDirectory()) throw Error("MOTION_INVALID_PROJECT");
  const lock = join(root, ".motion.lock");
  await mkdir(lock, { mode: 0o700 }).catch(error => {
    if (error.code === "EEXIST") throw Error("MOTION_CONFLICT");
    throw error;
  });
  try {
    const project = await readMotionProject(root);
    if (!project) throw Error("MOTION_INVALID_PROJECT");
    if (project.id !== projectId || project.revision !== (command as { revision?: unknown } | null)?.revision) {
      throw Error("MOTION_CONFLICT");
    }
    const parsed = edit.safeParse(command);
    if (!parsed.success) throw Error("MOTION_INVALID_EDIT");
    const raw = await readMotionJson(root, slot(project.revision));
    const saved = history.safeParse(raw);
    const before = JSON.stringify(project);
    const stack = saved.success && saved.data.hash === digest(before) ? saved.data.stack : [];
    const action = parsed.data;
    const undo = "undo" in action;
    const change = undo ? stack.pop() : action;
    if (!change) throw Error("MOTION_NO_UNDO");
    if ("index" in change) {
      if (change.index + change.remove > project.scenes.length) throw Error("MOTION_INVALID_EDIT");
      project.scenes.splice(change.index, change.remove, ...(change.original ? [change.original] : []));
    } else {
      const index = project.scenes.findIndex(s => s.id === change.sceneId);
      if (index < 0) throw Error("MOTION_UNKNOWN_SCENE");
      if ("append" in change) {
        if (change.composition.kind === "html" ? !!change.media : !change.media) throw Error("MOTION_INVALID_EDIT");
        if (change.media) {
          const bytes = await readMotionAsset(root, change.media);
          if (createHash("sha256").update(bytes).digest("hex") !== change.composition.sha256) throw Error("MOTION_INVALID_EDIT");
        }
        const linked = { media: change.media, composition: change.composition };
        if (change.append) {
          const frames = Math.max(1, Math.round(change.duration * project.fps));
          const position = change.insertAfter ? index + 1 : project.scenes.length;
          project.scenes.splice(position, 0, { id: randomUUID(), title: "动效", frames, ...linked });
          stack.push({ index: position, remove: 1 });
        } else {
          // Preserve reference cuts, overlays and transitions when replacing a shot.
          const original = project.scenes[index]!;
          const updated = { ...original, ...linked };
          if (!change.media) delete updated.media;
          if (original.composition?.projectId !== linked.composition.projectId) delete updated.mediaOffsetFrames;
          project.scenes[index] = updated;
          stack.push({ index, remove: 1, original });
        }
      } else if ("operation" in change) stack.push(restructure(project, index, change));
      else {
        const previous = applyPatch(project, index, change, undo);
        if (!undo) stack.push(previous);
      }
    }
    if (stack.length > 100) stack.shift();
    project.revision++;
    if (!motionProjectId(project)) throw Error("MOTION_INVALID_EDIT");
    const text = JSON.stringify(project);
    if (Buffer.byteLength(text) > motionMaxBytes) throw Error("MOTION_TOO_LARGE");
    const hash = digest(text);
    let log = JSON.stringify({ hash, stack });
    while (Buffer.byteLength(log) > motionMaxBytes && stack.length > 1) {
      stack.shift();
      log = JSON.stringify({ hash, stack });
    }
    if (Buffer.byteLength(log) > motionMaxBytes) throw Error("MOTION_TOO_LARGE");
    // Stage the next undo stack in the inactive slot. Manifest rename commits both.
    await replace(root, slot(project.revision), log);
    if (JSON.stringify(await readMotionProject(root)) !== before) throw Error("MOTION_CONFLICT");
    await replace(root, "motion.json", text);
    return project;
  } finally {
    await rmdir(lock);
  }
}

function applyPatch(project: MotionProject, index: number, change: z.infer<typeof inverse>, undo: boolean) {
  const scene = project.scenes[index]!;
  const previous: z.infer<typeof inverse> = { sceneId: scene.id };
  if (change.moveTo !== undefined) {
    if (change.moveTo >= project.scenes.length) throw Error("MOTION_INVALID_EDIT");
    previous.moveTo = index;
    project.scenes.splice(index, 1);
    project.scenes.splice(change.moveTo, 0, scene);
  }
  if (!undo && change.media !== undefined && change.media !== (scene.media ?? null)) {
    if (scene.composition) {
      previous.composition = scene.composition;
      delete scene.composition;
    }
    previous.mediaOffsetFrames = scene.mediaOffsetFrames ?? null;
    if (scene.mediaOffsetFrames !== undefined && change.media?.toLowerCase().endsWith(".mp4")) scene.mediaOffsetFrames = 0;
    else delete scene.mediaOffsetFrames;
  } else if (undo && change.mediaOffsetFrames !== undefined) {
    if (change.mediaOffsetFrames === null) delete scene.mediaOffsetFrames;
    else scene.mediaOffsetFrames = change.mediaOffsetFrames;
  }
  if (undo && change.composition) scene.composition = change.composition;
  for (const key of motionChanges.keyof().options) {
    if (key === "moveTo") continue;
    const value = change[key];
    if (value === undefined) continue;
    const target: Record<string, unknown> = Object.hasOwn(motionProjectSettings.shape, key) ? project : scene;
    Object.assign(previous, { [key]: target[key] ?? null });
    if (value === null) delete target[key];
    else target[key] = value;
  }
  return previous;
}
