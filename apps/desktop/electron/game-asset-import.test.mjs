import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkGlb } from "../../app/src/react-app/domains/three-d/glb-check.ts";
import { createProjectStore } from "../../../modules/juggleGame/projectStore.mjs";
import { encodePng } from "./juggleGameSheet.mjs";
import { createGameAssetImport } from "./game-asset-import.mjs";
import { createGameAssetHost } from "./game-asset-host.mjs";

const servicePath = fileURLToPath(new URL("../../../modules/juggleGame/service.mjs", import.meta.url));
// Load the renderer contract at test time; it uses bundler-style type imports.
const { gameAssetPlan, spriteMetadata } = await import(new URL("../../app/src/react-app/domains/three-d/assets-config.ts", import.meta.url).href);
const MiB = 1024 ** 2;

function triangle(patch = {}, length = 36) {
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: length }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    ...patch,
  }));
  const size = (json.length + 3) & ~3;
  const data = Buffer.alloc(28 + size + length);
  data.write("glTF"); data.writeUInt32LE(2, 4); data.writeUInt32LE(data.length, 8);
  data.writeUInt32LE(size, 12); data.write("JSON", 16);
  data.fill(32, 20, 20 + size); json.copy(data, 20);
  data.writeUInt32LE(length, 20 + size); data.write("BIN\0", 24 + size);
  data.writeFloatLE(1, 28 + size + 12); data.writeFloatLE(1, 28 + size + 28);
  return data;
}

function sheet(size) {
  return encodePng({ width: size * 4, height: size * 2, data: Buffer.alloc(size * size * 32, 200) });
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "game-asset-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const store = await createProjectStore(root);
  const created = await store({ kind: "create", brief: "星空测试" });
  assert.ok("project" in created && "files" in created);
  const { id, revision } = created.project;
  const event = { event: {}, id: "juggle3d", version: "2.0.0" };
  const game = { id: "ws_test", path: root, gameProjectId: id };
  const config = {
    authorize: async sender => sender.event === event.event && sender.id === event.id && sender.version === event.version,
    resolveGame: async key => key === game.id ? game : undefined,
    resolveInstalledService: async () => ({ servicePath }),
  };
  const create = (overrides = {}) => createGameAssetImport({ ...config, ...overrides });
  const inspect = { kind: "inspect", workspaceId: game.id, projectId: id };
  const input = { ...inspect, kind: "import", revision, ...gameAssetPlan("model", 128, { glb: triangle() }) };
  const dir = path.join(root, "JuggleGame", "games", id);
  const bytes = created.files.reduce((sum, file) => sum + file.data.length, 0);
  return { create, event, inspect, input, game, dir, bytes, store };
}

