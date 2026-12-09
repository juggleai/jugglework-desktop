import { constants } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { injectGameRemixStateHtml, normalizePersistedRemixState } from "./game-remix-inject.ts";
import { zip } from "./zip.mjs";

const moduleRoot = path.dirname(fileURLToPath(import.meta.url));
const template = path.join(moduleRoot, "templates", "tidebreaker");
const marker = ".jugglework-opengame-v1";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

async function checkedDirectory(directory) {
  if (await realpath(directory) !== directory || !(await lstat(directory)).isDirectory()) {
    throw new Error("项目目录已移动或包含符号链接");
  }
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

export async function createProjectStore(workspace) {
  const root = path.join(await realpath(workspace), "OpenGame");
  const exists = await lstat(root).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!exists) {
    const stage = await mkdtemp(path.join(path.dirname(root), ".opengame-init-"));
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
    if (await readRegular(path.join(root, marker), 8).then(b => b.toString()).catch(() => "") !== "1\n") {
      throw new Error("工作区已有其他 OpenGame 目录，请先调整目录名称");
    }
  }
  await checkRoot();
  await mkdir(games, { recursive: true });
  await checkedDirectory(games);

  async function metadata(id) {
    if (!uuid.test(id)) throw new Error("无效的游戏项目");
    const dir = path.join(games, id);
    await checkedDirectory(dir);
    const bytes = await readRegular(path.join(dir, "game.json"), 256 * 1024);
    const card = JSON.parse(bytes);
    if (card.id !== id || card.remixOf !== "tidebreaker" || card.source !== "mine" || typeof card.title !== "string") {
      throw new Error("此项目不属于破潮者模板");
    }
    const state = normalizePersistedRemixState(card.remixState);
    return { dir, card, state, project: { id, title: card.title, speed: state?.params.speed ?? 1, revision: digest(bytes) } };
  }

  async function list() {
    const entries = await readdir(games, { withFileTypes: true });
    const projects = [];
    for (const entry of entries) {
      if (entry.isDirectory() && uuid.test(entry.name)) projects.push((await metadata(entry.name)).project);
    }
    return projects.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  }

  async function remix(title) {
    if (typeof title !== "string" || !title.trim() || title.length > 100) throw new Error("请输入 1 至 100 字的项目名称");
    const id = randomUUID();
    const stage = await mkdtemp(path.join(games, ".remix-"));
    try {
      await cp(template, stage, { recursive: true });
      const card = JSON.parse(await readFile(path.join(stage, "game.json"), "utf8"));
      const now = new Date().toISOString();
      Object.assign(card, { id, title: title.trim(), titleCustomized: true, source: "mine", remixOf: "tidebreaker", editableKind: "source",
        status: "draft", playUrl: "/api/games/" + id + "/play/index.html", createdAt: now, updatedAt: now });
      await writeFile(path.join(stage, "game.json"), JSON.stringify(card, null, 2));
      await rename(stage, path.join(games, id));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    return id;
  }

  async function tune(input) {
    const { dir, card, state, project } = await metadata(input.id);
    if (project.revision !== input.revision) throw new Error("项目已修改，请重新打开后再保存");
    if (!Number.isFinite(input.speed) || input.speed < 0.6 || input.speed > 2) throw new Error("船速范围为 0.6 至 2 倍");
    card.remixState = { skinId: "original", ...state, params: { ...state?.params, speed: input.speed } };
    card.updatedAt = new Date().toISOString();
    const temp = path.join(dir, ".game-" + randomUUID());
    try {
      await writeFile(temp, JSON.stringify(card, null, 2), { flag: "wx" });
      await rename(temp, path.join(dir, "game.json"));
    } finally {
      await rm(temp, { force: true });
    }
  }

  // Only expose this template's playable inventory. Workspace metadata never enters the game origin.
  const assets = (await readdir(template, { recursive: true })).map(name => name.split(path.sep).join("/"))
    .filter(name => name === "index.html" || name.endsWith(".webp"));
  async function snapshot(id) {
    const { dir, state, project } = await metadata(id);
    const files = [];
    let total = 0;
    for (const name of assets) {
      let data = await readRegular(path.join(dir, name), 8 * 1024 * 1024);
      if (name === "index.html") data = Buffer.from(injectGameRemixStateHtml(data.toString(), state));
      total += data.length;
      if (total > 32 * 1024 * 1024) throw new Error("预览资源超过 32 MiB");
      files.push({ name, data });
    }
    return { project, files };
  }

  return async function handle(input) {
    await checkRoot();
    await checkedDirectory(games);
    if (input.kind === "list") return { projects: await list() };
    if (!["remix", "open", "tune", "export"].includes(input.kind)) throw new Error("未知游戏操作");
    const id = input.kind === "remix" ? await remix(input.title) : input.id;
    if (input.kind === "tune") await tune(input);
    const result = await snapshot(id);
    if (input.kind === "export") {
      result.files.push({ name: "LICENSE", data: await readFile(path.join(moduleRoot, "LICENSE")) },
        { name: "NOTICE.txt", data: await readFile(path.join(moduleRoot, "NOTICE.txt")) });
      return { archive: zip(result.files) };
    }
    return { ...result, projects: await list() };
  };
}
