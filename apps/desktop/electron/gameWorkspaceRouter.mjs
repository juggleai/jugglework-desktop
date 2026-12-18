import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function indexedGames(userData) {
  const dir = path.join(userData, 'game-workspace-index');
  const games = [];
  for (const item of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!item.isFile() || !/^[a-f0-9]{64}\.json$/.test(item.name)) continue;
    const file = path.join(dir, item.name);
    const entries = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const { root, workspaceId, project } = entry ?? {};
      if (typeof root !== 'string' || !path.isAbsolute(root) || typeof workspaceId !== 'string' ||
          typeof project?.id !== 'string' || !project.id ||
          path.dirname(root) === path.join(userData, 'game-workspaces')) continue;
      games.push({ root, workspaceId, gameProjectId: project.id, file });
    }
  }
  return games;
}

// The renderer can choose a project ID, never a workspace path. Keep the directory
// index outside the game trees so editing a game cannot grant access to another root.
export function createGameWorkspaceRouter({ runtime, ensure, publish = undefined, indexRoot, chooseDirectory, templateCache = () => null }) {
  let current;
  function check(ctx) {
    if (!ctx || ctx !== current) throw new Error('游戏工坊已切换');
  }
  async function open(source, home, lease, direct) {
    const file = direct?.file ?? path.join(indexRoot(), createHash('sha256').update(source).digest('hex') + '.json');
    const ctx = current = { source, home, lease, file, active: home, records: new Map(), homeProjects: [], direct: undefined };
    if (direct) {
      if (await realpath(direct.path) !== direct.path) throw new Error('游戏目录已变更');
      check(ctx);
      ctx.direct = direct;
    }
    const result = await runtime.open(home, lease);
    check(ctx);
    ctx.homeProjects = result.projects;
    const saved = await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return '[]'; throw e; });
    check(ctx);
    for (const entry of JSON.parse(saved)) ctx.records.set(entry.project.id, entry);
    if (direct) {
      const project = result.projects.find(p => p.id === direct.gameProjectId);
      if (!project) throw new Error('找不到游戏项目');
      ctx.homeProjects = [];
      updateRecord(ctx, project, direct.path, home);
    }
    return { ...result, projects: list(ctx), gameWorkspaceId: home };
  }
  function updateRecord(ctx, project, root, workspaceId) {
    const old = ctx.records.get(project.id)?.project;
    project.sessionIds = [...new Set([...(old?.sessionIds ?? []), old?.sessionId, project.sessionId].filter(Boolean))];
    project.workspacePath = root;
    project.gameWorkspaceId = workspaceId;
    ctx.records.set(project.id, { root, project, workspaceId });
  }
  const list = ctx => [...Array.from(ctx.records.values(), entry => ({ ...entry.project, workspacePath: entry.root, gameWorkspaceId: entry.workspaceId }))
    .filter(p => !ctx.direct || p.id === ctx.direct.gameProjectId || ctx.created?.has(p.id)).reverse(), ...ctx.homeProjects];
  async function persist(ctx) {
    await mkdir(indexRoot(), { recursive: true });
    const temp = ctx.file + '.' + randomUUID();
    await writeFile(temp, JSON.stringify([...ctx.records.values()]), { mode: 0o600 });
    await rename(temp, ctx.file);
  }
  async function act(lease, input) {
    const ctx = current;
    check(ctx);
    if (ctx.lease !== lease) throw new Error('游戏工坊已切换');
    if (!input || 'verifiedTemplate' in input || (input.draft && 'verifiedTemplate' in input.draft)) throw new Error('不允许直接传入模板内容');
    // Browsing covers must not acquire the mutable project/preview lock.
    if (input.kind === 'remote-catalog' || input.kind === 'remote-cover') {
      const cache = templateCache();
      const result = input.kind === 'remote-catalog' ? { templates: cache ? await cache.catalog(input.cacheOnly === true) : [] }
        : { coverUrl: await cache?.cover(input.templateId, input.version) };
      check(ctx);
      return result;
    }
    if (ctx.busy) throw new Error('游戏工坊正在切换或处理中');
    ctx.busy = true;
    const previous = ctx.active;
    try {
      if (input.kind === 'pick-workspace-folder') {
        const workspaceRoot = await chooseDirectory(input.templateId);
        check(ctx);
        if (!workspaceRoot) return { canceled: true };
        ctx.selection = { workspaceRoot, templateId: input.templateId };
        return { workspaceRoot };
      }
      let action = input;
      let root;
      let target = ctx.active;
      const creating = input.kind === 'create-workspace';
      if (ctx.direct && input.id && input.kind !== 'open' && ctx.records.get(input.id)?.workspaceId !== ctx.active) throw new Error('找不到游戏项目');
      if (creating) {
        action = input.draft;
        if (!['create', 'remix'].includes(action.kind) || !/^[a-z0-9-]+$/.test(action.templateId ?? '')) throw new Error('无效的游戏模板');
        if (input.selectedFolder !== undefined) {
          // Only accept a folder chosen by the native picker in this workshop lease.
          if (!ctx.selection || ctx.selection.templateId !== action.templateId || ctx.selection.workspaceRoot !== input.selectedFolder) {
            throw new Error('请重新选择游戏工作区文件夹');
          }
          root = ctx.selection.workspaceRoot;
        } else {
          root = await chooseDirectory(action.templateId);
        }
        if (!root) return { canceled: true };
      } else if (input.kind === 'open') {
        if (ctx.direct && !list(ctx).some(p => p.id === input.id)) throw new Error('找不到游戏项目');
        root = ctx.records.get(input.id)?.root;
        if (!root && !ctx.homeProjects.some(p => p.id === input.id)) throw new Error('找不到游戏项目');
        target = ctx.home;
      }
      if ((creating || input.kind === 'try-template') && input.version !== undefined) {
        const cache = templateCache();
        if (!cache) throw new Error('未配置游戏模板服务');
        check(ctx);
        const { entry, files } = await cache.resolve(action.templateId, input.version);
        check(ctx);
        action = { ...action, verifiedTemplate: { entry, files: Array.from(files, ([name, data]) => ({ name, data })) } };
      }
      if (root) {
        if (await realpath(root) !== root) throw new Error('游戏目录已变更');
        if (creating && input.selectedFolder !== undefined) {
          const existing = await lstat(path.join(root, 'JuggleGame')).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
          if (existing) throw new Error('请选择新的游戏工作区文件夹');
          ctx.selection = undefined;
        }
        check(ctx);
        target = ctx.direct && input.id === ctx.direct.gameProjectId && !creating
          ? ctx.home : await ensure(ctx.source, root, creating ? undefined : input.id);
      }
      check(ctx);
      if (target !== ctx.active) {
        ctx.active = target;
        await runtime.open(target, lease);
        check(ctx);
      }
      const result = await runtime.act(lease, action);
      check(ctx);
      if (result.project) {
        const project = result.project;
        if (target === ctx.home && !ctx.direct) ctx.homeProjects = result.projects ?? ctx.homeProjects;
        else {
          root ??= ctx.records.get(project.id)?.root;
          if (!root) throw new Error('找不到游戏工作区');
          updateRecord(ctx, project, root, target);
          if (creating && ctx.direct) (ctx.created ??= new Set()).add(project.id);
          await persist(ctx);
          if (creating) await publish?.({ workspaceId: target, root, gameProjectId: project.id });
          check(ctx);
        }
        return { ...result, projects: list(ctx), gameWorkspaceId: target, workspaceRoot: root };
      }
      return result.projects ? { ...result, projects: list(ctx) } : result;
    } catch (error) {
      if (current === ctx && previous !== ctx.active) {
        ctx.active = previous;
        await runtime.open(previous, lease);
      }
      throw error;
    } finally { ctx.busy = false; }
  }
  return { open, act, forget(lease) { if (current?.lease === lease) current = undefined; } };
}
