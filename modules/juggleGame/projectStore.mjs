import { constants } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { injectGameRemixStateHtml, normalizePersistedRemixState } from "./game-remix-inject.ts";
import { LEGACY_MARKER, LEGACY_ROOT_DIRECTORY } from "./legacy-names.mjs";
import { publicTemplate, readTemplateManifest, resolveTemplate, verifyTemplates } from "./templateLibrary.mjs";
import { exportArtifacts, exportFormats, exportIssues, inlinePlayable, projectHas } from "./exportPlan.mjs";
import { zip } from "./zip.mjs";

const moduleRoot = path.dirname(fileURLToPath(import.meta.url));
const templatesRoot = path.join(moduleRoot, "templates");
const rootName = "JuggleGame";
/**
 * The shape of a project card on disk. A card written without a version is the
 * current one (templates ship without it), and a card with a higher version was
 * written by a newer app: this build can read it but must not write over it,
 * because it does not know which fields that version added.
 */
export const projectFormatVersion = 1;
const cardFormat = card => (Number.isInteger(card?.schemaVersion) ? card.schemaVersion : projectFormatVersion);
const marker = ".jugglework-jugglegame-v1";
const evidenceFile = ".jugglework-evidence.json";
// Diagnostics sit beside the projects so they can never alter a revision or ship in an export.
const diagnostics = { shots: 12, bytes: 12 * 1024 * 1024 };
/** A 2160px PNG cover of a rendered scene stays well under this; anything larger is not a cover. */
const maxCoverBytes = 8 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// A backup says what it is, so nobody mistakes it for something to hand to a player.
const backupNotice = "JuggleGame 工程备份：包含卡片元数据与设计文件，用于迁移与继续编辑。\n这不是分发件，不能直接交给玩家运行。\n";
const states = new Set(["draft", "building", "ready", "failed"]);
const maxFile = 16 * 1024 * 1024;
const maxTree = 64 * 1024 * 1024;
const maxBatch = 8 * 1024 * 1024;
// Files above this size are hashed in chunks so a large asset never lands in memory twice.
const streamThreshold = 2 * 1024 * 1024;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const briefLimit = 4000;
const threeDee = /\b3d\b|三维|立体|第一人称|third[- ]person|three\.js|webgl/i;

// Paths that describe the project but never reach the playable origin.
const metadataPaths = new Set(["game.json", evidenceFile]);
const isMetadata = name => metadataPaths.has(name) || name.startsWith("design/") || name.endsWith(".md");
const isPlayable = name => !isMetadata(name) && !name.split("/").some(part => part.startsWith("."));

async function checkedDirectory(directory) {
  if (await realpath(directory) !== directory || !(await lstat(directory)).isDirectory()) {
    throw new Error("项目目录已移动或包含符号链接");
  }
}

/**
 * Stable codes for callers that must branch on the failure instead of matching prose.
 * The message stays human readable; the code is what tests and the tool bridge assert on.
 */
const codeRules = [
  [/^工程在服务之外被修改过/, "GAME_EXTERNAL_EDIT"],
  [/^工程已被修改|^工程在导出过程中被修改|^项目已修改/, "GAME_REVISION_CONFLICT"],
  [/^模板不存在/, "GAME_TEMPLATE_NOT_FOUND"],
  [/^模板清单|^模板重复|^模板 id 无效|^模板缺少|^模板目录包含链接|^无法读取模板清单/, "GAME_MANIFEST_INVALID"],
  [/^无效的游戏项目|^游戏卡片与项目目录不一致/, "GAME_NOT_FOUND"],
  [/^无效的项目状态/, "GAME_STATUS_INVALID"],
  [/^请先写下|^创意描述不得超过/, "GAME_BRIEF_INVALID"],
  [/^请输入 1 至 100 字/, "GAME_TITLE_INVALID"],
  [/^没有需要修改的元数据/, "GAME_INPUT_INVALID"],
  [/^船速范围/, "GAME_TUNE_INVALID"],
  [/^无效的会话标识/, "GAME_SESSION_INVALID"],
  [/^导出前校验失败/, "GAME_EXPORT_BLOCKED"],
  [/^工程超过|^预览资源超过/, "GAME_PROJECT_TOO_LARGE"],
  [/^无法读取|^项目目录已移动|^项目文件读取期间|^项目包含链接/, "GAME_PROJECT_UNREADABLE"],
  [/^无效的文件名|^没有需要写入|^单次最多写入|^单次写入不得超过|^单个文件不得超过|^请使用元数据接口|^不能删除项目元数据/, "GAME_FILE_REJECTED"],
  [/^工程格式版本|^工程由更高版本/, "GAME_FORMAT_TOO_NEW"],
  [/^工作区已有同名 JuggleGame 目录/, "GAME_LEGACY_CONFLICT"],
  [/^未知游戏操作/, "GAME_UNKNOWN_ACTION"],
];

export function gameErrorCode(message) {
  if (typeof message !== "string") return "GAME_FAILED";
  for (const [pattern, code] of codeRules) if (pattern.test(message)) return code;
  return "GAME_FAILED";
}

async function readRegular(file, limit) {
  if (await realpath(file) !== file) throw new Error("无法读取链接文件");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new Error("无法读取项目文件");
    const bytes = await handle.readFile();
    if (bytes.length !== info.size) throw new Error("项目文件读取期间发生变化，请重试");
    return bytes;
  } finally { await handle.close(); }
}

async function exists(target) {
  return await lstat(target).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

/** First meaningful line of a brief, used as the default project title. */
function starterTitle(brief) {
  const line = brief.split(/\r?\n/).map(part => part.trim()).find(Boolean) ?? "";
  const cleaned = line.replace(/^#+\s*/, "").replace(/[。．.!！?？;；,，、:：]+$/u, "").trim();
  return (cleaned || "未命名游戏").slice(0, 60);
}

function safeRelative(name) {
  if (typeof name !== "string" || !name.trim()) throw new Error("无效的文件名");
  const normalized = name.split("\\").join("/");
  if (normalized.startsWith("/") || path.isAbsolute(normalized)) throw new Error("无效的文件名：" + name);
  const parts = normalized.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part.startsWith("."))) {
    throw new Error("无效的文件名：" + name);
  }
  return parts.join("/");
}

