import { randomUUID } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { isWorkshopId, isWorkshopVersion } from "./juggle3DDeclaration.mjs";
import { LEGACY_ROOT_DIRECTORY } from "./jugglegame-legacy-names.mjs";
import { requireInstalledJuggleGameService } from "./juggleGamePlugin.mjs";
import { requestJuggleGameService } from "./juggleGameService.mjs";

const MiB = 1024 ** 2;
const projectIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const revisionPattern = /^[0-9a-f]{64}$/;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function checkBatch(bytes) {
  if (bytes > 8 * MiB) fail("GAME_FILE_REJECTED", "含离线模块的单次写入不得超过 8 MiB");
}

function inputOk(ok) {
  if (!ok) fail("GAME_INPUT_INVALID", "无效的资源批次");
}

function record(value, keys) {
  inputOk(value && Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key)));
}

function entries(value) {
  inputOk(Array.isArray(value) && value.length > 0 && value.length <= 16 &&
    Reflect.ownKeys(value).length === value.length + 1);
  for (let i = 0; i < value.length; i++) inputOk(Object.hasOwn(value, i));
  return value;
}

function logicalName(name) {
  inputOk(typeof name === "string" && /^[a-z][a-z0-9_-]{0,47}$/.test(name) &&
    !/^(con|prn|aux|nul|com\d|lpt\d|constructor|prototype)$/.test(name));
  return name;
}

// Only data references, never source, expressions, extensions or paths. The
// export type determines the referenced format, even for a shared basename.
function snapshotModule(module, files) {
  record(module, ["name", "exports"]);
  const names = new Set();
  const exports = entries(module.exports).map(item => {
    record(item, ["name", "type", "from"]);
    const { name, type, from } = item;
    inputOk(typeof name === "string" && /^[a-z][a-zA-Z0-9]{0,47}$/.test(name) && !names.has(name) &&
      !["default", "then", "constructor", "prototype"].includes(name));
    names.add(name);
    const format = type === "bytes" ? "glb" : type === "url" ? "png" : type === "json" ? "json" : null;
    inputOk(format);
    const file = from === null ? null : files.find(file => file.format === format && file.name === from);
    inputOk(file !== undefined);
    return { name, type, file };
  });
  return { name: logicalName(module.name), exports };
}

// Snapshot before the first await. Do not retain renderer objects or underlying buffers.
function snapshot(input) {
  const { kind, workspaceId, projectId, revision } = input ?? {};
  const fields = ["kind", "workspaceId", "projectId"];
  inputOk(kind === "inspect" || kind === "import");
  if (kind === "import") fields.push("revision", "files");
  if (kind === "import" && Object.hasOwn(input, "module")) fields.push("module");
  record(input, fields);
  inputOk(typeof workspaceId === "string" && /^[\w-]{1,128}$/.test(workspaceId) &&
    typeof projectId === "string" && projectIdPattern.test(projectId));
  if (kind === "inspect") return { kind, workspaceId, projectId };
  inputOk(typeof revision === "string" && revisionPattern.test(revision));
  const names = new Set();
  let bytes = 0;
  const files = entries(input.files).map(file => {
    const format = file?.format;
    inputOk(["glb", "png", "json"].includes(format));
    record(file, ["name", "format", format === "json" ? "text" : "bytes"]);
    const name = logicalName(file.name), filename = `${name}.${format}`;
    inputOk(!names.has(filename));
    names.add(filename);
    if (format === "json") {
      const text = file.text;
      inputOk(typeof text === "string" && text.length <= 4096 && Buffer.byteLength(text) <= 4096);
      checkBatch(bytes += Buffer.byteLength(text));
      return { format, name, filename, text };
    }
    const data = file.bytes;
    inputOk(data instanceof Uint8Array && data.byteLength > 0);
    checkBatch(bytes += data.byteLength);
    return { format, name, filename, data: Buffer.from(data) };
  });
  const module = Object.hasOwn(input, "module") ? snapshotModule(input.module, files) : null;
  let embedded = 0;
  for (const { type, file } of module?.exports ?? []) {
    if (type === "bytes" && file) embedded += 4 * Math.ceil(file.data.length / 3);
  }
  checkBatch(bytes + embedded);
  return { kind, workspaceId, projectId, revision, files, module, bytes };
}

