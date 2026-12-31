import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import type { ResultFile, RunDetail } from "@jugglework/types/workflows";
import { directory, inside, root, runFolder } from "./files.js";

const types: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  pdf: "application/pdf",
  mdx: "text/markdown",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
};
const plain =
  /^(txt|log|yaml|yml|xml|css|js|jsx|cjs|mjs|scss|jsonc|ts|tsx|py|go|java|kt|swift|rs|sql|sh|toml|srt|vtt|jsonl)$/;
const office = /^(xlsx?|ods|docx?|pptx?|zip)$/;

function localPath(ref: string) {
  if (/^file:\/\/[^/]/i.test(ref)) return "";
  const file = /^file:\/\//i.test(ref) ? fileURLToPath(ref) : decodeURIComponent(ref.split(/[?#]/, 1)[0]);
  if (/^(?![a-z]:[\\/])[a-z][\w+.-]*:/i.test(file)) return "";
  if (/^[\\/]{2}|[\x00-\x1f]/.test(file)) return "";
  return file;
}

function outputRoot(r: RunDetail) {
  const output = path.join(runFolder(r.workflowId, r.id, false), "outputs");
  return !r.snapshot.binding.folder && r.receipt && path.dirname(r.receipt.target) === output ? output : undefined;
}
function inspect(file: string, base: string, output?: string) {
  if (output && inside(output, file)) base = output;
  if (!path.isAbsolute(base) || !inside(base, file) || (inside(root(), file) && base !== output)) return;
  if (
    path
      .relative(base, file)
      .split(path.sep)
      .some((part) => part.startsWith("."))
  )
    return;
  directory(path.dirname(file));
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isFile() && stat.nlink === 1) return stat;
}

/** 只登记已交付正文引用或本次工具写出的本机文件，不扫描结果目录。 */
export function collectResultFiles(r: RunDetail, project = r.snapshot.projectRoot) {
  const files = new Map<string, ResultFile>();
  if (!r.receipt || !r.preview || r.state !== "succeeded") return [];
  const saved = path.dirname(r.receipt.target);
  const output = outputRoot(r);
  const base = project || r.snapshot.binding.folder || output;
  if (!base || (r.project && !project)) return [];
  let remaining = 96;
  function add(ref: string, tool = false) {
    if (!ref || ref.length > 2048 || !base || remaining-- <= 0) return;
    try {
      const name = tool ? ref : localPath(ref);
      const ext = path.extname(name).slice(1).toLowerCase();
      const mime = Object.hasOwn(types, ext)
        ? types[ext]
        : plain.test(ext)
          ? "text/plain"
          : office.test(ext)
            ? "application/octet-stream"
            : null;
      if (!mime) return;
      for (const dir of tool ? [base] : [saved, base]) {
        const file = path.resolve(dir, name);
        if (file === r.receipt?.target) continue;
        const found = files.get(file);
        if (found) {
          if (!found.refs.includes(ref)) found.refs.push(ref);
          return;
        }
        if (files.size >= 32) return;
        const stat = inspect(file, base, output);
        if (!stat) continue;
        const id = createHash("sha256").update(file).digest("hex").slice(0, 24);
        files.set(file, {
          id,
          name: path.basename(file),
          path: file,
          refs: [ref],
          mime,
          bytes: stat.size,
          modified: stat.mtimeMs,
        });
        return;
      }
    } catch {
      // 非法路径、已删除或无权读取的文件不影响主成果交付。
    }
  }
  const text = r.preview.text;
  for (const m of text.matchAll(
    /\]\(\s*(?:<([^>\n]+)>|((?:[^()\n]|\([^()\n]*\))+))\s*\)|<(?:video|source|img)\b[^>]*?\bsrc=["']([^"'\n]+)["']|`([^`\n]+)`/gi,
  )) {
    if (remaining <= 0) break;
    add((m[1] || m[2]?.replace(/\s+["'][^"']*["']$/, "") || m[3] || m[4]).trim());
  }
  for (const a of r.attempts) if (a.output && !a.error) for (const file of a.written ?? []) add(file, true);
  for (const m of text.matchAll(
    /(?:^|[\s：:])((?:[a-z]:[\\/]|\.?\.?\/)?[^\s<>"'`，。；：()\[\]]{1,512}\.[a-z0-9]{2,8})(?=$|[\s，。；、])/gim,
  )) {
    if (remaining <= 0) break;
    add(m[1]);
  }
  return [...files.values()];
}

/** 只允许按运行登记的文件标识读取，重新检查项目范围、链接及文件版本。 */
export function checkedResultFile(r: RunDetail, id: string, project?: string) {
  if (r.state !== "succeeded" || !r.receipt || r.cleanup === "deleting" || r.cleanup === "failed")
    throw Error("成果不可用");
  const output = outputRoot(r);
  const base = project || r.snapshot.binding.folder || output;
  if (!base || (r.project && !project) || (r.snapshot.projectRoot && r.snapshot.projectRoot !== project))
    throw Error("原项目不可用");
  const file = (r.resultFiles ?? collectResultFiles(r, project)).find((item) => item.id === id);
  if (!file) throw Error("成果文件不存在");
  const stat = inspect(file.path, base, output);
  if (!stat || stat.size !== file.bytes || stat.mtimeMs !== file.modified)
    throw Error("文件已变更、移动或删除，请在原目录查看");
  return file;
}

/** 仅在用户预览时读取二进制，避免在轮询运行状态时传输媒体。 */
export async function readResultFile(file: ResultFile) {
  if (!/^(video|audio)\//.test(file.mime)) throw Error("仅支持内嵌播放音视频");
  if (file.bytes > 256 * 1024 * 1024) throw Error("超过 256 MB，无法内嵌播放，请点击文件名查看");
  const handle = await fs.promises.open(file.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.bytes || stat.mtimeMs !== file.modified)
      throw Error("文件已变更，请在原目录查看");
    const data = await handle.readFile();
    return new Response(data, {
      headers: { "Content-Type": file.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  } finally {
    await handle.close();
  }
}
