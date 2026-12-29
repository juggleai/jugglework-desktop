import { constants, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { ApiError } from "../errors.js";
import type { ServerConfig } from "../types.js";
import { MAX_REFERENCE_BYTES, readReferenceJson, referenceTooLarge } from "./jobs.js";

const clean = (value: string) => !/[\p{Cs}\x00-\x1f\x7f]/u.test(value);
const identifier = z.string().min(1).max(256).regex(/^[A-Za-z0-9_.:-]+$/).refine(value => value !== "." && value !== "..");
const schema = z.strictObject({
  sessionId: identifier,
  reuseWorkspace: z.literal(true).optional(),
  requestId: identifier,
  source: z.strictObject({ kind: z.enum(["local", "https"]), value: z.string().trim().min(1).max(4096).refine(clean) }).optional(),
  scenes: z.array(z.strictObject({ title: z.string().trim().min(1).max(96).refine(clean), frames: z.int().min(1).max(108_000) })).min(1).max(100).optional(),
  aspectRatio: z.enum(["16:9", "9:16", "1:1"]).optional(),
}).refine(({ source, scenes }) => Boolean(source) !== Boolean(scenes));

export async function readMotionChat(request: Request) {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new ApiError(415, "unsupported_media_type", "需要 application/json");
  }
  const input = schema.safeParse(await readReferenceJson(request, 64 * 1024));
  if (!input.success) throw new ApiError(400, "invalid_payload", "需要有效的会话、请求标识，以及参考视频或分镜（二选一）");
  return input.data;
}

function contains(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

export function sameFile(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino;
}

export async function canonicalDirectory(path: string) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory() || await realpath(path).catch(() => null) !== path) return null;
  return info;
}

export async function authorizedMotionPath(config: ServerConfig, path: string) {
  for (const root of config.authorizedRoots) {
    if (!isAbsolute(root)) continue;
    const normalized = resolve(root);
    if (contains(normalized, path) && await canonicalDirectory(normalized)) return true;
  }
  return false;
}

/** Open only a verified file descriptor; never pass a user-controlled path to the decoder. */
export async function openLocalMotionReference(config: ServerConfig, parent: string, value: string, signal: AbortSignal) {
  const denied = new ApiError(403, "motion_chat_source_forbidden", "参考文件必须是授权目录中的非链接 MP4 文件");
  if (!/\.mp4$/i.test(value) || value.split(/[\\/]/).includes("..")) throw denied;
  const path = resolve(parent, value);
  if ((!isAbsolute(value) && !contains(parent, path)) || !await authorizedMotionPath(config, path) ||
      await realpath(path).catch(() => null) !== path) throw denied;
  const before = await lstat(path).catch(() => null);
  if (!before?.isFile() || before.nlink !== 1 || before.size < 1) throw denied;
  if (before.size > MAX_REFERENCE_BYTES) throw referenceTooLarge();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => { throw denied; });
  const close = () => file.close().catch(() => undefined);
  const verify = async () => {
    signal.throwIfAborted();
    const info = await file.stat();
    const current = await lstat(path).catch(() => null);
    if (!info.isFile() || info.nlink !== 1 || !sameFile(info, before) || info.ctimeMs !== before.ctimeMs ||
        info.size !== before.size || !current?.isFile() || !sameFile(info, current) ||
        await realpath(path).catch(() => null) !== path || !await authorizedMotionPath(config, path)) throw denied;
  };
  try {
    await verify();
    let offset = 0;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          signal.throwIfAborted();
          const chunk = Buffer.alloc(Math.min(64 * 1024, before.size - offset));
          const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
          if (!bytesRead) throw denied;
          offset += bytesRead;
          if (offset === before.size) await verify();
          controller.enqueue(chunk.subarray(0, bytesRead));
          if (offset === before.size) { controller.close(); await close(); }
        } catch (error) { controller.error(error); await close(); }
      },
      cancel: close,
    });
  } catch (error) { await close(); throw error; }
}