function valid(ok) {
  if (!ok) fail("GAME_FILE_REJECTED", "无效或不支持的内嵌 GLB 2.0 模型");
}

function list(value, max, min = 0) {
  valid(Array.isArray(value) && value.length >= min && value.length <= max);
  return value;
}

function uint(value, max) {
  valid(Number.isSafeInteger(value) && value >= 0 && value <= max);
  return value;
}

// The renderer's checkGlb handles rendering budgets. Independently identify the
// container and static geometry here, including unused resource definitions.
function checkGlb(data) {
  const word = offset => data.readUInt32LE(offset);
  valid(data.length >= 32 && word(0) === 0x46546c67 && word(4) === 2 && word(8) === data.length);
  const size = word(12), bin = 20 + size;
  valid(word(16) === 0x4e4f534a && size <= 2 * MiB && size % 4 === 0 && bin + 8 < data.length);
  valid(word(bin + 4) === 0x004e4942 && word(bin) % 4 === 0 && bin + 8 + word(bin) === data.length);
  let doc;
  try {
    const json = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(20, bin));
    let depth = 0, tokens = 0, quoted = false;
    for (let i = 0; i < json.length; i++) {
      const c = json[i];
      if (quoted && c === "\\") i++;
      else if (c === '"') quoted = !quoted;
      else if (!quoted) {
        if (c === "{" || c === "[") valid(++depth <= 32);
        if (c === "}" || c === "]") depth--;
        if (c === "{" || c === "[" || c === ",") valid(++tokens <= 100_000);
      }
    }
    doc = JSON.parse(json, (key, value) => {
      valid(!/^(uri|url|__proto__|constructor|prototype|sparse)$/i.test(key));
      if (key === "extras") valid(value && !Array.isArray(value) && typeof value === "object" && !Object.keys(value).length);
      if (key === "extensions") valid(value && Object.keys(value).length === 1 && value.EXT_texture_webp);
      if (typeof value === "string") valid(value.length <= 512 && !/[<>]|(?:javascript|vbscript|data)\s*:/i.test(value));
      if (typeof value === "number") valid(Number.isFinite(Math.fround(value)));
      return value;
    });
  } catch { valid(false); }
  valid(doc?.asset?.version === "2.0" && [undefined, "2.0"].includes(doc.asset.minVersion));
  const fields = "asset scene scenes nodes meshes buffers bufferViews accessors materials textures images samplers extensionsUsed extensionsRequired extras".split(" ");
  valid(Object.keys(doc).every(key => fields.includes(key)));
  for (const ext of [doc.extensionsUsed, doc.extensionsRequired]) {
    if (ext !== undefined) valid(list(ext, 1).every(name => name === "EXT_texture_webp"));
  }
  const length = uint(list(doc.buffers, 1, 1)[0]?.byteLength, word(bin));
  valid(length > 0 && word(bin) - length <= 3);
  const bytes = data.subarray(bin + 8, bin + 8 + length);
  let copied = 0;
  const views = list(doc.bufferViews, 8192, 1).map(view => {
    valid(view?.buffer === 0);
    const { byteOffset = 0, byteLength, byteStride } = view;
    valid(uint(byteLength, length) > 0 && uint(byteOffset, length) + byteLength <= length);
    valid(byteStride === undefined || (uint(byteStride, 252) >= 4 && byteStride % 4 === 0));
    valid((copied += byteLength) <= 64 * MiB);
    return { byteOffset, byteLength, byteStride };
  });
  const images = list(doc.images === undefined ? [] : doc.images, 64);
  for (const image of images) {
    const view = views[uint(image?.bufferView, views.length - 1)];
    const start = view.byteOffset, end = start + view.byteLength;
    const payload = bytes.subarray(start, end);
    valid(!view.byteStride && (
      (image.mimeType === "image/png" && payload.toString("hex", 0, 16) === "89504e470d0a1a0a0000000d49484452") ||
      (["image/jpeg", "image/jpg"].includes(image.mimeType) && payload.toString("hex", 0, 3) === "ffd8ff") ||
      (image.mimeType === "image/webp" && payload.toString("latin1", 0, 4) === "RIFF" && payload.toString("latin1", 8, 12) === "WEBP" && payload.readUInt32LE(4) + 8 === payload.length)
    ));
  }
  for (const texture of list(doc.textures === undefined ? [] : doc.textures, 64)) {
    valid(texture && (texture.source !== undefined || texture.extensions));
    if (texture.source !== undefined) uint(texture.source, images.length - 1);
    if (texture.extensions) {
      const source = uint(texture.extensions.EXT_texture_webp.source, images.length - 1);
      valid(images[source].mimeType === "image/webp" && doc.extensionsUsed?.includes("EXT_texture_webp"));
    }
  }
  let decoded = 0;
  const accessors = list(doc.accessors, 8192, 1).map(a => {
    const view = views[uint(a?.bufferView, views.length - 1)];
    const components = ["SCALAR", "VEC2", "VEC3", "VEC4"].indexOf(a.type) + 1;
    const width = a.componentType === 5121 ? 1 : a.componentType === 5123 ? 2 : [5125, 5126].includes(a.componentType) ? 4 : 0;
    const offset = a.byteOffset === undefined ? 0 : uint(a.byteOffset, view.byteLength);
    const packed = components * width, stride = view.byteStride ?? packed;
    valid(packed && stride >= packed && (view.byteOffset + offset) % width === 0 && uint(a.count, 6_000_000) > 0);
    valid(offset + (a.count - 1) * stride + packed <= view.byteLength && (decoded += a.count * stride) <= 128 * MiB);
    const index = components === 1, float = a.componentType === 5126;
    valid(index ? !float && !view.byteStride : a.componentType !== 5125);
    valid((a.normalized === undefined ? false : a.normalized) === (!index && !float));
    let maxIndex = 0;
    for (let i = 0, p = view.byteOffset + offset; i < a.count; i++, p += stride) {
      if (index) maxIndex = Math.max(maxIndex, bytes.readUIntLE(p, width));
      if (float) for (let c = 0; c < packed; c += 4) valid(Number.isFinite(bytes.readFloatLE(p + c)));
    }
    return { components, float, maxIndex, count: a.count };
  });
  const materials = list(doc.materials === undefined ? [] : doc.materials, 512);
  const meshes = list(doc.meshes, 2048, 1);
  for (const mesh of meshes) {
    for (const p of list(mesh?.primitives, 2048, 1)) {
      const pos = accessors[uint(p?.attributes?.POSITION, accessors.length - 1)];
      valid(p.mode === undefined || p.mode === 4);
      if (p.material !== undefined) uint(p.material, materials.length - 1);
      for (const [key, id] of Object.entries(p.attributes)) {
        const attr = accessors[uint(id, accessors.length - 1)];
        valid(pos.count === attr.count && (key === "TEXCOORD_0" || key === "TEXCOORD_1" ? attr.components === 2
          : key === "COLOR_0" ? attr.components >= 3 : key === "TANGENT" ? attr.float && attr.components === 4
          : (key === "POSITION" || key === "NORMAL") && attr.float && attr.components === 3));
      }
      if (p.indices === undefined) valid(pos.count % 3 === 0);
      else {
        const index = accessors[uint(p.indices, accessors.length - 1)];
        valid(index.components === 1 && index.maxIndex < pos.count && index.count % 3 === 0);
      }
    }
  }
  const nodes = list(doc.nodes, 4096, 1), seen = new Set();
  let draws = 0;
  function visit(id, depth) {
    const node = nodes[uint(id, nodes.length - 1)];
    valid(node && depth <= 64 && !seen.has(id));
    seen.add(id);
    if (node.mesh !== undefined) valid((draws += meshes[uint(node.mesh, meshes.length - 1)].primitives.length) <= 2048);
    if (node.children !== undefined) for (const child of list(node.children, 4096)) visit(child, depth + 1);
  }
  valid(doc.scene === undefined || doc.scene === 0);
  for (const id of list(list(doc.scenes, 1, 1)[0]?.nodes, 4096, 1)) visit(id, 1);
  valid(draws > 0 && seen.size === nodes.length);
}

