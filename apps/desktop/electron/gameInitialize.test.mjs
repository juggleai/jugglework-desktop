import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProjectStore } from '../../../modules/juggleGame/projectStore.mjs';
import { createGameInitializer } from './gameInitialize.mjs';
import { indexedGames } from './gameWorkspaceRouter.mjs';

async function fixture(t) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'game-init-')));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 3 }));
  const root = path.join(base, 'work');
  await mkdir(root);
  const ws = { id: 'work-1', path: root, workspaceType: 'local' };
  const input = { root, sessionId: 'session_1', brief: '海底冒险' };
  const published = [];
  const options = {
    moduleRoot: fileURLToPath(new URL('../../../modules/juggleGame/', import.meta.url)),
    userDataDir: base, resolveLocal: async () => ws,
    confirm: async () => assert.fail('unexpected confirmation'),
    publish: async game => published.push(game),
  };
  const init = overrides => createGameInitializer({ ...options, ...overrides });
  return { base, root, ws, input, init, published, games: path.join(root, 'JuggleGame', 'games') };
}

test('自动初始化，跨实例并发只创建一次，返回绑定后的修订并保留会话', async t => {
  const { base, root, ws, input, init, published } = await fixture(t);
  await mkdir(path.join(root, '.opencode'));
  await writeFile(path.join(root, '.git'), 'gitdir: elsewhere');
  const second = { ...input, sessionId: 'session_2' };
  const [a, b, c] = await Promise.all([init()(input), init()(second), init()(second)]);
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.id, b.id);
  assert.deepEqual(b, c);
  assert.equal(b.workspaceId, ws.id);
  assert.deepEqual(published[0], { workspaceId: ws.id, root, gameProjectId: a.id });
  const store = await createProjectStore(root);
  const listed = await store({ kind: 'list' });
  assert.ok('projects' in listed);
  const { projects } = listed;
  assert.equal(projects.length, 1);
  assert.equal(projects[0].revision, b.revision);
  assert.equal(projects[0].sessionId, second.sessionId);
  assert.deepEqual(await store({ kind: 'bound', sessionId: input.sessionId }), { projectId: a.id });
  const entries = await indexedGames(base);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].gameProjectId, a.id);
  const [record] = JSON.parse(await readFile(entries[0].file, 'utf8'));
  assert.deepEqual(record.project.sessionIds, [input.sessionId, second.sessionId]);
  assert.equal(record.project.revision, b.revision);
});

test('非空目录拒绝无写入，确认后保留用户文件并支持桌面打包资源', async t => {
  const { root, input, init } = await fixture(t);
  const file = path.join(root, 'index.html');
  await writeFile(file, 'keep');
  await assert.rejects(init({ confirm: async () => false })(input), /取消/);
  assert.deepEqual(await readdir(root), ['index.html']);
  const result = await init({
    moduleRoot: fileURLToPath(new URL('../resources/juggleGame/', import.meta.url)),
    confirm: async args => {
      assert.deepEqual(args, { root, sessionId: input.sessionId });
      return true;
    },
  })(input);
  assert.equal(result.created, true);
  assert.equal(await readFile(file, 'utf8'), 'keep');
});

test('确认期间出现同名目录时拒绝，不补写或替换', async t => {
  const { root, init, input } = await fixture(t);
  await writeFile(path.join(root, 'notes'), 'x');
  const conflict = path.join(root, 'JuggleGame');
  await assert.rejects(init({ confirm: async () => { await mkdir(conflict); return true; } })(input));
  assert.deepEqual(await readdir(conflict), []);
});

test('拒绝错误工作区、会话和旧工程，不触发 store 的旧版清理', async t => {
  const { root, init, input, ws } = await fixture(t);
  for (const value of [null, { ...ws, workspaceType: 'remote' }, { ...ws, path: tmpdir() }, { ...ws, gameProjectId: 'missing' }]) {
    await assert.rejects(init({ resolveLocal: () => value })(input));
  }
  await assert.rejects(init()({ ...input, sessionId: 'bad' }));
  assert.deepEqual(await readdir(root), []);
  const legacy = path.join(root, 'OpenGame');
  await mkdir(legacy);
  const marker = path.join(legacy, '.jugglework-opengame-v1');
  await writeFile(marker, '1\n');
  await assert.rejects(init()(input), /冲突/);
  assert.equal(await readFile(marker, 'utf8'), '1\n');
});

test('拒绝目录链接及工程内隐藏链接', async t => {
  const { root, base, input, init, games } = await fixture(t);
  const outside = path.join(base, 'outside');
  await mkdir(outside);
  const dest = path.join(root, 'JuggleGame');
  await symlink(outside, dest, 'junction');
  await assert.rejects(init()(input), /链接/);
  await rm(dest);
  const { id } = await init()(input);
  await symlink(outside, path.join(games, id, '.hidden'), 'junction');
  await assert.rejects(init()(input), /链接/);
  assert.deepEqual(await readdir(outside), []);
});

test('拒绝多个工程、损坏卡片及冲突绑定', async t => {
  const { root, input, init, games, ws, published } = await fixture(t);
  const store = await createProjectStore(root);
  const first = await store({ kind: 'create', brief: input.brief });
  assert.ok('project' in first);
  const { project } = first;
  ws.gameProjectId = 'wrong';
  await assert.rejects(init()(input), /冲突/);
  ws.gameProjectId = project.id;
  const second = await store({ kind: 'create', brief: '第二个' });
  assert.ok('project' in second);
  const { project: other } = second;
  await assert.rejects(init()(input), /唯一/);
  await rm(path.join(games, other.id), { recursive: true });
  const file = path.join(games, project.id, 'game.json');
  await writeFile(file, '{');
  await assert.rejects(init()(input));
  assert.equal(await readFile(file, 'utf8'), '{');
  assert.deepEqual(published, []);
});

test('索引损坏或绑定冲突时保留原索引和卡片，修复后可重试', async t => {
  const { base, games, input, init } = await fixture(t);
  const { id } = await init()(input);
  const [{ file }] = await indexedGames(base);
  const original = await readFile(file, 'utf8');
  const card = path.join(games, id, 'game.json');
  const before = await readFile(card, 'utf8');
  const next = { ...input, sessionId: 'session_2' };
  for (const invalid of ['{', original.replace(id, 'wrong')]) {
    await writeFile(file, invalid);
    await assert.rejects(init()(next));
    assert.equal(await readFile(file, 'utf8'), invalid);
    assert.equal(await readFile(card, 'utf8'), before);
  }
  await writeFile(file, original);
  assert.equal((await init()(next)).id, id);
});

test('创建失败清理暂存区；发布失败重试复用项目，保留原来源索引的其他记录', async t => {
  const { base, root, input, init } = await fixture(t);
  await assert.rejects(init()({ ...input, brief: ' ' }));
  assert.deepEqual(await readdir(root), []);
  await assert.rejects(init({ publish: async () => { throw new Error('offline'); } })(input), /offline/);
  const [saved] = await indexedGames(base);
  const file = path.join(path.dirname(saved.file), 'a'.repeat(64) + '.json');
  await rename(saved.file, file);
  const records = JSON.parse(await readFile(file, 'utf8'));
  const sibling = { root: path.join(base, 'other'), workspaceId: 'other', project: { id: 'other' } };
  await writeFile(file, JSON.stringify([...records, sibling]));
  const result = await init()(input);
  assert.equal(result.created, false);
  assert.equal(result.id, saved.gameProjectId);
  assert.equal(result.revision, records[0].project.revision);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8'))[1], sibling);
  assert.equal((await indexedGames(base)).length, 2);
});