const licenseFile = name => /^(?:NOTICE\.txt|LICENSE(?:\.txt|\.md)?)$/i.test(name);
const webAsset = /\.(?:html?|css|js|mjs|json|txt|md|png|jpe?g|gif|webp|svg|avif|ico|wav|ogg|mp3|m4a|aac|flac|webm|mp4|woff2?|ttf|otf|glb|gltf|bin|wasm)$/i;

async function stageBlank(stage, brief) {
  const text = brief.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const files = {
    "game.json": JSON.stringify({ description: brief }),
    "index.html": `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>等待创作</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main><h1>等待创作</h1><h2>游戏需求</h2><p>${text}</p></main>
  <script src="client.js"></script>
</body>
</html>\n`,
    "style.css": `body { margin: 0; font: 1rem/1.6 system-ui, sans-serif; }
main { max-width: 40rem; margin: 8vh auto; padding: 0 1rem; }
p { white-space: pre-wrap; overflow-wrap: anywhere; }\n`,
    "client.js": "// 在这里实现游戏画面、交互和自检。\n",
    "logic.js": "// 在这里实现游戏规则。\n",
  };
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(stage, name), content, { flag: "wx" });
}

// Main verifies the archive digest. These are unpacked files, not the archive bytes.
async function stageVerified(stage, templateId, verified) {
  const { entry, files } = verified ?? {};
  if (typeof templateId !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(templateId) ||
      entry?.id !== templateId || entry.kind !== "template" ||
      !(typeof entry.version === "string" && entry.version.trim() || Number.isSafeInteger(entry.version) && entry.version > 0) ||
      typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(entry.sha256) ||
      !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || typeof entry.license !== "string" || !entry.license.trim() ||
      !Array.isArray(files) || files.length > 4096) throw new Error("模板清单格式无效");

  const seen = new Set();
  const required = new Set(["game.json", "index.html", "NOTICE.txt"]);
  let total = 0;
  for (const file of files) {
    const name = safeRelative(file?.name);
    const key = name.toLowerCase();
    if (name !== file.name || seen.has(key) || /[<>:"|?*\x00-\x1f]/.test(name) ||
        name.split("/").some(part => /[. ]$|^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part)) ||
        (!webAsset.test(name) && !licenseFile(name)) || /(?:^|\/)(?:package\.json|desktop\.ini|autorun\.inf)$/.test(key) ||
        key === "project-backup.txt" || !(file.data instanceof Uint8Array)) {
      throw new Error("无效的文件名或模板数据：" + name);
    }
    seen.add(key);
    if (required.delete(name) && !file.data.byteLength) throw new Error("模板缺少文件内容：" + name);
    if (file.data.byteLength > maxFile) throw new Error("单个文件不得超过 16 MiB：" + name);
    total += file.data.byteLength;
    if (total > maxTree) throw new Error("工程超过 64 MiB");
    const target = path.join(stage, name);
    await mkdir(path.dirname(target), { recursive: true });
    await checkedDirectory(path.dirname(target));
    await writeFile(target, file.data, { flag: "wx" });
  }
  if (required.size) throw new Error("模板缺少文件：" + [...required].join(", "));
  return { templateVersion: entry.version, templateSha256: entry.sha256, templateLicense: entry.license };
}

/** Walks the project tree, rejecting links and skipping transient dotfiles. */
async function walk(directory, prefix = "") {
  const names = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const name = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) throw new Error("项目包含链接文件：" + name);
    if (entry.isDirectory()) names.push(...await walk(path.join(directory, entry.name), name));
    else if (entry.isFile()) names.push(name);
  }
  return names.sort((a, b) => a.localeCompare(b));
}