// Canvas emits 8-bit non-interlaced RGB(A). Check the whole stream, not just
// IHDR; bound inflation by verified dimensions before allocating pixel data.
function checkPng(png, remainingPixels) {
  function check(ok) {
    if (!ok) fail("GAME_FILE_REJECTED", "无效或不支持的 PNG 图片");
  }
  check(png.length >= 57 && png.toString("hex", 0, 16) === "89504e470d0a1a0a0000000d49484452");
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  check(width > 0 && width <= 4096 && height > 0 && height <= 4096 && width * height <= remainingPixels);
  check(png[24] === 8 && [2, 6].includes(png[25]) && png.readUIntBE(26, 3) === 0);
  const chunks = [];
  const ancillary = new Map([["sRGB", 1], ["gAMA", 4], ["cHRM", 32], ["pHYs", 9], ["sBIT", png[25] === 6 ? 4 : 3]]);
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset), end = offset + 8 + length;
    const type = png.toString("latin1", offset + 4, offset + 8);
    check(end + 4 <= png.length && crc32(png.subarray(offset + 4, end)) === png.readUInt32BE(end));
    if (type === "IEND") {
      check(!length && end + 4 === png.length && chunks.length);
      const stride = 1 + width * (png[25] === 6 ? 4 : 3);
      const maxOutputLength = stride * height;
      try {
        const compressed = Buffer.concat(chunks);
        // Node's declarations omit the info:true overload.
        const result = /** @type {unknown} */ (inflateSync(compressed, { maxOutputLength, info: true }));
        const { buffer, engine } = /** @type {{buffer: Buffer, engine: {bytesWritten: number}}} */ (result);
        check(engine.bytesWritten === compressed.length && buffer.length === maxOutputLength);
        for (let row = 0; row < buffer.length; row += stride) check(buffer[row] <= 4);
      } catch { check(false); }
      return { width, height };
    }
    if (type === "IDAT") {
      check(chunks.length < 4096);
      chunks.push(png.subarray(offset + 8, end));
    } else if (offset !== 8) {
      check(!chunks.length && ancillary.get(type) === length && ancillary.delete(type));
    }
    offset = end + 4;
  }
  check(false);
}

