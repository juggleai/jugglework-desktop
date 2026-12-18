import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGameWorkspaceRouter, indexedGames } from './gameWorkspaceRouter.mjs';
import { createWorkspaceStore } from './workspace-store.mjs';

test('工坊创建后直接打开原工程，共用会话历史，保留模板和租约校验', async t => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'game-router-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  await mkdir(root);
  const opens = [], published = [];
  let project = { id: 'card' };
  const runtime = {
    async open(id) {
      opens.push(id);
      return id === 'game' ? { workspaceRoot: root, projects: [{ ...project }] } : { projects: [] };
    },
    async act(_, input) {
      if (input.kind === 'bind') project = { ...project, sessionId: input.sessionId };
      if (input.kind === 'templates') return { templates: ['local'] };
      return { project: { ...project } };
    },
  };
  const options = { runtime, indexRoot: () => path.join(dir, 'game-workspace-index'), chooseDirectory: async () => root,
    ensure: async () => 'game', publish: async game => published.push(game) };
  const workshop = createGameWorkspaceRouter(options);
  await workshop.open('source', 'home', 'first');
  await workshop.act('first', { kind: 'create-workspace', draft: { kind: 'remix', templateId: 'demo' } });
  assert.deepEqual(published, [{ workspaceId: 'game', root, gameProjectId: 'card' }]);
  for (const sessionId of ['one', 'two']) await workshop.act('first', { kind: 'bind', id: 'card', sessionId });
  const [entry] = await indexedGames(dir);
  const direct = createGameWorkspaceRouter({ ...options, ensure: () => assert.fail('unexpected home') });
  const initial = await direct.open('game', 'game', 'next', { ...entry, path: root });
  assert.equal(initial.gameWorkspaceId, 'game');
  assert.deepEqual(initial.projects[0].sessionIds, ['one', 'two']);
  await assert.rejects(direct.act('first', { kind: 'open', id: 'card' }), /已切换/);
  await assert.rejects(direct.act('next', { kind: 'open', id: 'foreign' }), /找不到/);
  await assert.rejects(direct.act('next', { kind: 'try-template', verifiedTemplate: {} }), /模板/);
  assert.deepEqual((await direct.act('next', { kind: 'templates' })).templates, ['local']);
  const opened = await direct.act('next', { kind: 'open', id: 'card' });
  assert.equal(opened.workspaceRoot, root);
  assert.equal(opened.gameWorkspaceId, 'game');
  assert.deepEqual(opens, ['home', 'game', 'game']);
  await direct.act('next', { kind: 'bind', id: 'card', sessionId: 'three' });
  assert.deepEqual((await workshop.open('source', 'home', 'again')).projects[0].sessionIds, ['one', 'two', 'three']);
});

test('二次创作仅在确认后创建，拒绝未选、被占用或重复使用的目录', async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'game-remix-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  let picks = 0, creates = 0;
  const workshop = createGameWorkspaceRouter({
    indexRoot: () => path.join(root, 'index'),
    chooseDirectory: async () => ++picks === 1 ? null : root,
    ensure: async () => 'game',
    runtime: {
      open: async () => ({ projects: [] }),
      act: async (_, action) => { creates++; return { project: { id: 'demo', title: action.title } }; },
    },
  });
  await workshop.open('source', 'home', 'lease');
  const pick = () => workshop.act('lease', { kind: 'pick-workspace-folder', templateId: 'demo' });
  const confirm = (selectedFolder = root) => workshop.act('lease', { kind: 'create-workspace', selectedFolder,
    draft: { kind: 'remix', templateId: 'demo', title: '示例' } });
  assert.deepEqual(await pick(), { canceled: true });
  await assert.rejects(confirm(), /重新选择/);
  assert.deepEqual(await pick(), { workspaceRoot: root });
  await assert.rejects(confirm(path.dirname(root)), /重新选择/);
  const occupied = path.join(root, 'JuggleGame');
  await mkdir(occupied);
  await assert.rejects(confirm(), /新的游戏工作区/);
  assert.equal(creates, 0);
  await rm(occupied, { recursive: true });
  assert.equal((await confirm()).project.title, '示例');
  await assert.rejects(confirm(), /重新选择/);
  assert.equal(creates, 1);
  assert.equal(picks, 2);
});

test('桌面工作区同步幂等，保留选中项和其他隐藏登记', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'game-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createWorkspaceStore({ app: { getPath: () => dir }, defaultDenBaseUrl: '', defaultRequireSignin: false, forceRequireSignin: false });
  const workspaces = ['source', 'game', 'hidden'].map(id => ({ id, workspaceType: 'local', path: path.join(dir, id), hidden: id !== 'source' }));
  await store.writeWorkspaceState({ selectedId: 'source', watchedId: 'source', workspaces });
  const games = ['game', 'new'].map(id => ({ id, path: path.join(dir, id), workspaceType: 'local', projectType: 'game', gameProjectId: `card-${id}` }));
  await store.syncGameWorkspaces(games);
  await store.syncGameWorkspaces(games);
  const state = await store.readWorkspaceState();
  assert.equal(state.selectedId, 'source');
  assert.equal(state.workspaces.length, 4);
  assert.deepEqual(state.workspaces.filter(w => w.hidden).map(w => w.id), ['hidden']);
  assert.deepEqual(state.workspaces.filter(w => w.projectType).map(w => w.gameProjectId), ['card-game', 'card-new']);
});