test("真实服务：完整相对路径、修订、字节数和离线模块与前端契约一致", async t => {
  const { create, event, inspect, input, dir, bytes } = await fixture(t);
  const { request } = create();
  const before = await request(event, inspect);
  assert.deepEqual(before, { title: "星空测试", revision: input.revision, bytes });
  const entry = await readFile(path.join(dir, "index.html"));
  const glb = triangle({ nodes: [{ mesh: 0, name: "'; throw Error('injected'); //" }] });
  checkGlb(Uint8Array.from(glb).buffer);
  const view = Buffer.concat([Buffer.of(1), glb, Buffer.of(2)]).subarray(1, -1);
  const png = sheet(128);
  const plan = gameAssetPlan("both", 128, { glb: view, png });
  const pending = request(event, { ...input, ...plan });
  plan.files[0].name = "../index.html";
  plan.module.exports[0].name = "bad();";
  view.fill(0);
  const result = await pending;
  assert.ok("folder" in result);
  assert.match(result.folder, /^assets\/juggle3d\/[a-f0-9-]{36}$/);
  const names = ["model.glb", "sprites.png", "sprites.json", "asset.mjs"];
  assert.deepEqual(result.files, names.map(name => `${result.folder}/${name}`));
  const [model, image, metadata, code] = await Promise.all(result.files.map(name => readFile(path.join(dir, name))));
  assert.deepEqual(model, glb);
  assert.deepEqual(image, png);
  assert.deepEqual(JSON.parse(metadata.toString()), spriteMetadata("sprites.png", 128));
  assert.doesNotMatch(code.toString(), /injected|fetch\(|https?:|eval\(|import\(/);
  const asset = await import(pathToFileURL(path.join(dir, result.folder, "asset.mjs")).href);
  assert.deepEqual(asset.sprites, spriteMetadata("sprites.png", 128));
  assert.equal(asset.spriteUrl, pathToFileURL(path.join(dir, result.folder, "sprites.png")).href);
  assert.ok(asset.modelBytes() instanceof ArrayBuffer);
  assert.deepEqual(Buffer.from(asset.modelBytes()), glb);
  assert.notEqual(asset.modelBytes(), asset.modelBytes());
  assert.notEqual(result.revision, before.revision);
  assert.equal(result.bytes, bytes + model.length + image.length + metadata.length + code.length);
  assert.deepEqual(await request(event, inspect), { title: result.title, revision: result.revision, bytes: result.bytes });
  assert.deepEqual(await readFile(path.join(dir, "index.html")), entry);
});

test("同一修订并发只写一次，后续独立目录；单类资源的缺省导出为 null", async t => {
  const { create, event, input, dir } = await fixture(t);
  const { request } = create();
  const results = await Promise.allSettled([request(event, input), request(event, input)]);
  const ok = results.find(item => item.status === "fulfilled");
  assert.ok(ok);
  assert.equal(results.find(item => item.status === "rejected")?.reason.code, "GAME_REVISION_CONFLICT");
  const model = ok.value;
  assert.ok("folder" in model);
  assert.deepEqual(model.files, ["model.glb", "asset.mjs"].map(name => `${model.folder}/${name}`));
  const asset = folder => import(pathToFileURL(path.join(dir, folder, "asset.mjs")).href);
  const first = await asset(model.folder);
  assert.equal(first.spriteUrl, null);
  assert.equal(first.sprites, null);
  const sprites = await request(event, { ...input, revision: model.revision, ...gameAssetPlan("sprites", 256, { png: sheet(256) }) });
  assert.ok("folder" in sprites);
  assert.deepEqual(sprites.files, ["sprites.png", "sprites.json", "asset.mjs"].map(name => `${sprites.folder}/${name}`));
  assert.notEqual(model.folder, sprites.folder);
  const second = await asset(sprites.folder);
  assert.equal(second.modelBytes(), null);
  assert.deepEqual(second.sprites, spriteMetadata("sprites.png", 256));
  assert.deepEqual(Buffer.from(first.modelBytes()), triangle());
  assert.equal((await readdir(path.join(dir, "assets/juggle3d"))).length, 2);
});

test("第二个工坊通过宿主写入独立纯 PNG 批次，写入前撤权时不落盘", async t => {
  const { game, inspect, input, dir, bytes } = await fixture(t);
  const item = { ...game, name: "星空", projectType: "game", workspaceType: "local" };
  const event = { senderFrame: { url: "app://test" } };
  const calls = [];
  let revoke = true;
  const { handle } = createGameAssetHost({
    assertHost: sender => assert.equal(sender, event), trusted: url => url === event.senderFrame.url,
    blocked: () => false, requireGame: async () => {}, readWorkspaces: async () => [item],
    runtimeManager: { gameWorkspace: () => item, localGameTarget: () => item },
    resolveInstalledService: () => ({ servicePath }),
    workshopAllowed: async (...args) => { calls.push(args); return !(revoke && calls.length === 3); },
  });
  const send = request => handle(event, "workshop-icons", "2.5.0", request);
  const png = encodePng({ width: 23, height: 19, data: Buffer.alloc(23 * 19 * 4, 120) });
  const batch = { ...inspect, kind: "import", revision: input.revision, files: [{ name: "badge", format: "png", bytes: png }] };
  assert.deepEqual(await send(batch), { ok: false, code: "DESKTOP_PLUGIN_NOT_INSTALLED" });
  assert.ok(!(await readdir(dir)).includes("assets"));
  revoke = false;
  const result = await send(batch);
  assert.ok(result.ok && "folder" in result);
  assert.match(result.folder, /^assets\/workshop-icons\/[a-f0-9-]{36}$/);
  assert.deepEqual(result.files, [`${result.folder}/badge.png`]);
  assert.deepEqual(await readdir(path.join(dir, result.folder)), ["badge.png"]);
  assert.deepEqual(await readFile(path.join(dir, result.files[0])), png);
  assert.equal(result.bytes, bytes + png.length);
  assert.notEqual(result.revision, batch.revision);
  assert.deepEqual(await send(inspect), { ok: true, title: result.title, revision: result.revision, bytes: result.bytes });
  assert.deepEqual(calls, Array(8).fill(["workshop-icons", "2.5.0", "game:assets"]));
});

test("任意图集矩形按实际 PNG 边界校验，允许不同的逻辑名和模块导出", async t => {
  const { create, event, input, dir } = await fixture(t);
  const { request } = create();
  const image = { name: "icons", format: "png", bytes: encodePng({ width: 15, height: 20, data: Buffer.alloc(15 * 20 * 4) }) };
  const batch = rect => ({ ...input, files: [image, { name: "layout", format: "json", text: JSON.stringify({
    image: "icons.png", width: 15, height: 20, frames: [{ x: 3, y: 8, width: 12, height: 12, ...rect }],
  }) }], module: { name: "pack", exports: [
    { name: "iconsUrl", type: "url", from: "icons" }, { name: "layout", type: "json", from: "layout" },
  ] } });
  for (const rect of [{ x: -1 }, { y: 9 }, { width: 13 }, { height: 0 }, { x: 0.5 }]) {
    await assert.rejects(request(event, batch(rect)), { code: "GAME_FILE_REJECTED" });
  }
  const result = await request(event, batch({}));
  assert.ok("folder" in result);
  const asset = await import(pathToFileURL(path.join(dir, result.folder, "pack.mjs")).href);
  assert.deepEqual(Object.keys(asset), ["iconsUrl", "layout"]);
  assert.equal(asset.iconsUrl, pathToFileURL(path.join(dir, result.folder, "icons.png")).href);
  assert.equal(asset.layout.frames[0].width, 12);
});

test("拒绝未授权、跨工作区、隐藏目标及自定义路径和源码", async t => {
  const { create, event, input, inspect, game } = await fixture(t);
  let calls = 0;
  const { request } = create({ resolveInstalledService: () => { calls++; return { servicePath }; } });
  await assert.rejects(request({ ...event, event: {} }, inspect), { code: "GAME_UNAUTHORIZED" });
  await assert.rejects(request({ ...event, id: "../escape" }, input), { code: "GAME_INPUT_INVALID" });
  await assert.rejects(request({ ...event, version: "latest" }, input), { code: "GAME_INPUT_INVALID" });
  await assert.rejects(request(event, { ...input, workspaceId: "other" }), { code: "GAME_PROJECT_MISMATCH" });
  await assert.rejects(request(event, { ...inspect, projectId: randomUUID() }), { code: "GAME_PROJECT_MISMATCH" });
  for (const patch of [{ root: game.path }, { path: "index.html" }, { projectId: "../outside" }, { folder: ".." },
    { source: "throw 0" }, { sprites: {} }, { files: [] }, { revision: undefined }, { glb: undefined },
    { sample: false }, { id: event.id }, { version: event.version }, { outputs: ["model"] }]) {
    await assert.rejects(request(event, { ...input, ...patch }), { code: "GAME_INPUT_INVALID" });
  }
  Object.assign(game, { hidden: true });
  await assert.rejects(request(event, input), { code: "GAME_PROJECT_MISMATCH" });
  assert.equal(calls, 0);
});

test("只接受与资源匹配的固定输出类型，拒绝自定义文件、脚本和越界元数据", async t => {
  const { create, event, input, dir } = await fixture(t);
  let calls = 0;
  const { request } = create({ resolveInstalledService: () => { calls++; return { servicePath }; } });
  const both = { ...input, ...gameAssetPlan("both", 128, { glb: triangle(), png: sheet(128) }) };
  const [model, sheetFile, meta] = both.files;
  for (const files of [undefined, [], [model, model], Array(17).fill(model), Array(2), [null],
    [{ ...model, bytes: triangle().buffer }], [{ ...model, source: "throw 0" }], [{ ...model, format: "mjs" }],
    [{ ...meta, text: {} }], [{ ...meta, text: "0".repeat(4097) }], [{ ...meta, text: "图".repeat(1400) }],
    ...["../x", "x/y", "a\\b", "a.js", "a:b", "con", "lpt9", "__proto__", "constructor", "x'"].map(name => [{ ...model, name }])]) {
    await assert.rejects(request(event, { ...input, files }), { code: "GAME_INPUT_INVALID" });
  }
  const entry = both.module.exports[0];
  for (const patch of [{ name: "../asset" }, { source: "throw 0" }, { exports: [] }, { exports: [entry, entry] },
    ...[{ name: "x;alert()" }, { name: "then" }, { name: "default" }, { type: "script" }, { from: "model" },
      { from: "../sprites" }, { from: undefined }, { content: "throw 0" }].map(p => ({ exports: [{ ...entry, ...p }] }))]) {
    await assert.rejects(request(event, { ...both, module: { ...both.module, ...patch } }), { code: "GAME_INPUT_INVALID" });
  }
  const rejectJson = text => assert.rejects(request(event, { ...both, files: [model, sheetFile, { ...meta, text }] }),
    { code: "GAME_FILE_REJECTED" });
  const data = spriteMetadata("sprites.png", 128);
  for (const patch of [{ image: "../sprites.png" }, { image: "other.png" }, { source: "throw" }, { width: 1 }, { frames: [] },
    { camera: { ...data.camera, projection: `\");throw 0;//` } }, { title: "</script>" }, { title: "data:text/html" },
    { rows: 0 }, { frameWidth: -1 }, { extra: { constructor: {} } }, { extra: { prototype: {} } },
    { camera: { ...data.camera, path: "index.html" } }, { frames: data.frames.map(f => ({ ...f, x: data.width })) },
    { frames: data.frames.map(f => ({ ...f, azimuthDegrees: "0;throw 0" })) }]) {
    await rejectJson(JSON.stringify({ ...data, ...patch }));
  }
  for (const text of ["not JSON", "null", '{"__proto__":{}}', '{"n":1,"n":2}', '{"a":1e999}',
    '{"k":[[[[[[[[[0]]]]]]]]]}', JSON.stringify({ a: Array(513).fill(0) })]) {
    await rejectJson(text);
  }
  assert.equal(calls, 0);
  assert.ok(!(await readdir(dir)).includes("assets"));
});

test("宿主按插件清单写入并保留有效的相机数据，不推算角度", async t => {
  const { create, event, input, dir } = await fixture(t);
  const plan = gameAssetPlan("sprites", 512, { png: sheet(512) });
  const data = spriteMetadata("sprites.png", 512);
  data.camera.elevationDegrees = 20;
  for (const frame of data.frames) frame.azimuthDegrees += 5;
  const result = await create().request(event, { ...input, ...plan,
    files: [{ ...plan.files[1], text: JSON.stringify(data) }, plan.files[0]] });
  assert.ok("folder" in result);
  assert.deepEqual(result.files, ["sprites.json", "sprites.png", "asset.mjs"].map(name => `${result.folder}/${name}`));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, result.files[0]), "utf8")), data);
  const asset = await import(pathToFileURL(path.join(dir, result.files[2])).href);
  assert.deepEqual(asset.sprites, data);
});