function safe(ok) {
  if (!ok) fail("GAME_FILE_REJECTED", "无效的资源数据或图集范围");
}

// Canonical JSON with token strings only. The sole filename allowed is an
// atlas reference resolved against a PNG validated in this very batch.
function checkJson(text, images) {
  let data;
  try { data = JSON.parse(text); } catch { safe(false); }
  safe(data && typeof data === "object" && !Array.isArray(data));
  let count = 0;
  function visit(value, depth) {
    safe(depth <= 8 && ++count <= 512);
    if (typeof value === "number") safe(Number.isFinite(value));
    if (typeof value === "string") safe(/^[a-zA-Z0-9_+-]{1,96}$/.test(value));
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(item => visit(item, depth + 1));
    for (const [key, item] of Object.entries(value)) {
      safe(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(key) && !Object.hasOwn(Object.prototype, key) &&
        !/^(prototype|constructor|path|file|filename|url|uri|src|href|source|code|script|html|style|import|export)$/i.test(key));
      if (key === "image") safe(depth === 0 && images.has(item));
      else {
        safe(key !== "frames" || depth === 0);
        visit(item, depth + 1);
      }
    }
  }
  visit(data, 0);
  safe(JSON.stringify(data) === text); // Also rejects duplicate keys.
  if (!("frames" in data || "image" in data)) return;
  const { image, width, height, frames, columns, rows, frameWidth, frameHeight } = data;
  const png = images.get(image);
  safe(png && width === png.width && height === png.height && Array.isArray(frames) && frames.length);
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const grid = [columns, rows, frameWidth, frameHeight];
  const regular = grid.some(n => n !== undefined);
  if (regular) safe(grid.every(positive) && columns * rows === frames.length &&
    columns * frameWidth === width && rows * frameHeight === height);
  for (const [index, frame] of frames.entries()) {
    safe(frame && Number.isSafeInteger(frame.x) && frame.x >= 0 && Number.isSafeInteger(frame.y) && frame.y >= 0 &&
      positive(frame.width) && positive(frame.height) && frame.x + frame.width <= width && frame.y + frame.height <= height &&
      (frame.index === undefined || frame.index === index));
    if (regular) safe(frame.width === frameWidth && frame.height === frameHeight &&
      frame.x === index % columns * frameWidth && frame.y === Math.floor(index / columns) * frameHeight);
  }
}

