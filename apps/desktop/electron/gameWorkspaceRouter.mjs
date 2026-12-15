import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The renderer can choose a project ID, never a workspace path. Keep the directory
// index outside the game trees so editing a game cannot grant access to another root.
export function createGameWorkspaceRouter({ runtime, ensure, indexRoot, chooseDirectory, templateCache = () => null }) {
  let current;
  function check(ctx) {
    if (!ctx || ctx !== current) throw new Error('游戏工坊已切换');
  }
  async function open(source, home, lease) {
    const file = path.join(indexRoot(), createHash('sha256').update(source).digest('hex') + '.json');
    const ctx = current = { source, home, lease, file, active: home, records: new Map(), homeProjects: [] };
    const result = await runtime.open(home, lease);
    check(ctx);
    ctx.homeProjects = result.projects;
    const saved = await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return '[]'; throw e; });
    check(ctx);
    for (const entry of JSON.parse(saved)) ctx.records.set(entry.project.id, entry);
    return { ...result, projects: list(ctx), gameWorkspaceId: home };
  }
  const list = ctx => [...Array.from(ctx.records.values(), entry => ({ ...entry.project, workspacePath: entry.root, gameWorkspaceId: entry.workspaceId })).reverse(), ...ctx.homeProjects];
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
      const result = input.kind === 'remote-catalog' ? { templates: cache ? await cache.catalog() : [] }
        : { coverUrl: await cache?.cover(input.templateId, input.version) };
      check(ctx);
      return result;
    }
    if (ctx.busy) throw new Error('游戏工坊正在切换或处理中');
    ctx.busy = true;
    const previous = ctx.active;
    try {
      let action = input;
      let root;
      let target = ctx.active;
      const creating = input.kind === 'create-workspace';
      if (creating) {
        action = input.draft;
        if (!['create', 'remix'].includes(action.kind) || !/^[a-z0-9-]+$/.test(action.templateId ?? '')) throw new Error('无效的游戏模板');
        root = await chooseDirectory(action.templateId);
        if (!root) return { canceled: true };
      } else if (input.kind === 'open') {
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
        check(ctx);
        target = await ensure(ctx.source, root);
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
        if (target === ctx.home) ctx.homeProjects = result.projects ?? ctx.homeProjects;
        else {
          root ??= ctx.records.get(project.id)?.root;
          if (!root) throw new Error('找不到游戏工作区');
          const old = ctx.records.get(project.id)?.project;
          const sessionIds = new Set([...(old?.sessionIds ?? []), old?.sessionId, project.sessionId].filter(Boolean));
          project.sessionIds = [...sessionIds];
          project.workspacePath = root;
          project.gameWorkspaceId = target;
          ctx.records.set(project.id, { root, project, workspaceId: target });
          await persist(ctx);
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
