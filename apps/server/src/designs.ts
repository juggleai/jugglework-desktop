import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { WorkspaceInfo } from "./types.js";

const MiB = 1024 * 1024;
export const maxDesignBytes = 24 * MiB;
export const designId = z.uuidv4().lowercase();
export const sessionId = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);

function validImage(value: string) {
  if (!value) return true;
  const prefix = /^data:image\/(png|jpeg|webp);base64,/.exec(value);
  if (!prefix) return false;
  const data = value.slice(prefix[0].length);
  return data.length % 4 === 0 && /^[a-zA-Z0-9+/]+={0,2}$/.test(data) && Buffer.byteLength(data, "base64") <= 8 * MiB;
}

const thumbnail = z.string().max(256 * 1024).startsWith("data:image/jpeg;base64,").refine(validImage);
const image = z.string().refine(validImage);
const point = z.strictObject({ x: z.number(), y: z.number() }).optional();
const title = z.string().max(4096);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const highlight = z.strictObject({
  field: z.enum(["title", "subtitle", "detail"]),
  text: z.string().max(128).regex(/\S/),
  color: color.optional(), bold: z.boolean().optional(),
}).refine(item => item.color !== undefined || item.bold !== undefined, "Provide color or bold");
export const maxDesignHighlights = 32;
export const designPage = z.strictObject({
  highlights: z.array(highlight).max(maxDesignHighlights).optional(),
  title, subtitle: z.string().max(4096), detail: z.string().max(32768), layout: z.enum(["left", "center"]),
  width: z.int().positive().max(8192), height: z.int().positive().max(8192),
  accent: z.string().max(128), background: z.string().max(128),
  positions: z.strictObject({ title: point, subtitle: point, detail: point, logo: point }),
  titleSize: z.number().positive().max(8192),
});
const visualPrompt = z.string().max(4096).optional();
export const designChanges = designPage.omit({ width: true, height: true })
  .extend({ accent: color, background: color }).partial();
export const designApplyArgs = z.strictObject({ action:z.enum(['create','revise']).optional(), changes: designChanges.extend({ visualPrompt })
  .refine(value => Object.keys(value).length > 0 && (!value.positions || Object.keys(value.positions).length > 0)) });
const asset = z.string().refine(value => /^@(0|[1-9]\d?)$/.test(value) || validImage(value));
const extraPage = designPage.extend({ image: asset, logo: asset });
const name = z.string().max(80).optional();
const project = designPage.extend({
  image, logo: image, templateName: name, brandName: name, visualPrompt,
  extraPages: z.array(extraPage).max(99).optional(),
}).refine(first => {
  const pages = [first, ...first.extraPages ?? []];
  return pages.every((page, index) => {
    for (const key of ["image", "logo"] as const) {
      if (!page[key].startsWith("@")) continue;
      const source = Number(page[key].slice(1));
      if (!(source < index) || !pages[source]?.[key] || pages[source][key].startsWith("@")) return false;
    }
    return true;
  });
});
export const designInput = z.strictObject({
  sessionId, expectedRevision: z.int().nonnegative().lt(Number.MAX_SAFE_INTEGER), project, thumbnail,
});
const metadata = z.strictObject({
  workspaceId: z.string(), sessionId,
  summary: z.strictObject({ id: designId, title, revision: z.int().positive(), thumbnail, updatedAt: z.int().nonnegative() }),
});
type Summary = z.infer<typeof metadata>["summary"];
const missing = () => new ApiError(404, "design_not_found", "Design not found");
const unsafe = () => new ApiError(403, "unsafe_design_path", "Unsafe design path");
const corrupt = () => new ApiError(422, "invalid_design_file", "Invalid design file");
const conflict = () => new ApiError(409, "design_revision_conflict", "Design revision conflict");

async function directory(path: string, create = false) {
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw unsafe();
  return path;
}

// The first line is the metadata prefix of a single JSON object. Read it from
// the same descriptor as the body so concurrent replacements cannot mix revisions.
async function readPoster(workspace: WorkspaceInfo, session: string, id: string, full: boolean) {
  const folder = await directory(join(workspace.path, "Designs", id));
  const path = join(folder, "poster.json");
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1) throw unsafe();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await file.stat();
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.nlink !== 1) throw unsafe();
    if (current.size > maxDesignBytes) throw corrupt();
    const chunks: Buffer[] = [];
    let offset = 0;
    while (offset < 320 * 1024) {
      const chunk = Buffer.allocUnsafe(16384);
      const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
      if (!bytesRead) break;
      const end = chunk.subarray(0, bytesRead).indexOf(10);
      chunks.push(chunk.subarray(0, end < 0 ? bytesRead : end));
      offset += bytesRead;
      if (end < 0) continue;
      const header = metadata.parse(JSON.parse(Buffer.concat(chunks).toString() + "}"));
      if (header.workspaceId !== workspace.id || header.sessionId !== session || header.summary.id !== id) throw missing();
      const { summary } = header;
      if (!full) return { summary };
      const saved = JSON.parse(await file.readFile("utf8"));
      const value = project.parse(saved.project);
      if (saved.workspaceId !== workspace.id || saved.sessionId !== session || value.title !== summary.title ||
          JSON.stringify(saved.summary) !== JSON.stringify(summary)) throw corrupt();
      return { summary, project: value };
    }
    throw corrupt();
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) throw corrupt();
    throw error;
  } finally {
    await file.close();
  }
}

function absent(error: unknown) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  return undefined;
}

export async function listDesigns(workspace: WorkspaceInfo, session: string) {
  const root = await directory(join(workspace.path, "Designs")).catch(absent);
  const items: Summary[] = [];
  if (!root) return { items };
  for (const id of await readdir(root)) {
    if (!designId.safeParse(id).success) continue;
    try {
      const { summary } = await readPoster(workspace, session, id, false);
      items.push(summary);
    } catch (error) {
      if (!(error instanceof ApiError)) absent(error);
    }
  }
  return { items: items.sort((a, b) => b.updatedAt - a.updatedAt) };
}

export async function getDesign(workspace: WorkspaceInfo, session: string, id: string) {
  const result = await readPoster(workspace, session, id, true).catch(absent);
  if (!result) throw missing();
  return result;
}

export async function saveDesign(workspace: WorkspaceInfo, id: string, input: z.infer<typeof designInput>) {
  const { sessionId, expectedRevision, project, thumbnail } = input;
  const root = await directory(join(workspace.path, "Designs"), true);
  const folder = await directory(join(root, id), true);
  // Exclusive creation serializes writers of this revision across server processes.
  const tmp = join(folder, `.poster-${expectedRevision}.tmp`);
  const file = await open(tmp, "wx", 0o600).catch(error => {
    if (error.code === "EEXIST") throw conflict();
    throw error;
  });
  try {
    const existing = await readPoster(workspace, sessionId, id, true).catch(absent);
    if ((existing?.summary.revision ?? 0) !== expectedRevision) throw conflict();
    const summary = { id, title: project.title, revision: expectedRevision + 1, thumbnail, updatedAt: Date.now() };
    const header = JSON.stringify({ workspaceId: workspace.id, sessionId, summary });
    const contents = `${header.slice(0, -1)}\n,"project":${JSON.stringify(project)}}`;
    if (Buffer.byteLength(contents) > maxDesignBytes) throw new ApiError(413, "design_too_large", "Design exceeds 24 MiB");
    await file.writeFile(contents);
    await file.sync();
    await file.close();
    await directory(folder);
    await rename(tmp, join(folder, "poster.json"));
    return { summary };
  } catch (error) {
    await file.close().catch(() => undefined);
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}