test("写入前复核服务、授权和工作区绑定，旧请求被 drain 取消", async t => {
  const { create, event, input, game, dir } = await fixture(t);
  let allowed = true;
  for (const code of ["GAME_UNAUTHORIZED", "GAME_PROJECT_MISMATCH", "GAME_PLUGIN_CHANGED"]) {
    let calls = 0;
    const oldPath = game.path;
    const { request } = create({ authorize: () => allowed, resolveInstalledService: () => {
      if (++calls === 2) {
        if (code === "GAME_UNAUTHORIZED") allowed = false;
        if (code === "GAME_PROJECT_MISMATCH") game.path += "-changed";
        if (code === "GAME_PLUGIN_CHANGED") return { servicePath: servicePath + ".changed" };
      }
      return { servicePath };
    } });
    await assert.rejects(request(event, input), { code });
    game.path = oldPath;
    allowed = true;
  }
  const blocked = Promise.withResolvers(), release = Promise.withResolvers();
  let count = 0;
  const { request, drain } = create({ resolveInstalledService: async () => {
    if (++count === 2) { blocked.resolve(); await release.promise; }
    return { servicePath };
  } });
  const first = request(event, input);
  await blocked.promise;
  const queued = request(event, input);
  await drain();
  release.resolve();
  await Promise.all([first, queued].map(job => assert.rejects(job, { code: "GAME_PLUGIN_CHANGED" })));
  assert.ok(!(await readdir(dir)).includes("assets"));
  assert.notEqual((await request(event, input)).revision, input.revision);
});