// Local bindings are host-generated; export aliases cannot shadow builtins.
function moduleSource(exports) {
  return exports.map(({ name, type, file }, index) => {
    let expression = "null";
    if (type === "json" && file) expression = `JSON.parse(${JSON.stringify(file.text)})`;
    if (type === "url" && file) expression = `new URL('./${file.filename}',import.meta.url).href`;
    if (type === "bytes") expression = file ? `function () {
  const raw = atob("${file.data.toString("base64")}");
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  return data.buffer;
}` : "function () { return null; }";
    return `const _${index} = ${expression};\nexport { _${index} as ${name} };\n`;
  }).join("");
}

function materialize(workshopId, batch) {
  const images = new Map();
  // Share the original maximum decoded pixel budget across the whole batch.
  let remainingPixels = 2 * 1024 ** 2;
  for (const file of batch.files) {
    if (file.format === "glb") checkGlb(file.data);
    if (file.format === "png") {
      const image = checkPng(file.data, remainingPixels);
      remainingPixels -= image.width * image.height;
      images.set(file.filename, image);
    }
  }
  const folder = `assets/${workshopId}/${randomUUID()}`;
  const files = batch.files.map(file => {
    const name = `${folder}/${file.filename}`;
    if (file.format === "json") {
      checkJson(file.text, images);
      return { name, content: file.text };
    }
    return { name, base64: file.data.toString("base64") };
  });
  let bytes = batch.bytes;
  if (batch.module) {
    const content = moduleSource(batch.module.exports);
    checkBatch(bytes += Buffer.byteLength(content));
    files.push({ name: `${folder}/${batch.module.name}.mjs`, content });
  }
  return { folder, files, bytes };
}

async function statIfPresent(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

// Opening even a read-only service creates missing workshop directories and
// cleans up a marked legacy tree. Only open an existing, canonical project.
async function checkRoot(root, id) {
  const workshop = path.join(root, "JuggleGame"), games = path.join(workshop, "games");
  const dir = path.join(games, id);
  for (const folder of [root, workshop, games, dir]) {
    if (!(await statIfPresent(folder))?.isDirectory() || await realpath(folder) !== folder) {
      fail("GAME_WORKSPACE_UNAVAILABLE", "游戏工作区已移动或包含链接");
    }
  }
  if (await statIfPresent(path.join(root, LEGACY_ROOT_DIRECTORY))) fail("GAME_LEGACY_CONFLICT", "旧版游戏目录冲突");
  return dir;
}

function projectInfo(project, id) {
  if (project?.id !== id || typeof project.title !== "string" || typeof project.revision !== "string" ||
      !revisionPattern.test(project.revision)) fail("GAME_PROJECT_MISMATCH", "无法确认目标游戏工程");
  if (project.externalEdit) fail("GAME_EXTERNAL_EDIT", "工程在服务之外被修改过，请先在游戏工坊处理冲突");
  if (project.readOnly) fail("GAME_FORMAT_TOO_NEW", "游戏工程为只读");
  return { title: project.title, revision: project.revision };
}

// `files` only reports playable files. The service also hashes design files,
// Markdown and the card; check their sizes before a write can cross 64 MiB.
async function checkTree(dir, added) {
  let total = added;
  async function walk(folder) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      if (item.name.startsWith(".")) continue;
      const file = path.join(folder, item.name);
      if (item.isDirectory()) await walk(file);
      else if (item.isFile()) {
        total += (await lstat(file)).size;
        if (total > 64 * MiB) fail("GAME_PROJECT_TOO_LARGE", "导入后工程超过 64 MiB");
      } else fail("GAME_PROJECT_UNREADABLE", "游戏工程包含链接或特殊文件");
    }
  }
  await walk(dir);
}