export async function createProjectStore(workspace) {
  const base = await realpath(workspace);
  const root = path.join(base, rootName);
  const legacyRoot = path.join(base, LEGACY_ROOT_DIRECTORY);
  let legacyIgnored = false;

  if (await exists(legacyRoot)) {
    // Pre-rename projects are dropped on purpose: this module has no migration.
    if (!(await discardLegacyRoot(legacyRoot))) legacyIgnored = true;
  }
  if (!(await exists(root))) {
    const stage = await mkdtemp(path.join(base, ".jugglegame-init-"));
    try {
      await writeFile(path.join(stage, marker), "1\n");
      await mkdir(path.join(stage, "games"));
      await rename(stage, root).catch(error => {
        if (!["ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
      });
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
  const games = path.join(root, "games");
  async function checkRoot() {
    await checkedDirectory(root);
    const content = await readRegular(path.join(root, marker), 8).then(bytes => bytes.toString()).catch(() => "");
    if (content !== "1\n") throw new Error("工作区已有同名 JuggleGame 目录，请先调整目录名称");
  }
  await checkRoot();
  await mkdir(games, { recursive: true });
  await checkedDirectory(games);

  const hashCache = new Map();
  let manifestPromise;
  // Observable counters for the revision budget (task 3.2); read via handle.metrics().
  const metrics = { revisions: 0, files: 0, hashed: 0, cached: 0, lastMs: 0 };
  // Verified once per process: a tampered template must never reach a copy.
  const manifest = () => (manifestPromise ??= readTemplateManifest(templatesRoot)
    .then(async loaded => { await verifyTemplates(templatesRoot, loaded); return loaded; }));

  /** Chunked digest for large files; rejects links and any size change during the read. */
  async function digestStreaming(file, size) {
    if (await realpath(file) !== file) throw new Error("无法读取链接文件");
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size !== size) throw new Error("无法读取项目文件");
      const hash = createHash("sha256");
      const chunk = Buffer.allocUnsafe(1024 * 1024);
      let position = 0;
      while (position < size) {
        const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - position), position);
        if (bytesRead <= 0) throw new Error("项目文件读取期间发生变化，请重试");
        hash.update(chunk.subarray(0, bytesRead));
        position += bytesRead;
      }
      return hash.digest("hex");
    } finally { await handle.close(); }
  }

  async function fingerprint(file, cache = hashCache) {
    const info = await lstat(file);
    const cached = cache.get(file);
    if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) { metrics.cached++; return cached.hash; }
    const hash = info.size > streamThreshold
      ? await digestStreaming(file, info.size)
      : digest(await readRegular(file, maxFile));
    metrics.hashed++;
    cache.set(file, { size: info.size, mtimeMs: info.mtimeMs, hash });
    return hash;
  }

  /** Content digest of the whole project tree; independent of timestamps and order. */
  async function revisionsOf(directory, cache = hashCache) {
    const started = Date.now();
    const names = await walk(directory);
    const hash = createHash("sha256");
    const source = createHash("sha256");
    let total = 0;
    for (const name of names) {
      const size = (await lstat(path.join(directory, ...name.split("/")))).size;
      total += size;
      if (total > maxTree) throw new Error("工程超过 64 MiB，无法计算修订");
      const line = name + "\0" + size + "\0" + await fingerprint(path.join(directory, ...name.split("/")), cache) + "\n";
      hash.update(line);
      if (isPlayable(name)) source.update(line);
    }
    metrics.revisions++;
    metrics.files = names.length;
    metrics.lastMs = Date.now() - started;
    return { revision: hash.digest("hex"), sourceRevision: source.digest("hex") };
  }

  async function readEvidence(directory) {
    const bytes = await readRegular(path.join(directory, evidenceFile), 256 * 1024).catch(() => null);
    if (!bytes) return {};
    try {
      const parsed = JSON.parse(bytes.toString());
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch { return {}; }
  }

  /** Evidence is merged, not replaced: validation must not erase playtest results. */
  async function writeEvidence(directory, patch) {
    const merged = { ...await readEvidence(directory), ...patch };
    const temp = path.join(directory, ".evidence-" + randomUUID());
    try {
      await writeFile(temp, JSON.stringify(merged, null, 2), { flag: "wx" });
      await rename(temp, path.join(directory, evidenceFile));
    } finally { await rm(temp, { force: true }); }
  }

  /**
   * Playtest screenshots are evidence for a human, not part of the game. They live beside the
   * projects, never inside one: writing them into the tree would change the revision the very
   * conclusion is pinned to, and they must not reach an exported package.
   */
  async function writeDiagnostics(id, input) {
    const shots = Array.isArray(input.screenshots) ? input.screenshots.slice(0, diagnostics.shots) : [];
    const approved = shots.filter(shot => typeof shot?.data === "string" && shot.data.length > 0);
    const sheet = typeof input.sheet === "string" && input.sheet.length > 0 && approved.length > 1 ? input.sheet : null;
    const total = approved.reduce((sum, shot) => sum + shot.data.length, 0) + (sheet?.length ?? 0);
    if (total > diagnostics.bytes) {
      return { screenshots: [], sheet: null, directory: null, skipped: "诊断截图超过体积上限，未写入" };
    }
    if (!approved.length) return { screenshots: [], sheet: null, directory: null };
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const directory = path.join(root, "diagnostics", id, stamp);
    await mkdir(directory, { recursive: true });
    const written = [];
    for (const [index, shot] of approved.entries()) {
      const name = "shot-" + (index + 1) + ".png";
      await writeFile(path.join(directory, name), Buffer.from(shot.data, "base64"));
      written.push({ label: typeof shot.label === "string" ? shot.label.slice(0, 64) : name, file: path.join(directory, name) });
    }
    let sheetFile = null;
    if (sheet) {
      sheetFile = path.join(directory, "contact-sheet.png");
      await writeFile(sheetFile, Buffer.from(sheet, "base64"));
    }
    return { screenshots: written, sheet: sheetFile, directory };
  }

  /**
   * Records what an automatic playtest observed for one revision. The conclusion is pinned to that
   * revision: a later edit makes it stale instead of silently upgrading it to "verified".
   */
  async function recordPlaytest(input) {
    const { dir, project } = await metadata(input.id);
    if (typeof input.revision !== "string" || !/^[0-9a-f]{64}$/i.test(input.revision)) {
      throw new Error("试玩结论必须绑定修订");
    }
    const failures = Array.isArray(input.failures) ? input.failures : [];
    const warnings = Array.isArray(input.warnings) ? input.warnings : [];
    const selfTests = input.selfTests && Number.isInteger(input.selfTests.total)
      ? {
        total: input.selfTests.total,
        failed: Array.isArray(input.selfTests.failed) ? input.selfTests.failed.slice(0, 64) : [],
      }
      : undefined;
    const ms = Number.isFinite(input.ms) ? Math.max(0, Math.round(input.ms)) : 0;
    const environment = input.environment && typeof input.environment === "object" ? input.environment : {};
    const diagnostics = await writeDiagnostics(input.id, input);
    const entry = {
      // A run that could not observe anything is not a failed game; it is an unverified one.
      ok: input.ok === true,
      verified: input.verified !== false,
      // A person watching the game and a script driving it are different evidence, so the record
      // says which one this was instead of letting the UI guess.
      via: input.via === "human" ? "human" : "auto",
      // A conclusion for an older revision is stored as-is; readers see it as stale.
      revision: input.revision,
      current: input.revision === project.revision,
      at: new Date().toISOString(),
      ms,
      environment,
      failures,
      warnings,
      screenshots: diagnostics.screenshots.map(shot => shot.file),
      ...(selfTests ? { selfTests } : {}),
      sheet: diagnostics.sheet,
      ...(diagnostics.skipped ? { skipped: diagnostics.skipped } : {}),
    };
    await writeEvidence(dir, { playtest: entry });
    return { project: (await metadata(input.id)).project, playtest: entry };
  }

  /**
   * A simulation is evidence about rules, not about pixels. It is stored beside the playtest
   * conclusion and never merged with it: "the rules say player 1 wins" cannot stand in for "the
   * game renders and responds", and the reverse is equally true.
   */
  async function recordSimulation(input) {
    const { dir, project } = await metadata(input.id);
    if (typeof input.revision !== "string" || !/^[0-9a-f]{64}$/i.test(input.revision)) {
      throw new Error("规则模拟结论必须绑定修订");
    }
    const entry = {
      ok: input.ok === true,
      over: input.over === true,
      winners: Array.isArray(input.winners) ? input.winners.filter(name => typeof name === "string").slice(0, 8) : [],
      tick: Number.isFinite(input.tick) ? Math.max(0, Math.round(input.tick)) : null,
      scripts: typeof input.scripts === "string" || Array.isArray(input.scripts) ? input.scripts : null,
      ms: Number.isFinite(input.ms) ? Math.max(0, Math.round(input.ms)) : 0,
      // Named so no reader can mistake it for a rendering observation.
      scope: "rule-observations",
      revision: input.revision,
      current: input.revision === project.revision,
      at: new Date().toISOString(),
      ...(input.environment && typeof input.environment === "object" ? { environment: input.environment } : {}),
    };
    await writeEvidence(dir, { simulate: entry });
    return { project: (await metadata(input.id)).project, simulate: entry };
  }

  /**
   * A cover is a deliverable, so it is written once and named after what it is: a storefront asks
   * for "the 16:9 cover", not for "the newest file". It sits beside the projects for the same
   * reason diagnostics do — writing into the tree would change the revision it was taken for.
   */
  async function recordCover(input) {
    const { dir, project } = await metadata(input.id);
    if (typeof input.revision !== "string" || !/^[0-9a-f]{64}$/i.test(input.revision)) {
      throw new Error("封面必须绑定修订");
    }
    const ratios = { landscape: 16 / 9, portrait: 9 / 16 };
    const ratio = ratios[input.orientation];
    if (!ratio) throw new Error("无效的封面方向");
    const width = Number(input.width);
    const height = Number(input.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 240 || height < 240 || width > 2160 || height > 2160) {
      throw new Error("无效的封面尺寸");
    }
    if (Math.abs(width / height - ratio) / ratio > 0.01) throw new Error("封面尺寸与方向比例不符");
    if (typeof input.png !== "string" || input.png.length === 0) throw new Error("封面缺少图像数据");
    if (input.png.length > maxCoverBytes) throw new Error("封面体积超过上限，未写入");
    const bytes = Buffer.from(input.png, "base64");
    if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("封面不是 PNG 数据");
    const file = path.join(root, "covers", input.id, input.orientation + "-" + width + "x" + height + ".png");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
    const cover = {
      orientation: input.orientation,
      width, height,
      file,
      bytes: bytes.length,
      revision: input.revision,
      current: input.revision === project.revision,
      at: new Date().toISOString(),
      ...(input.environment && typeof input.environment === "object" ? { environment: input.environment } : {}),
    };
    await writeEvidence(dir, { cover });
    return { project: (await metadata(input.id)).project, cover };
  }

  /**
   * Remembers the revision the service itself produced last. Anything else found on disk is an
   * edit made outside the service (a native file tool, an external editor) and must be confirmed.
   */
  async function recordWitness(directory, cache = hashCache, initial = false) {
    const { revision, sourceRevision } = await revisionsOf(directory, cache);
    await writeEvidence(directory, {
      witness: { revision, at: new Date().toISOString() },
      ...(initial ? { starterRevision: sourceRevision } : {}),
    });
  }

  async function metadata(id) {
    if (!uuid.test(id)) throw new Error("无效的游戏项目");
    const dir = path.join(games, id);
    // A missing directory is a missing project, not a filesystem error for callers to decode.
    if (!await lstat(dir).catch(() => null)) throw new Error("无效的游戏项目");
    await checkedDirectory(dir);
    const bytes = await readRegular(path.join(dir, "game.json"), 256 * 1024);
    const card = JSON.parse(bytes);
    if (card.id !== id || typeof card.title !== "string") throw new Error("游戏卡片与项目目录不一致");
    const state = normalizePersistedRemixState(card.remixState);
    const status = states.has(card.status) ? card.status : "draft";
    const evidence = await readEvidence(dir);
    const { revision, sourceRevision } = await revisionsOf(dir);
    // Each conclusion carries the revision it was produced for; a newer validation never
    // refreshes an older playtest result.
    const stale = entry => (entry ? entry.revision !== revision : false);
    const validation = evidence.validate;
    const playtest = evidence.playtest;
    const simulation = evidence.simulate;
    const cover = evidence.cover;
    const issues = Array.isArray(validation?.issues) ? validation.issues : [];
    // Only a compact conclusion reaches the renderer; full issues stay behind validate.
    const checks = {
      ...(validation ? {
        validate: {
          ok: Boolean(validation.ok),
          errors: issues.filter(issue => issue?.level === "error").length,
          warnings: issues.filter(issue => issue?.level === "warning").length,
          stale: stale(validation),
        },
      } : {}),
      ...(playtest ? {
        playtest: {
          ok: Boolean(playtest.ok),
          verified: playtest.verified !== false,
          // Who ran it matters: a person watching the game is different evidence from a script.
          via: playtest.via === "human" ? "human" : "auto",
          stale: stale(playtest),
          failures: Array.isArray(playtest.failures) ? playtest.failures.length : 0,
          ms: Number.isFinite(playtest.ms) ? playtest.ms : undefined,
        },
      } : {}),
      // Rules are not pixels: a simulation result never stands in for a playtest or vice versa.
      ...(simulation ? {
        simulate: {
          ok: Boolean(simulation.ok),
          over: Boolean(simulation.over),
          winners: Array.isArray(simulation.winners) ? simulation.winners.slice(0, 8) : [],
          tick: Number.isFinite(simulation.tick) ? simulation.tick : null,
          scripts: simulation.scripts ?? null,
          stale: stale(simulation),
          ms: Number.isFinite(simulation.ms) ? simulation.ms : undefined,
          at: simulation.at,
        },
      } : {}),
      ...(cover ? {
        cover: {
          orientation: cover.orientation,
          width: cover.width,
          height: cover.height,
          file: cover.file,
          stale: stale(cover),
          at: cover.at,
        },
      } : {}),
    };
    return {
      dir, card, state, evidence, status,
      project: {
        id, title: card.title, speed: state?.params.speed ?? 1, status,
        revision,
        remixOf: typeof card.remixOf === "string" ? card.remixOf : undefined,
        ...(typeof card.starterTitle === "string" ? { starterTitle: card.starterTitle } : {}),
        // Card edits (including session binding) do not change the starter sources.
        ...(sourceRevision === evidence.starterRevision ? { starterUnchanged: true } : {}),
        sessionId: typeof card.sessionId === "string" && card.sessionId ? card.sessionId : undefined,
        brief: typeof card.brief === "string" && card.brief ? card.brief : undefined,
        // A rules module is the difference between "simulate the rules" and "playtest the page".
        logic: await lstat(path.join(dir, "logic.js")).then(entry => entry.isFile()).catch(() => false),
        externalEdit: Boolean(evidence.witness?.revision) && evidence.witness.revision !== revision,
        checks: Object.keys(checks).length ? checks : undefined,
        // A project from a newer app stays openable and exportable, and says why it cannot be edited.
        ...(cardFormat(card) > projectFormatVersion
          ? { formatVersion: cardFormat(card), readOnly: true }
          : {}),
      },
    };
  }

  async function updateCard(dir, mutate) {
    const file = path.join(dir, "game.json");
    const card = JSON.parse(await readRegular(file, 256 * 1024));
    // Every write goes through here, so a newer format is refused once, not in five places.
    if (cardFormat(card) > projectFormatVersion) {
      throw new Error("工程由更高版本写入（格式 v" + cardFormat(card) + "），当前应用只能读取，不能覆盖");
    }
    // The card keeps whatever it carries: a build only stamps a version when it
    // changes the shape, so editing an old project does not churn game.json.
    mutate(card, new Date().toISOString());
    const temp = path.join(dir, ".game-" + randomUUID());
    try {
      await writeFile(temp, JSON.stringify(card, null, 2), { flag: "wx" });
      await rename(temp, file);
    } finally { await rm(temp, { force: true }); }
  }

  async function list() {
    const entries = await readdir(games, { withFileTypes: true });
    const projects = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !uuid.test(entry.name)) continue;
      try { projects.push((await metadata(entry.name)).project); }
      catch { /* an unreadable project must not hide the rest */ }
    }
    return projects.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  }

  async function templateDirectory(templateId) {
    const id = templateId === undefined ? "tidebreaker" : templateId;
    const { entry, directory } = await resolveTemplate(templatesRoot, await manifest(), id);
    await checkedDirectory(directory);
    return { id: entry.id, title: entry.title, dir: directory };
  }

  async function instantiate(input, title, brief) {
    const remote = input.verifiedTemplate !== undefined;
    const blank = brief && input.templateId === undefined && !remote;
    const local = blank || remote ? null : await templateDirectory(input.templateId);
    const id = randomUUID();
    const stage = await mkdtemp(path.join(games, brief ? ".create-" : ".remix-"));
    try {
      let provenance;
      if (blank) await stageBlank(stage, brief);
      else if (local) await cp(local.dir, stage, { recursive: true });
      else provenance = await stageVerified(stage, input.templateId, input.verifiedTemplate);
      await updateCard(stage, (card, now) => {
        if (!card || typeof card !== "object" || Array.isArray(card)) throw new Error("模板清单中的 game.json 无效");
        if (remote) {
          delete card.sessionId;
          delete card.sessionIds;
          delete card.brief;
        }
        Object.assign(card, {
          id, title, titleCustomized: true, source: "mine", remixOf: local?.id ?? input.templateId,
          starterTitle: blank ? "空白工程" : local?.title ?? input.verifiedTemplate?.entry.title,
          ...provenance, status: "draft", ...(brief ? { brief } : {}), createdAt: now, updatedAt: now,
        });
      });
      if (remote) {
        const card = JSON.parse(await readRegular(path.join(stage, "game.json"), 256 * 1024));
        await playableFiles(stage, normalizePersistedRemixState(card.remixState));
      }
      await recordWitness(stage, new Map(), true);
      await rename(stage, path.join(games, id));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    return id;
  }

  /**
   * Opens a starter project for a written brief. The copy happens in a staging directory that
   * is removed on every failure path, so a failed create leaves neither a directory nor a list entry.
   */
  async function create(input) {
    const brief = typeof input.brief === "string" ? input.brief.trim() : "";
    if (!brief) throw new Error("请先写下想做的游戏，一句话也可以");
    if (brief.length > briefLimit) throw new Error("创意描述不得超过 " + briefLimit + " 字");
    return instantiate(input, starterTitle(brief), brief);
  }

  /** Remarks the starter chassis cannot satisfy on its own, surfaced next to the validation issues. */
  function starterNotes(brief) {
    if (!threeDee.test(brief)) return [];
    return [{
      level: "warning", code: "GAME_3D_SKELETON_UNAVAILABLE",
      message: "当前骨架只提供 2D 起点，3D 场景需要另行接入",
    }];
  }

  async function tune(input) {
    const { dir, card, state, project } = await metadata(input.id);
    if (project.revision !== input.revision) throw new Error("项目已修改，请重新打开后再保存");
    if (!Number.isFinite(input.speed) || input.speed < 0.6 || input.speed > 2) throw new Error("船速范围为 0.6 至 2 倍");
    await updateCard(dir, (next, now) => {
      next.remixState = { skinId: "original", ...state, params: { ...state?.params, speed: input.speed } };
      next.updatedAt = now;
    });
    await recordWitness(dir);
    return (await metadata(input.id)).project;
  }

  /** Binds the host conversation that owns this project. The id is opaque here. */
  async function bindSession(input) {
    const { dir, project } = await metadata(input.id);
    if (project.revision !== input.revision) throw new Error("项目已修改，请重新打开后再保存");
    const sessionId = input.sessionId;
    if (typeof sessionId !== "string" || !/^[\w-]{8,128}$/.test(sessionId)) throw new Error("无效的会话标识");
    await updateCard(dir, (card, now) => {
      const previous = Array.isArray(card.sessionIds) ? card.sessionIds : [];
      card.sessionIds = [...new Set([...previous, card.sessionId, sessionId].filter(id => typeof id === "string" && /^[\w-]{8,128}$/.test(id)))];
      card.sessionId = sessionId;
      card.updatedAt = now;
    });
    await recordWitness(dir);
    return (await metadata(input.id)).project;
  }

  /** Edits the card's own fields; game.json stays the single metadata source. */
  async function updateMeta(input) {
    const { dir, project } = await metadata(input.id);
    if (project.revision !== input.revision) throw new Error("项目已修改，请重新打开后再保存");
    const next = {};
    if (input.title !== undefined) {
      if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 100) {
        throw new Error("请输入 1 至 100 字的项目名称");
      }
      next.title = input.title.trim();
    }
    if (input.brief !== undefined) {
      if (typeof input.brief !== "string") throw new Error("创意描述不得超过 " + briefLimit + " 字");
      if (input.brief.length > briefLimit) throw new Error("创意描述不得超过 " + briefLimit + " 字");
      next.brief = input.brief.trim();
    }
    if (!Object.keys(next).length) throw new Error("没有需要修改的元数据");
    await updateCard(dir, (card, now) => {
      Object.assign(card, next, { updatedAt: now });
      if (next.title !== undefined) card.titleCustomized = true;
    });
    await recordWitness(dir);
    return (await metadata(input.id)).project;
  }

  function assertRevision(project, expected) {
    if (typeof expected !== "string" || project.revision !== expected) {
      throw new Error("工程已被修改（当前修订 " + project.revision.slice(0, 12) + "），请重新打开后再写入");
    }
  }

  /**
   * Finds the project this conversation owns. Only the card is read: binding must stay cheap
   * enough to check on every tool call, and it must not touch revisions or evidence.
   */
  async function boundProject(input) {
    const sessionId = input.sessionId;
    if (typeof sessionId !== "string" || !/^[\w-]{8,128}$/.test(sessionId)) throw new Error("无效的会话标识");
    for (const entry of await readdir(games, { withFileTypes: true })) {
      if (!entry.isDirectory() || !uuid.test(entry.name)) continue;
      try {
        const card = JSON.parse(await readRegular(path.join(games, entry.name, "game.json"), 256 * 1024));
        if (card.id === entry.name && (card.sessionId === sessionId || (Array.isArray(card.sessionIds) && card.sessionIds.includes(sessionId)))) return { projectId: entry.name };
      } catch { /* an unreadable card never masks the rest */ }
    }
    return {};
  }

  async function writeFiles(input) {
    const { dir, card, project } = await metadata(input.id);
    // Checked before the revision, because a card an older build cannot write is
    // not a conflict to resolve: nothing the caller sends can make it writable.
    if (cardFormat(card) > projectFormatVersion) {
      throw new Error("工程由更高版本写入（格式 v" + cardFormat(card) + "），当前应用只能读取，不能覆盖");
    }
    assertRevision(project, input.revision);
    const files = Array.isArray(input.files) ? input.files : [];
    const deletes = Array.isArray(input.deletePaths) ? input.deletePaths : [];
    if (!files.length && !deletes.length) throw new Error("没有需要写入的文件");
    if (files.length + deletes.length > 200) throw new Error("单次最多写入 200 个文件");

    const protectedFile = name => isMetadata(name) || (card.templateSha256 && licenseFile(name));
    const planned = [];
    let batch = 0;
    for (const file of files) {
      const name = safeRelative(file.name);
      if (protectedFile(name)) throw new Error("请使用元数据接口修改 game.json 或保留许可文件：" + name);
      const data = typeof file.base64 === "string"
        ? Buffer.from(file.base64, "base64")
        : Buffer.from(String(file.content ?? ""), "utf8");
      if (data.length > maxFile) throw new Error("单个文件不得超过 16 MiB：" + name);
      batch += data.length;
      if (batch > maxBatch) throw new Error("单次写入不得超过 8 MiB");
      planned.push({ name, data });
    }
    const removals = deletes.map(name => {
      const safe = safeRelative(name);
      if (protectedFile(safe)) throw new Error("不能删除项目元数据或许可文件：" + safe);
      return safe;
    });
    if (input.replaceAll) {
      for (const name of await walk(dir)) {
        if (!protectedFile(name) && !planned.some(file => file.name === name) && !removals.includes(name)) removals.push(name);
      }
    }

    for (const name of removals) await rm(path.join(dir, ...name.split("/")), { force: true });
    for (const { name, data } of planned) {
      const target = path.join(dir, ...name.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      const temp = target + ".write-" + randomUUID();
      try {
        await writeFile(temp, data, { flag: "wx" });
        await rename(temp, target);
      } finally { await rm(temp, { force: true }); }
    }
    const status = project.status === "ready" ? "building" : project.status;
    if (status !== project.status) await updateCard(dir, (card, now) => { card.status = status; card.updatedAt = now; });
    await recordWitness(dir);
    return { project: (await metadata(input.id)).project };
  }

  /** Reads one playable file. Text is returned as-is; binary is base64 so it survives JSON. */
  async function readProjectFile(input) {
    const { dir, project } = await metadata(input.id);
    const name = safeRelative(input.path);
    if (isMetadata(name)) throw new Error("请使用元数据接口接收 game.json：" + name);
    const target = path.join(dir, ...name.split("/"));
    const info = await lstat(target).catch(() => null);
    if (!info || !info.isFile()) throw new Error("无效的文件名：" + name);
    const data = await readRegular(target, maxFile);
    const text = data.toString("utf8");
    const binary = text.includes("\u0000") || !Buffer.from(text, "utf8").equals(data);
    return binary
      ? { project, name, bytes: data.length, binary: true, base64: data.toString("base64") }
      : { project, name, bytes: data.length, binary: false, text };
  }

  /**
   * Names and sizes only. A project can hold 32 MiB of art, so the panel asks what exists and then
   * reads exactly the one file someone opened.
   */
  async function listProjectFiles(input) {
    const { dir, project } = await metadata(input.id);
    const listing = [];
    for (const name of (await walk(dir)).sort()) {
      if (!isPlayable(name)) continue;
      const info = await lstat(path.join(dir, ...name.split("/"))).catch(() => null);
      if (!info?.isFile()) continue;
      listing.push({ name, bytes: info.size });
    }
    return { project, listing };
  }

  async function setStatus(input) {
    const { dir, project, evidence } = await metadata(input.id);
    if (!states.has(input.status)) throw new Error("无效的项目状态");
    if (input.status === "ready") {
      const problem = readinessProblem(project, evidence);
      if (problem) throw new Error(problem);
    }
    await updateCard(dir, (card, now) => { card.status = input.status; card.updatedAt = now; });
    await recordWitness(dir);
    return { project: (await metadata(input.id)).project };
  }

  function readinessProblem(project, evidence) {
    if ((evidence.validate?.revision ?? evidence.revision) !== project.revision) return "当前修订尚未校验，请先运行校验";
    if (!evidence.validate?.ok) return "当前修订存在阻断级校验问题，请先修复";
    return "";
  }

  /** Static checks the workshop runs before preview, verification and export. */
  async function validate(input) {
    const { dir, project } = await metadata(input.id);
    const issues = [];
    const names = await walk(dir);
    const playable = names.filter(name => !isMetadata(name));
    const entry = playable.find(name => name === "index.html") ?? playable.find(name => name.endsWith(".html"));
    if (!entry) issues.push({ level: "error", code: "GAME_ENTRY_MISSING", message: "缺少入口 HTML" });
    let entrySource = "";
    if (entry) {
      entrySource = (await readRegular(path.join(dir, ...entry.split("/")), maxFile)).toString();
      // Only tag attributes count; inline scripts mention `src` as ordinary text.
      const tags = entrySource.match(/<(?:script|link|img|source|video|audio|iframe)\b[^>]*>/gi) ?? [];
      const references = tags.flatMap(tag => [...tag.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]));
      for (const reference of references) {
        if (/^(?:[a-z]+:)?\/\//i.test(reference) || reference.startsWith("data:")) continue;
        if (reference.startsWith("#")) continue;
        const target = reference.split("?")[0].split("#")[0].replace(/^\.\//, "");
        if (!playable.includes(target)) {
          issues.push({ level: "error", code: "GAME_ASSET_MISSING", message: "入口页引用的文件不存在", file: target });
        }
      }
      if (!/<canvas|__omGame|<script/i.test(entrySource)) {
        issues.push({ level: "warning", code: "GAME_ENTRY_EMPTY", message: "入口页看起来没有可运行的脚本或画布" });
      }
    }
    if (!names.includes("game.json")) issues.push({ level: "error", code: "GAME_CARD_MISSING", message: "缺少 game.json" });
    const ok = !issues.some(issue => issue.level === "error");
    await writeEvidence(dir, {
      revision: project.revision,
      validate: { ok, issues, revision: project.revision, at: new Date().toISOString() },
    });
    return { ok, issues, revision: project.revision };
  }

  async function snapshot(id) {
    const { dir, state, project } = await metadata(id);
    return { project, files: await playableFiles(dir, state) };
  }

  async function playableFiles(dir, state) {
    const files = [];
    let total = 0;
    for (const name of await walk(dir)) {
      if (!isPlayable(name)) continue;
      if (typeof name !== "string") continue;
      let data = await readRegular(path.join(dir, ...name.split("/")), maxFile);
      if (name === "index.html" || name.endsWith(".html")) data = Buffer.from(injectGameRemixStateHtml(data.toString(), state));
      total += data.length;
      if (total > 32 * 1024 * 1024) throw new Error("预览资源超过 32 MiB");
      files.push({ name, data });
    }
    return files;
  }

  /**
   * Export is a plan, not a side effect: it returns the bytes to write and a summary to show. The
   * host owns the save dialog and the file, so a failed or cancelled export never touches the
   * project and never leaves half an artifact behind.
   */
  async function exportProject(input) {
    const artifact = input.artifact ?? "runtime";
    const format = input.format ?? "zip";
    if (!exportArtifacts.includes(artifact)) throw new Error("无效的导出产物：" + String(input.artifact));
    if (!exportFormats.includes(format)) throw new Error("无效的导出格式：" + String(input.format));
    if (artifact === "backup" && format === "playable") throw new Error("工程备份不能导出为单文件可玩广告");
    const { dir, card, project } = await metadata(input.id);
    // An export without a starting revision cannot say which bytes it shipped, so it is refused
    // separately from a stale revision.
    if (typeof input.revision !== "string") throw new Error("导出需要以当前修订为起点，请重新打开工程");
    assertRevision(project, input.revision);
    // A backup exists to rescue exactly the project whose contents the service did not author.
    if (artifact === "runtime" && project.externalEdit && input.confirmExternal !== true) {
      const error = new Error("工程在服务之外被修改过，请确认内容后再导出");
      error.code = "GAME_EXTERNAL_EDIT";
      throw error;
    }

    const all = await walk(dir);
    const shipped = all.filter(name => isPlayable(name));
    const entry = shipped.find(name => name === "index.html") ?? shipped.find(name => name.endsWith(".html")) ?? null;
    const entrySource = entry ? (await readRegular(path.join(dir, ...entry.split("/")), maxFile)).toString() : "";
    const planned = { artifact, format, names: shipped, entry, source: entrySource, card };
    const baseIssues = exportIssues({
      ...planned,
      hasPlan: projectHas(all, /(?:^|\/)DESIGN\.md$|^design\//),
      hasCover: projectHas(all, /(?:^|\/)cover\.(?:webp|png|jpg|jpeg)$/i),
    });

    if (artifact === "backup") {
      const files = [];
      for (const name of all) {
        if (name === evidenceFile) continue;
        files.push({ name, data: await readRegular(path.join(dir, ...name.split("/")), maxFile) });
      }
      files.push({ name: "PROJECT-BACKUP.txt", data: Buffer.from(backupNotice) });
      const archive = zip(files);
      return {
        artifact, format, revision: project.revision, files: files.length, bytes: archive.length,
        issues: baseIssues, payload: archive, entry: null,
      };
    }

    const result = await snapshot(input.id);
    if (result.project.revision !== project.revision) throw new Error("工程在导出过程中被修改，请重试");
    const extra = [
      { name: "LICENSE", data: await readFile(path.join(moduleRoot, "LICENSE")) },
      { name: "NOTICE.txt", data: await readFile(path.join(moduleRoot, "NOTICE.txt")) },
    ];

    // Keep each ZIP path unique and carry the template attribution into single-file exports too.
    let attribution = "";
    if (card.templateSha256) {
      if (!all.includes("NOTICE.txt")) throw new Error("导出前校验失败：缺少模板 NOTICE.txt");
      attribution = String(card.templateLicense);
      for (const name of all.filter(licenseFile)) {
        const data = await readRegular(path.join(dir, name), maxFile);
        attribution += "\n" + data.toString();
        const bundled = extra.find(file => file.name.toLowerCase() === name.toLowerCase());
        if (bundled) {
          bundled.data = Buffer.concat([data, Buffer.from("\n\n"), bundled.data]);
          result.files = result.files.filter(file => file.name !== name);
        } else if (!shipped.includes(name)) extra.push({ name, data });
      }
    }

    let payload;
    let issues = baseIssues;
    if (format === "playable") {
      const inline = inlinePlayable({
        entry, source: entrySource, names: shipped,
        read: name => result.files.find(file => file.name === name)?.data ?? null,
      });
      for (const item of inline.unsupported) {
        issues = [...issues, {
          level: "error", code: "GAME_PLAYABLE_UNINLINEABLE", file: item.reference,
          message: "这一项无法内联进单文件：" + item.reason,
          hint: "把依赖改成同目录的普通脚本，或导出 ZIP 运行包",
        }];
      }
      payload = inline.html;
      if (attribution) payload += "\n<pre hidden>" + attribution.replaceAll("&", "&amp;").replaceAll("<", "&lt;") + "</pre>";
      const bytes = Buffer.byteLength(payload, "utf8");
      const sized = exportIssues({ ...planned, hasPlan: true, hasCover: true, format, bytes });
      issues = [...issues.filter(issue => issue.code !== "GAME_PLAYABLE_TOO_LARGE"), ...sized.filter(issue => issue.code === "GAME_PLAYABLE_TOO_LARGE")];
      const blocking = issues.filter(issue => issue.level === "error");
      if (blocking.length) throw exportBlocked(blocking, issues);
      const files = [{ name: entry, data: Buffer.from(payload, "utf8") }, ...extra];
      return { artifact, format, revision: project.revision, files: files.length, bytes, issues, payload, entry };
    }

    const archive = zip([...result.files, ...extra]);
    const blocking = issues.filter(issue => issue.level === "error");
    if (blocking.length) throw exportBlocked(blocking, issues);
    return {
      artifact, format, revision: project.revision, files: result.files.length + extra.length,
      bytes: archive.length, issues, payload: archive, entry,
    };
  }

  function exportBlocked(blocking, issues) {
    const error = new Error("导出前校验失败：" + blocking.map(issue => issue.message + "（" + (issue.file ?? issue.code) + "）").join("；"));
    error.issues = issues;
    error.code = "GAME_EXPORT_BLOCKED";
    return error;
  }

  const handle = async function handle(input) {
    await checkRoot();
    await checkedDirectory(games);
    if (input.kind === "list") return { projects: await list(), legacyDirectory: legacyIgnored };
    if (input.kind === "templates") {
      return { templates: (await manifest()).templates.map(publicTemplate), projects: await list() };
    }
    if (!["create", "remix", "open", "tune", "write", "status", "validate", "export", "bind", "meta", "file", "files", "bound", "playtest", "cover", "simulate"].includes(input.kind)) {
      throw new Error("未知游戏操作");
    }
    // Deliberately returns only the binding: listing projects here would hash every tree.
    if (input.kind === "bound") return await boundProject(input);
    if (input.kind === "playtest") return { ...(await recordPlaytest(input)), projects: await list() };
    if (input.kind === "cover") return { ...(await recordCover(input)), projects: await list() };
    if (input.kind === "simulate") return { ...(await recordSimulation(input)), projects: await list() };
    if (input.kind === "bind") return { project: await bindSession(input), projects: await list() };
    if (input.kind === "meta") return { project: await updateMeta(input), projects: await list() };
    if (input.kind === "file") return { ...(await readProjectFile(input)), projects: await list() };
    if (input.kind === "files") return { ...(await listProjectFiles(input)), projects: await list() };
    if (input.kind === "create") {
      const id = await create(input);
      const validation = await validate({ id });
      const shot = await snapshot(id);
      const notes = shot.project.remixOf ? starterNotes(input.brief) : [];
      return { project: shot.project, files: shot.files, issues: [...notes, ...validation.issues], projects: await list() };
    }
    if (input.kind === "remix") {
      const { title } = input;
      if (typeof title !== "string" || !title.trim() || title.length > 100) throw new Error("请输入 1 至 100 字的项目名称");
      const id = await instantiate(input, title.trim());
      const validation = await validate({ id });
      const shot = await snapshot(id);
      return { project: shot.project, files: shot.files, issues: validation.issues, projects: await list() };
    }
    if (input.kind === "tune") {
      const tuned = await tune(input);
      const validation = await validate({ id: tuned.id });
      const shot = await snapshot(tuned.id);
      return { project: shot.project, files: shot.files, issues: validation.issues, projects: await list() };
    }
    if (input.kind === "write") return { ...(await writeFiles(input)), projects: await list() };
    if (input.kind === "status") return { ...(await setStatus(input)), projects: await list() };
    if (input.kind === "validate") return { ...(await validate(input)), projects: await list() };
    if (input.kind === "export") return await exportProject(input);
    const validation = await validate({ id: input.id });
    return { ...(await snapshot(input.id)), issues: validation.issues, projects: await list() };
  };
  handle.metrics = () => ({ ...metrics });
  // Every transport (IPC, stdio bridge) sees the same code, so callers branch on codes, not prose.
  const coded = async function coded(input) {
    try {
      return await handle(input);
    } catch (error) {
      // Filesystem errors carry their own codes (ENOENT, EACCES); callers only see GAME_*.
      if (typeof error.code !== "string" || !error.code.startsWith("GAME_")) {
        error.code = gameErrorCode(error.message);
      }
      throw error;
    }
  };
  coded.metrics = handle.metrics;
  return coded;
}

/** Deletes a pre-rename project root; pre-rename projects are not carried over. */
async function discardLegacyRoot(legacyRoot) {
  const legacyMarker = await readRegular(path.join(legacyRoot, LEGACY_MARKER), 8).then(bytes => bytes.toString()).catch(() => "");
  if (legacyMarker !== "1\n") return false;
  await checkedDirectory(legacyRoot);
  // Only a root we created and still own is removed; anything else stays put.
  await rm(legacyRoot, { recursive: true, maxRetries: 3 });
  return true;
}