test("外部编辑与 files 到 write 之间的修订变化均拒绝", async t => {
  const { create, event, input, inspect, store, dir } = await fixture(t);
  let count = 0;
  const { request } = create({ resolveInstalledService: async () => {
    if (++count === 2) await store({ kind: "meta", id: input.projectId, revision: input.revision, title: "新标题" });
    return { servicePath };
  } });
  await assert.rejects(request(event, input), { code: "GAME_REVISION_CONFLICT" });
  await writeFile(path.join(dir, "client.js"), "// external edit");
  const current = await store({ kind: "files", id: input.projectId });
  assert.ok("project" in current && current.project.externalEdit);
  await assert.rejects(request(event, inspect), { code: "GAME_EXTERNAL_EDIT" });
  await assert.rejects(request(event, { ...input, revision: current.project.revision }), { code: "GAME_EXTERNAL_EDIT" });
  assert.ok(!(await readdir(dir)).includes("assets"));
});

test("拒绝伪造、外链、越界 GLB 以及尺寸、CRC 或结束块错误的 PNG", async t => {
  const { create, event, input } = await fixture(t);
  const { request } = create();
  for (const glb of [Buffer.from("glTF"), triangle().subarray(0, -1), triangle({ asset: { version: "1.0" } }),
    triangle({ buffers: [{ byteLength: 36, uri: "other.bin" }] }), triangle({ images: [{ uri: "https://example.invalid/" }] }),
    triangle({ bufferViews: [{ buffer: 0, byteLength: 37 }] }), triangle({ nodes: [{ mesh: 0, children: [0] }] }),
    triangle({ meshes: [] }), triangle({ extensionsUsed: ["unknown"] })]) {
    await assert.rejects(request(event, { ...input, ...gameAssetPlan("model", 128, { glb }) }), { code: "GAME_FILE_REJECTED" });
  }
  const badCrc = sheet(128);
  badCrc[29] ^= 1;
  for (const png of [badCrc, sheet(256), sheet(128).subarray(0, -12), Buffer.concat([sheet(128), Buffer.of(0)])]) {
    await assert.rejects(request(event, { ...input, ...gameAssetPlan("both", 128, { png, glb: triangle() }) }), { code: "GAME_FILE_REJECTED" });
  }
  const { module, ...batch } = input;
  await assert.rejects(request(event, { ...batch, files: [
    { name: "large", format: "png", bytes: sheet(512) }, { name: "small", format: "png", bytes: sheet(128) },
  ] }), { code: "GAME_FILE_REJECTED" });
});

test("8 MiB 包含模块内嵌副本，32 MiB 包含已有资源和全部新增文件", async t => {
  const { create, event, input, dir, store, bytes } = await fixture(t);
  const { request } = create();
  await assert.rejects(request(event, { ...input, ...gameAssetPlan("model", 128, { glb: triangle({}, 4 * MiB) }) }),
    { code: "GAME_FILE_REJECTED" });
  let revision = input.revision;
  for (let n = 0; n < 4; n++) {
    const result = await store({ kind: "write", id: input.projectId, revision,
      files: [{ name: `art-${n}.bin`, content: "0".repeat(8 * MiB - (n === 0 ? bytes + triangle().length : 0)) }] });
    assert.ok("project" in result);
    revision = result.project.revision;
  }
  await assert.rejects(request(event, { ...input, revision }), { code: "GAME_PROJECT_TOO_LARGE" });
  assert.ok(!(await readdir(dir)).includes("assets"));
});
