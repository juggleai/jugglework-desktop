import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LEGACY_ROOT_DIRECTORY } from './jugglegame-legacy-names.mjs';
import { requireInstalledJuggleGameService } from './juggleGamePlugin.mjs';
import { requestJuggleGameService } from './juggleGameService.mjs';

// Desktop resources bundle projectStore into the JSON-lines service. Both
// entry points come exclusively from the host's moduleRoot, never the project.
async function storeFactory(moduleRoot) {
  const source = path.join(moduleRoot, 'projectStore.mjs');
  if (await statIfPresent(source)) return (await import(pathToFileURL(source).href)).createProjectStore;
  const service = path.join(moduleRoot, 'service.mjs');
  const manifest = JSON.parse(await readFile(path.join(moduleRoot, 'manifest.json'), 'utf8'));
  if (createHash('sha256').update(await readFile(service)).digest('hex') !== manifest.files?.['service.mjs']) {
    throw new Error('游戏工坊资源校验失败');
  }
  return serviceStore(() => service);
}

function serviceStore(resolveService) {
  return root => async input => requestJuggleGameService(await resolveService(), root, input);
}

// Initializers in the main process can share both a workspace and a router index.
const pending = new Map();
async function serialize(key, work) {
  const next = (pending.get(key) ?? Promise.resolve()).then(work, work);
  pending.set(key, next);
  try { return await next; }
  finally { if (pending.get(key) === next) pending.delete(key); }
}

async function statIfPresent(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function checkDirectory(dir) {
  if (!(await lstat(dir)).isDirectory() || await realpath(dir) !== dir) {
    throw new Error('目录已变更或包含符号链接');
  }
}

async function inspect(root) {
  await checkDirectory(root);
  const entries = await readdir(root, { withFileTypes: true });
  if (entries.some(e => e.isSymbolicLink())) throw new Error('工作区包含符号链接');
  // Opening the store can delete a marked legacy tree. Never open one here.
  if (await statIfPresent(path.join(root, LEGACY_ROOT_DIRECTORY))) throw new Error('旧版游戏目录冲突');
  const game = path.join(root, 'JuggleGame');
  if (!await statIfPresent(game)) {
    return { nonempty: entries.some(e => !['.git', '.opencode'].includes(e.name)) };
  }
  await checkDirectory(game);
  const games = path.join(game, 'games');
  await checkDirectory(games);
  // list() deliberately skips unreadable cards; count on disk before trusting it.
  const children = await readdir(games, { withFileTypes: true });
  if (children.length !== 1 || !children[0].isDirectory()) throw new Error('需要唯一合法的游戏工程');
  for (const entry of await readdir(game, { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isFile()) throw new Error('游戏工程包含链接或特殊文件');
  }
  return { id: children[0].name };
}

// A direct workspace may already belong to another source's index. Update that
// file in place, keeping sibling records. Unlike discovery, never skip bad JSON.
async function loadIndex(dir, root, workspaceId, id) {
  const own = createHash('sha256').update(workspaceId).digest('hex') + '.json';
  let target = { file: path.join(dir, own), records: [] };
  if (!await statIfPresent(dir)) return target;
  await checkDirectory(dir);
  let match;
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (!/^[a-f0-9]{64}\.json$/.test(item.name)) continue;
    if (!item.isFile()) throw new Error('游戏索引不是普通文件');
    const file = path.join(dir, item.name);
    const original = await readFile(file, 'utf8');
    const records = JSON.parse(original);
    if (!Array.isArray(records)) throw new Error('游戏索引无效');
    if (item.name === own) target = { file, records, original };
    for (const entry of records) {
      if (typeof entry?.root !== 'string' || !path.isAbsolute(entry.root) ||
          typeof entry.workspaceId !== 'string' || typeof entry.project?.id !== 'string') {
        throw new Error('游戏索引无效');
      }
      if (path.relative(root, entry.root) && entry.workspaceId !== workspaceId && entry.project.id !== id) continue;
      if (match || entry.root !== root || entry.workspaceId !== workspaceId || entry.project.id !== id) {
        throw new Error('游戏工作区索引冲突');
      }
      if (entry.project.sessionIds != null && !Array.isArray(entry.project.sessionIds)) throw new Error('游戏会话索引无效');
      match = { file, records, entry, original };
    }
  }
  return match ?? target;
}

async function saveIndex({ file, records, entry = undefined, original = undefined }, root, workspaceId, project, sessions) {
  const old = entry?.project;
  const sessionIds = [...new Set([...(old?.sessionIds ?? []), old?.sessionId, ...sessions, project.sessionId].filter(Boolean))];
  const record = { root, workspaceId, project: { ...project, sessionIds, workspacePath: root, gameWorkspaceId: workspaceId } };
  if (entry) records[records.indexOf(entry)] = record;
  else records.push(record);
  await mkdir(path.dirname(file), { recursive: true });
  await checkDirectory(path.dirname(file));
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(records), { flag: 'wx', mode: 0o600 });
    // The workshop router writes independently of the initializer's queue.
    const current = await statIfPresent(file);
    if (current ? !current.isFile() || await readFile(file, 'utf8') !== original : original !== undefined) {
      throw new Error('游戏索引已变更，请重试');
    }
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
}

