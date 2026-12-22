import * as fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import type { Binding, RunDetail, Attempt } from "@jugglework/types/workflows";
import { zonedLocalToEpoch } from "../automation/schedule.js";

/** 仅供本机运行和剪贴板材料使用的受管目录。 */
export const root = () =>
  path.resolve(process.env.JUGGLEWORK_WORKFLOW_ROOT || path.join(os.homedir(), "Documents/JuggleWork/Workflows"));
const stat = (p: string) => fs.lstatSync(p, { throwIfNoEntry: false });
const digest = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
/** 判断目标是否位于指定目录内。 */
export const inside = (base: string, p: string) => {
  const rel = path.relative(base, p);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
};
/** 逐层检查目录，拒绝符号链接和非目录项。 */
export function directory(p: string, make = false) {
  if (!path.isAbsolute(p)) throw Error("请选择本机文件夹");
  const parent = path.dirname(p);
  if (parent !== p) directory(parent, make);
  let st = stat(p);
  if (!st && make) {
    fs.mkdirSync(p, { mode: 0o700 });
    st = stat(p);
  }
  if (st && (!st.isDirectory() || st.isSymbolicLink()) && !["/var", "/tmp"].includes(p))
    throw Error("路径包含链接或非目录，已停止操作");
}
/** 验证项目内目录和真实读写范围。 */
export function checkBinding(b: Binding, project: string | undefined, read: boolean, write: boolean) {
  const check = (p: string) => {
    if (!path.isAbsolute(p) || (project && !inside(project, p)) || inside(root(), p))
      throw Error("请选择项目内且位于执行目录之外的位置");
    directory(path.dirname(p));
  };
  if (read) {
    if (!b.file || !/\.(md|markdown)$/i.test(b.file)) throw Error("请选择 Markdown 文件");
    check(b.file);
    const st = stat(b.file);
    if (!st?.isFile() || st.size > 8 * 1024 * 1024) throw Error("文件不可读或超过 8 MiB");
    fs.accessSync(b.file, fs.constants.R_OK);
  }
  if (write) {
    if (b.folder) {
      check(b.folder);
      directory(b.folder);
      fs.accessSync(b.folder, fs.constants.W_OK);
    } else {
      directory(root());
      let parent = root();
      while (!stat(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
      fs.accessSync(parent, fs.constants.W_OK);
    }
    if (!b.filename?.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(b.filename) || !b.filename.endsWith(".md"))
      throw Error("请填写有效的 .md 文件名");
  }
}
/** 冻结统计区间和日期，使用原始计划时刻。 */
export function dates(ms: number, zone: string, days = 0) {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(ms);
  const d = new Date(day + "T00:00:00Z");
  const at = (offset: number) =>
    zonedLocalToEpoch(new Date(d.getTime() + offset * 86400000).toISOString().slice(0, 10) + "T00:00", zone);
  const monday = -(d.getUTCDay() + 6) % 7;
  const from = days === 0 ? at(monday - 7) : days === -1 ? at(1 - d.getUTCDate()) : at(1 - days);
  return {
    day,
    range: [new Date(from).toISOString(), new Date(days === 0 ? at(monday) : ms).toISOString()] as [string, string],
  };
}
/** 计算不覆盖已有文件的实际目标。 */
export function destination(b: Binding, day: string, run: string) {
  const folder = b.folder ? path.join(b.folder, day) : path.join(run, "outputs");
  try {
    directory(folder);
  } catch {
    throw Error(
      b.folder
        ? "无法使用保存位置中的 " + day + " 目录，请检查权限、同名文件或链接"
        : "默认成果目录不可用，请检查权限或更换保存位置",
    );
  }
  const name = b.filename!.slice(0, -3);
  let file = path.join(folder, name + ".md");
  for (let n = 2; stat(file); n++) file = path.join(folder, name + " (" + n + ").md");
  return file;
}
/** 每次运行独立分配目录，测试与正式结果分离。 */
export function runFolder(flow: string, id: string, test: boolean) {
  return path.join(root(), flow, (test ? "test_" : "run_") + id);
}
/** 记录操作清单后才写入本次尝试。 */
export function artifact(r: RunDetail, a: Attempt, name: string, value: unknown, save: () => void) {
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(a.id)) throw Error("步骤标识无效");
  const relative = path.join("steps", a.id, "attempt-" + a.n, name + ".json");
  const file = path.join(r.folder, relative);
  a.files.push(relative);
  save();
  directory(path.dirname(file), true);
  fs.writeFileSync(file, JSON.stringify(value), { flag: "wx", mode: 0o600 });
}
/** 先登记意图，再用同目录独占临时文件与硬链接完成不覆盖交付。 */
export function deliver(r: RunDetail, save: () => void) {
  const target = r.target!,
    text = r.preview!.text,
    folder = path.dirname(target);
  directory(folder, true);
  const temp = path.join(folder, ".jw-" + randomUUID() + ".tmp");
  const intent = { temp, target, digest: digest(text) };
  r.intent = intent;
  save();
  try {
    fs.writeFileSync(temp, text, { flag: "wx", mode: 0o600, flush: true });
    fs.linkSync(temp, target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST" && stat(target) && stat(temp)) {
      fs.unlinkSync(temp);
      delete r.intent;
      save();
      return false;
    }
    throw e;
  }
  if (digest(fs.readFileSync(target)) !== intent.digest) throw Error("请核对保存状态");
  r.receipt = { target, bytes: Buffer.byteLength(text), digest: intent.digest, finishedAt: Date.now() };
  save();
  fs.unlinkSync(temp);
  delete r.intent;
  save();
  return true;
}
// 临时链接与成果共享同一文件，不重复统计字节，也不凭文件名或相同内容删除独立文件。
function deliveryLink(r: RunDetail) {
  const { intent, receipt } = r;
  if (!intent || !receipt || receipt.target !== intent.target || receipt.digest !== intent.digest) return;
  const { target, temp } = intent;
  if (
    temp === target ||
    path.dirname(temp) !== path.dirname(target) ||
    !/^\.jw-[a-f0-9-]+\.tmp$/.test(path.basename(temp))
  )
    throw Error("临时文件位置异常");
  directory(path.dirname(target));
  const file = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
  const link = fs.lstatSync(temp, { bigint: true, throwIfNoEntry: false });
  if (link && file?.isFile() && link.isFile() && file.ino && file.ino === link.ino && file.dev === link.dev)
    return temp;
}

/** 核对回执后移除本次交付的临时硬链接，保留用户替换过的同名文件。 */
export function finishRecoveredDelivery(r: RunDetail) {
  if (!r.intent) return;
  try {
    const temp = deliveryLink(r);
    if (temp) fs.unlinkSync(temp);
    delete r.intent;
  } catch {
    // 已有回执不重复交付，保留清单供清理时重试。
  }
}
/** 读取前复核外部成果，不以同名文件替代原结果。 */
export function resultFile(r: RunDetail) {
  if (!r.receipt) return { status: "未交付" };
  const { target, digest: expected, bytes } = r.receipt;
  try {
    directory(path.dirname(target));
    const st = stat(target);
    if (!st) return { status: "文件已移动或删除" };
    if (!st.isFile() || st.size !== bytes) return { status: "文件已变更" };
    const raw = fs.readFileSync(target);
    if (digest(raw) !== expected) return { status: "文件已变更" };
    return { status: "已保存", text: raw.toString("utf8") };
  } catch {
    return { status: "文件不可读" };
  }
}
/** 校验清单，禁止递归删除未知内容或沿符号链接访问。 */
export function reclaim(r: RunDetail, remove = false) {
  if (r.state === "skipped") return 0;
  if (r.folder !== runFolder(r.workflowId, r.id, r.mode !== "formal")) throw Error("执行目录已变更");
  directory(r.folder);
  const allowed = new Set(r.attempts.flatMap((a) => a.files)),
    files: string[] = [],
    dirs: string[] = [];
  for (const id of Object.keys(r.snapshot.materialFiles ?? {})) allowed.add(path.join("materials", id + ".json"));
  let keepOutputs = false;
  let bytes = 0;
  function walk(p: string) {
    for (const item of fs.readdirSync(p, { withFileTypes: true })) {
      const file = path.join(p, item.name),
        relative = path.relative(r.folder, file);
      // 默认成果属于用户，清理只核对目录本身，不遍历或删除其中的内容。
      if (relative === "outputs" && item.isDirectory() && r.mode === "formal" && !r.snapshot.binding.folder) {
        keepOutputs = true;
        continue;
      }
      if (item.isDirectory() && [...allowed].some((k) => k.startsWith(relative + path.sep))) walk(file);
      else if (item.isFile() && allowed.has(relative)) {
        files.push(file);
        const st = fs.lstatSync(file);
        if (st.nlink === 1) bytes += st.size;
      } else throw Error("存在未登记的文件或链接，请检查执行目录");
    }
    if (p !== r.folder || !keepOutputs) dirs.push(p);
  }
  if (stat(r.folder)) walk(r.folder);
  const temp = deliveryLink(r);
  if (temp) files.push(temp);
  if (remove) {
    for (const f of files) fs.unlinkSync(f);
    for (const d of dirs) fs.rmdirSync(d);
  }
  return bytes;
}
