import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  materialRef,
  type Binding,
  type MaterialInfo,
  type MaterialRef,
  type MaterialPreview,
  type StepMaterials,
  type Snapshot,
  type RunDetail,
  type ModelInput,
  type Model,
} from "@jugglework/types/workflows";
import { directory, inside, root, runFolder } from "./files.js";
import type { WorkflowStore } from "./repository.js";

const MiB = 1024 * 1024;
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const copies = (scope: string) => path.join(root(), ".materials", hash(scope));
const textFile =
  /\.(md|markdown|txt|csv|tsv|json|jsonl|yaml|yml|log|xml|html|css|js|jsx|ts|tsx|py|go|java|kt|swift|rs|c|cpp|h|sql|toml|vue)$/i;
const imageFile = /\.(png|jpe?g|webp|gif)$/i;
const supported = (name: string) => imageFile.test(name) || textFile.test(name) || /\.pdf$/i.test(name);
export type MaterialData = MaterialInfo & { text?: string; url?: string };
export type Prepared = Record<string, MaterialData[]>;

function decode(name: string, raw: Buffer): MaterialData {
  const info = { name, bytes: raw.length };
  if (!raw.length) throw Error(name + " 为空，请选择有内容的文件");
  if (textFile.test(name)) {
    if (raw.length > 128 * 1024) throw Error(name + " 超过 128 KiB，请拆分文本");
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      if (text.includes("\0") || !text.trim()) throw Error();
      return { ...info, mime: "text/plain", text };
    } catch {
      throw Error(name + " 需要包含有效的 UTF-8 文本");
    }
  }
  const mime = raw.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    ? "image/png"
    : raw[0] === 255 && raw[1] === 216 && raw[2] === 255
      ? "image/jpeg"
      : /^GIF8[79]a/.test(raw.toString("ascii", 0, 6))
        ? "image/gif"
        : raw.toString("ascii", 0, 4) === "RIFF" && raw.toString("ascii", 8, 12) === "WEBP"
          ? "image/webp"
          : raw.toString("ascii", 0, 5) === "%PDF-"
            ? "application/pdf"
            : "";
  if (!mime || mime.startsWith("image/") !== imageFile.test(name))
    throw Error(name + " 格式不受支持或内容与扩展名不符");
  return { ...info, mime, url: "data:" + mime + ";base64," + raw.toString("base64") };
}
/** 剪贴板中没有可复用路径的材料按当前账号保存副本，引用不含正文。 */
export function pasteMaterial(scope: string, name: string, data: string): MaterialRef {
  if (
    typeof data !== "string" ||
    data.length > 12 * MiB ||
    typeof name !== "string" ||
    !supported(name) ||
    /[\\/\0]/.test(name)
  )
    throw Error("请选择图片、PDF 或文本文件");
  const raw = Buffer.from(data, "base64");
  if (raw.length > 8 * MiB) throw Error("单个附件不能超过 8 MiB");
  decode(name, raw);
  const ref = materialRef.parse({ kind: "paste", id: randomUUID(), name, digest: hash(raw) });
  if (ref.kind !== "paste") throw Error("无法保存材料");
  directory(copies(scope), true);
  fs.writeFileSync(path.join(copies(scope), ref.id), raw, { mode: 0o600, flag: "wx" });
  return ref;
}
/** 统计当前账号受管的粘贴副本，不遍历用户选择的源目录。 */
export function materialBytes(scope: string) {
  const folder = copies(scope);
  directory(folder);
  if (!fs.existsSync(folder)) return 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
    const stat = fs.lstatSync(path.join(folder, entry.name), { throwIfNoEntry: false });
    if (stat?.isFile() && stat.nlink === 1) bytes += stat.size;
  }
  return bytes;
}
/** 回收未保存、已移除的剪贴板副本，为撤销和未关闭的编辑窗口保留一天。 */
export function collectCopies(store: WorkflowStore, released?: Set<string>) {
  const folder = copies(store.scope);
  directory(folder);
  if (!fs.existsSync(folder)) return;
  const used = new Set<string>();
  // 未保存的候选同样需要保留用户选入的粘贴材料。
  for (const row of store.db.all<{ data: string }>(
    "SELECT data FROM workflow_candidate WHERE scope=? AND json_extract(data,'$.saved') IS NULL AND json_extract(data,'$.next') IS NULL",
    [store.scope],
  )) {
    const binding: Binding = JSON.parse(row.data).binding;
    for (const refs of Object.values(binding.materials ?? {}))
      for (const ref of refs) if (ref.kind === "paste") used.add(ref.id);
  }
  for (const w of store.all()) {
    if (w.deleted) continue;
    for (const b of [w.binding, w.active?.binding]) {
      if (!b) continue;
      for (const inputs of [b, ...Object.values(b.projects ?? {})])
        for (const list of Object.values(inputs.materials ?? {}))
          for (const ref of list) if (ref.kind === "paste") used.add(ref.id);
    }
  }
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[a-f0-9-]{36}$/.test(entry.name) || used.has(entry.name)) continue;
    const p = path.join(folder, entry.name);
    if (released ? released.has(entry.name) : fs.lstatSync(p).mtimeMs < Date.now() - 86400000) fs.unlinkSync(p);
  }
}
/** 校验本机引用，删除节点时同时解除所有项目中的绑定。 */
export function normalizeMaterials(b: Binding, ids: Set<string>) {
  for (const input of [b, ...Object.values(b.projects ?? {})]) {
    if (!input.materials) continue;
    const result: StepMaterials = {};
    for (const [id, items] of Object.entries(input.materials)) {
      if (!ids.has(id)) continue;
      if (!Array.isArray(items) || items.length > 20) throw Error("每步最多添加 20 个材料标签");
      if (items.length)
        result[id] = items.map((item) => {
          const parsed = materialRef.safeParse(item);
          if (!parsed.success) throw Error("材料引用无效，请重新添加");
          return parsed.data;
        });
    }
    if (Object.keys(result).length) input.materials = result;
    else delete input.materials;
  }
}
function resolve(scope: string, ref: MaterialRef, project?: string) {
  if (ref.kind === "paste") return path.join(copies(scope), ref.id);
  if (!path.isAbsolute(ref.path)) throw Error("请选择本机文件或文件夹");
  const p = path.normalize(ref.path);
  if (inside(root(), p) || (project && !inside(project, p))) throw Error("材料需位于当前项目内、工作流执行目录外");
  if (p === path.parse(p).root) throw Error("请选择具体文件夹");
  return p;
}
function scan(scope: string, ref: MaterialRef, project?: string) {
  const p = resolve(scope, ref, project);
  directory(path.dirname(p));
  const st = fs.lstatSync(p, { throwIfNoEntry: false });
  const name = ref.kind === "paste" ? ref.name : path.basename(p);
  if (!st) throw Error("找不到 " + name + "，请重新选择");
  if (st.isSymbolicLink()) throw Error("不能使用符号链接");
  const list: { file: string; name: string }[] = [];
  let skipped = 0,
    visited = 0;
  if (ref.kind === "folder") {
    if (!st.isDirectory()) throw Error("文件夹已变更，请重新选择");
    const since =
      ref.period === "today" ? new Date().setHours(0, 0, 0, 0) : ref.period === "week" ? Date.now() - 7 * 86400000 : 0;
    const options = ref;
    function walk(dir: string) {
      const stream = fs.opendirSync(dir);
      try {
        for (let entry; (entry = stream.readSync());) {
          if (++visited > 3000) throw Error("目录超过 3000 项，请缩小范围");
          const file = path.join(dir, entry.name);
          if (entry.name.startsWith(".") || entry.isSymbolicLink() || inside(root(), file)) {
            skipped++;
            continue;
          }
          if (entry.isDirectory() && options.recursive) {
            walk(file);
            continue;
          }
          if (
            !entry.isFile() ||
            !supported(file) ||
            (options.filter === "image" && !imageFile.test(file)) ||
            (options.filter === "markdown" && !/\.(md|markdown)$/i.test(file)) ||
            (since && fs.lstatSync(file).mtimeMs < since)
          ) {
            skipped++;
            continue;
          }
          list.push({ file, name: path.join(name, path.relative(p, file)) });
          if (list.length > 50) throw Error("文件夹超过 50 份材料，请缩小范围");
        }
      } finally {
        stream.closeSync();
      }
    }
    walk(p);
    list.sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) throw Error(name + " 中没有符合条件的文件");
  } else {
    if (!st.isFile() || !supported(name)) throw Error("请选择 PNG、JPEG、GIF、WebP、PDF 或 UTF-8 文本文件");
    list.push({ file: p, name });
  }
  return { list, skipped };
}
const meta = ({ name, mime, bytes }: MaterialData) => ({ name, mime, bytes });
function read(file: string, name: string, ref: MaterialRef) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.size > 8 * MiB) throw Error(name + " 不可用或超过 8 MiB");
  const raw = fs.readFileSync(file);
  if (ref.kind === "paste" && hash(raw) !== ref.digest) throw Error(name + " 副本已变化，请重新粘贴");
  return decode(name, raw);
}
/** 预览仅返回相对文件名与大小，单个附件按需返回缩略来源或文本。 */
export function previewMaterial(
  scope: string,
  raw: unknown,
  project?: string,
  detail = false,
  detect = false,
): MaterialPreview {
  const value = materialRef.safeParse(raw);
  if (!value.success) throw Error("材料格式有误，请重新选择");
  let ref = value.data;
  if (detect && ref.kind === "file") {
    const p = resolve(scope, ref, project);
    directory(path.dirname(p));
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory()) ref = { kind: "folder", path: ref.path };
  }
  // 先允许选中目录，再在标签预览中调整递归和过滤。空目录和过大目录仍由运行前检查拦截。
  if (detect && ref.kind === "folder") {
    const folder = resolve(scope, ref, project);
    directory(folder);
    if (!fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw Error("文件夹不可用，请重新选择");
    return { ref, files: [], skipped: 0 };
  }
  const { list, skipped } = scan(scope, ref, project);
  const files: MaterialInfo[] = [];
  let url: string | undefined,
    text: string | undefined,
    bytes = 0;
  for (const item of list) {
    const data = read(item.file, item.name, ref);
    if ((bytes += data.bytes) > 12 * MiB) throw Error("材料超过 12 MiB，请缩小范围");
    files.push(meta(data));
    if (ref.kind !== "folder" && detail) {
      url = data.url;
      text = data.text;
    }
  }
  return { ref, files, skipped, url, text };
}
/** 同一节点内按实际文件去重。准备阶段一次读完，后续重试不再读取外部路径。 */
export function prepareMaterials(scope: string, refs: MaterialRef[], project?: string) {
  const seen = new Set<string>(),
    items: MaterialData[] = [];
  let total = 0;
  for (const ref of refs) {
    for (const { file, name } of scan(scope, ref, project).list) {
      const key = ref.kind === "paste" ? ref.digest : file;
      if (seen.has(key)) continue;
      seen.add(key);
      const data = read(file, name, ref);
      if ((total += data.bytes) > 12 * MiB || items.length >= 50)
        throw Error("每步最多 50 份材料、合计 12 MiB，请缩小范围");
      items.push(data);
    }
  }
  return items;
}
/** 启动前按接收模型检查多模态能力和累计上下文预算。 */
export function checkMaterialModel(
  model: Model,
  limits: ModelInput[] | undefined,
  files: MaterialInfo[],
  tokens: number,
) {
  const cap = limits?.find((c) => c.providerID === model.providerID && c.modelID === model.modelID);
  if (files.some((f) => f.mime.startsWith("image/")) && !cap?.image)
    throw Error("当前模型不支持图片，请更换模型或移除图片");
  if (files.some((f) => f.mime === "application/pdf") && !cap?.pdf)
    throw Error("当前模型不支持 PDF，请更换模型或移除 PDF");
  const sum =
    tokens +
    files.reduce(
      (n, f) =>
        n +
        (f.mime === "text/plain"
          ? Math.ceil(f.bytes / 2)
          : f.mime === "application/pdf"
            ? Math.max(4000, Math.ceil(f.bytes / 16))
            : 1600),
      0,
    );
  if (sum > Math.min(65536, (cap?.context ?? 65536) * 0.8)) throw Error("材料预计超出上下文预算，请减少材料或拆分步骤");
  return sum;
}
/** 在启动前登记快照清单。运行记录仅保存摘要和完整性校验值。 */
export function describeMaterials(snapshot: Snapshot, prepared: Prepared) {
  if (!Object.keys(prepared).length) return;
  snapshot.materialFiles = Object.fromEntries(
    Object.entries(prepared).map(([id, items]) => [
      id,
      { files: items.map(meta), digest: hash(JSON.stringify(items)) },
    ]),
  );
}
function snapshotPath(r: RunDetail, id: string) {
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(id) || r.folder !== runFolder(r.workflowId, r.id, r.mode !== "formal"))
    throw Error("材料目录无效");
  return path.join(r.folder, "materials", id + ".json");
}
/** 在受管目录内独占写入新运行的材料，后续清理复用运行清单。 */
export function freezeMaterials(r: RunDetail, prepared: Prepared) {
  for (const [id, data] of Object.entries(prepared)) {
    const p = snapshotPath(r, id);
    directory(path.dirname(p), true);
    fs.writeFileSync(p, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  }
}
/** 只读取当前步骤的冻结内容。丢失或被替换时禁止静默转用新文件。 */
export function frozenMaterials(r: RunDetail, id: string): MaterialData[] {
  const info = r.snapshot.materialFiles?.[id];
  if (!info) return [];
  const p = snapshotPath(r, id);
  directory(path.dirname(p));
  const st = fs.lstatSync(p, { throwIfNoEntry: false });
  if (!st?.isFile() || st.size > 24 * MiB) throw Error("材料快照不可用，请新建运行");
  const data = fs.readFileSync(p);
  if (hash(data) !== info.digest) throw Error("材料快照已变化，请新建运行");
  return JSON.parse(data.toString("utf8"));
}