export function createGameAssetImport({ authorize, resolveGame, resolveInstalledService }) {
  const pending = new Map(), children = new Set();
  let generation = 0;

  async function target({ workspaceId, projectId }, event) {
    const game = await resolveGame(workspaceId, event);
    if (game?.id !== workspaceId || game.gameProjectId !== projectId || game.hidden ||
        (game.workspaceType && game.workspaceType !== "local") || (game.projectType && game.projectType !== "game") ||
        typeof game.path !== "string" || !path.isAbsolute(game.path)) {
      fail("GAME_PROJECT_MISMATCH", "本地工作区与游戏工程不匹配");
    }
    return path.resolve(game.path);
  }

  async function request(context, input) {
    const startedIn = generation;
    const { id: workshopId, version } = context ?? {};
    inputOk(isWorkshopId(workshopId) && isWorkshopVersion(version));
    const event = Object.freeze({ event: context.event, id: workshopId, version });
    const data = snapshot(input);
    const id = data.projectId;
    const checkAccess = async () => {
      if (await authorize(event) !== true) fail("GAME_UNAUTHORIZED", "没有游戏导入权限");
    };
    const previous = pending.get(id);
    // Reserve the queue position synchronously, even if authorization or the
    // registry lookup for a later request completes first.
    const job = checkAccess().then(() => target(data, event)).then(async root => {
      await previous;
      if (startedIn !== generation) fail("GAME_PLUGIN_CHANGED", "游戏工坊已变更，请重试");
      const dir = await checkRoot(root, id);
      const batch = data.kind === "import" ? materialize(workshopId, data) : null;
      let service;
      async function call(operation) {
        const installed = await requireInstalledJuggleGameService(resolveInstalledService);
        if (operation.kind === "write") await checkRoot(root, id);
        await checkAccess();
        if (await target(data, event) !== root) fail("GAME_PROJECT_MISMATCH", "游戏工作区绑定已变更");
        if (startedIn !== generation || (service && service !== installed)) {
          fail("GAME_PLUGIN_CHANGED", "游戏工坊已变更，请重试");
        }
        service = installed;
        // No await between the generation fence and spawning the child.
        const child = requestJuggleGameService(service, root, operation);
        children.add(child);
        try { return await child; }
        finally { children.delete(child); }
      }

      const { project, listing } = await call({ kind: "files", id });
      const info = projectInfo(project, id);
      if (batch && info.revision !== data.revision) fail("GAME_REVISION_CONFLICT", "工程已被修改，请重新确认后导入");
      if (!Array.isArray(listing)) fail("GAME_PROJECT_UNREADABLE", "无法读取游戏文件清单");
      let bytes = batch?.bytes ?? 0;
      for (const file of listing) {
        if (!Number.isSafeInteger(file?.bytes) || file.bytes < 0 || typeof file.name !== "string") {
          fail("GAME_PROJECT_UNREADABLE", "游戏文件清单无效");
        }
        if (file.bytes > 16 * MiB || (bytes += file.bytes) > 32 * MiB) {
          fail("GAME_PROJECT_TOO_LARGE", "预览资源不得超过 32 MiB，单个文件不得超过 16 MiB");
        }
      }
      if (!batch) return { ...info, bytes };
      await checkTree(dir, batch.bytes);
      if (await statIfPresent(path.join(dir, batch.folder))) fail("GAME_FILE_REJECTED", "导入目录已存在");
      // The service compares this exact revision again inside writeFiles.
      const result = await call({ kind: "write", id, revision: data.revision, files: batch.files });
      return { ...projectInfo(result.project, id), bytes, folder: batch.folder, files: batch.files.map(file => file.name) };
    });
    // An early authorization failure must not let the next job skip its predecessor.
    const settled = Promise.allSettled([previous, job]).then(() => {});
    pending.set(id, settled);
    settled.then(() => { if (pending.get(id) === settled) pending.delete(id); });
    return job;
  }

  async function drain() {
    generation++;
    await Promise.allSettled(children);
  }

  return { request, drain };
}