export function createGameInitializer({ userDataDir, moduleRoot = undefined, resolveLocal, confirm, publish, pickStarter,
  resolveInstalledService, downloadedOnly = false }) {
  const indexDir = path.resolve(userDataDir, 'game-workspace-index');
  const useDownloaded = downloadedOnly || (process.versions.electron && process.env.JUGGLEWORK_DEV_MODE === '1' &&
    createRequire(import.meta.url)('electron').app?.isPackaged === false);
  if (!useDownloaded && !moduleRoot) throw new Error('Game Workshop module root is required for standalone use');
  let generation = 0;
  const children = new Set();

  async function local(root) {
    const ws = await resolveLocal(root);
    if (ws?.workspaceType !== 'local' || typeof ws.id !== 'string' || !ws.id.trim() ||
        !path.isAbsolute(ws.path) || path.resolve(ws.path) !== root || ws.hidden ||
        (ws.projectType && ws.projectType !== 'game')) throw new Error('需要匹配的本地工作区');
    return ws;
  }

  async function initialize({ root, sessionId, brief, templateId = undefined, version = undefined }) {
    const startedIn = generation;
    if (typeof sessionId !== 'string' || !/^[\w-]{8,128}$/.test(sessionId)) throw new Error('无效的会话标识');
    if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('需要本地绝对路径');
    root = path.resolve(root);
    if (!path.basename(root) || path.dirname(root) === path.resolve(userDataDir, 'game-workspaces')) {
      throw new Error('请选择工坊管理目录以外的工作区');
    }
    return serialize('root:' + root, async () => {
      const resolveService = () => requireInstalledJuggleGameService(resolveInstalledService);
      // Reject before prompting or staging, and check again at each service launch after awaits.
      const installedService = useDownloaded ? await resolveService() : null;
      const { id: workspaceId } = await local(root);
      const initial = await inspect(root);
      if (initial.nonempty && await confirm({ root, sessionId }) !== true) throw new Error('已取消游戏初始化');
      const createProjectStore = useDownloaded ? workRoot => async input => {
        if (await resolveService() !== installedService || startedIn !== generation) {
          throw Object.assign(new Error('The Game Workshop package changed; retry initialization.'), { code: 'GAME_PLUGIN_CHANGED' });
        }
        const child = requestJuggleGameService(installedService, workRoot, input);
        children.add(child);
        try { return await child; }
        finally { children.delete(child); }
      } : await storeFactory(moduleRoot);
      const starter = !initial.id && pickStarter ? await pickStarter({ brief, templateId, version }) : {};
      return serialize('index:' + indexDir, async () => {
        const ws = await local(root);
        const { id, nonempty } = await inspect(root);
        if (ws.id !== workspaceId || initial.id !== id || (nonempty && !initial.nonempty) ||
            (ws.gameProjectId && ws.gameProjectId !== id) || (ws.projectType === 'game' && !id)) {
          throw new Error('游戏工作区已变更或绑定冲突');
        }
        const index = await loadIndex(indexDir, root, workspaceId, id);
        // Build and bind off to the side. A failed create must not strand an
        // empty JuggleGame directory indistinguishable from a user's conflict.
        const stage = id ? null : await mkdtemp(path.join(root, '.game-initialize-'));
        let project;
        const sessions = [];
        try {
          const store = await createProjectStore(stage ?? root);
          if (id) {
            const { projects } = await store({ kind: 'list' });
            project = projects[0];
            if (projects.length !== 1 || project.id !== id || project.readOnly) throw new Error('游戏工程无效或只读');
            sessions.push(project.sessionId);
          } else {
            ({ project } = await store({ kind: 'create', brief, templateId:starter.templateId, verifiedTemplate:starter.verifiedTemplate }));
          }
          if (project.sessionId !== sessionId) {
            ({ project } = await store({ kind: 'bind', id: project.id, revision: project.revision, sessionId }));
          }
          if (stage) {
            await checkDirectory(root);
            const dest = path.join(root, 'JuggleGame');
            if (await statIfPresent(dest)) throw new Error('游戏目录冲突');
            await rename(path.join(stage, 'JuggleGame'), dest);
          }
        } finally { if (stage) await rm(stage, { recursive: true, force: true }); }
        // Keep a completed project on registration failure. A retry repairs the
        // index / publication without recreating or rebinding the same session.
        await saveIndex(index, root, workspaceId, project, sessions);
        await publish({ workspaceId, root, gameProjectId: project.id });
        return { id: project.id, revision: project.revision, workspaceId, created: !id,
          ...(project.remixOf && {templateId:project.remixOf}),
          ...(project.starterTitle && {starterTitle:project.starterTitle}),
          ...(starter.fallbackReason && {fallbackReason:starter.fallbackReason}) };
      });
    });
  }
  initialize.drain = async () => {
    generation++;
    await Promise.allSettled(children);
  };
  return initialize;
}
