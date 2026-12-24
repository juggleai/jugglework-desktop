import { createHash, createPublicKey, KeyObject, randomUUID, verify } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";

const MiB = 1024 ** 2;
const MAX_PACK = 32 * MiB;
const MAX_COVER = 2 * MiB;
const MAX_CATALOG = 4 * MiB;
const MAX_CACHE = 512 * MiB;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const sha256 = data => createHash("sha256").update(data).digest("hex");
const text = value => typeof value === "string" && value.trim().length > 0;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function digest(value) {
  check(typeof value === "string" && /^[a-f0-9]{64}$/i.test(value), "Invalid SHA256");
  return value.toLowerCase();
}

function decode(value) {
  check(text(value), "Missing catalog payload or signature");
  const data = Buffer.from(value, "base64");
  check(data.toString("base64") === value, "Invalid catalog base64");
  return data;
}

function signedCatalog(raw, key) {
  const envelope = JSON.parse(utf8.decode(raw));
  const bytes = decode(envelope.payload);
  check(verify(null, bytes, key, decode(envelope.signature)), "Invalid catalog signature");
  const data = JSON.parse(utf8.decode(bytes));
  check(data?.schemaVersion === 1 && Number.isSafeInteger(data.revision) && data.revision > 0 &&
    Array.isArray(data.templates) && Array.isArray(data.revoked), "Invalid catalog schema");
  const revoked = new Set(data.revoked.map(digest));
  const entries = new Map();
  for (const item of data.templates) {
    const { id, title, description, genre, orientation, kind, license, logic, version, bytes } = item;
    check(text(id) && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id) && text(title) && typeof description === "string" &&
      text(genre) && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(genre) &&
      ["landscape", "portrait"].includes(orientation) && kind === "template" && text(license) &&
      typeof logic === "boolean" && text(version) && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_PACK,
    "Invalid template metadata or size");
    const entry = { id, title, description, genre, orientation, kind, license, logic, version, bytes, sha256: digest(item.sha256) };
    if (item.coverSha256 !== undefined) entry.coverSha256 = digest(item.coverSha256);
    const index = `${id}:${version}`;
    check(!entries.has(index), "Duplicate template version");
    entries.set(index, entry);
  }
  return { revision: data.revision, hash: sha256(bytes), revoked, entries };
}

export async function downloadTemplateData(url, limit) {
  const response = await fetch(url, { redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(15000) });
  try {
    if (response.status !== 200) {
      throw Object.assign(new Error(`Template HTTP ${response.status}`), { status: response.status });
    }
    check(Number(response.headers.get("content-length")) <= limit, "Response too large");
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      check(size <= limit, "Response too large");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

function registerPath(paths, name, directory) {
  const parts = name.split("/");
  check(name.length <= 240 && parts.length <= 32 && name === name.normalize("NFC"), "Unsafe ZIP path");
  let prefix = "";
  for (const [i, part] of parts.entries()) {
    check(part && !/^[. ]|[. ]$|[\\<>:"|?*%#\x00-\x1f\x7f]/.test(part) &&
      !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part), "Unsafe ZIP path");
    prefix += "/" + part;
    const key = prefix.toUpperCase().normalize();
    const prior = paths.get(key);
    const last = i === parts.length - 1;
    const dir = !last || directory;
    check(!prior || (prior.prefix === prefix && prior.dir && dir && !(last && prior.explicit)), "Conflicting ZIP paths");
    paths.set(key, { prefix, dir, explicit: last || prior?.explicit });
  }
}

// Accept only single-disk STORE. Central records may be reordered, but every
// byte before the directory must belong to exactly one registered local record.
function unpack(zip) {
  const u16 = offset => zip.readUInt16LE(offset);
  const u32 = offset => zip.readUInt32LE(offset);
  let end = zip.length - 22;
  while (end >= 0 && end >= zip.length - 65557 &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== zip.length)) end--;
  check(end >= 0 && end >= zip.length - 65557 && u32(end + 4) === 0, "Invalid ZIP footer");
  const count = u16(end + 10);
  const start = u32(end + 16);
  check(count > 0 && count <= 512 && count === u16(end + 8) && start + u32(end + 12) === end, "Invalid ZIP count or directory");
  const records = [];
  const paths = new Map();
  let pos = start;
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && u32(pos) === 0x02014b50 && !u16(pos + 34), "Invalid ZIP record");
    const flags = u16(pos + 8);
    const size = u32(pos + 24);
    const length = u16(pos + 28);
    const local = u32(pos + 42);
    const attrs = u32(pos + 38);
    const type = attrs >>> 28;
    const next = pos + 46 + length + u16(pos + 30) + u16(pos + 32);
    check(next <= end && length <= 960 && !(flags & ~0x800) && u16(pos + 10) === 0 &&
      size === u32(pos + 20) && size <= 16 * MiB, "Unsupported ZIP encoding or size");
    const rawName = zip.subarray(pos + 46, pos + 46 + length);
    const name = utf8.decode(rawName);
    const directory = name.endsWith("/");
    check(!(attrs & 0x408) && (!type || type === (directory ? 4 : 8)) &&
      (directory ? size === 0 : !(attrs & 16)), "ZIP link or invalid file type");
    registerPath(paths, directory ? name.slice(0, -1) : name, directory);
    check(local + 30 <= start && u32(local) === 0x04034b50 && u16(local + 26) === length &&
      zip.subarray(local + 6, local + 26).equals(zip.subarray(pos + 8, pos + 28)) &&
      zip.subarray(local + 30, local + 30 + length).equals(rawName), "Mismatched ZIP headers");
    const offset = local + 30 + length + u16(local + 28);
    records.push({ local, offset, size, name, directory, crc: u32(pos + 16) });
    pos = next;
  }
  check(pos === end, "Invalid ZIP directory length");
  const files = new Map();
  let cursor = 0;
  for (const record of records.sort((a, b) => a.local - b.local)) {
    const { local, offset, size, name, directory, crc } = record;
    check(local === cursor && offset + size <= start, "Invalid ZIP layout");
    cursor = offset + size;
    const content = zip.subarray(offset, cursor);
    check(crc32(content) === crc, "Invalid ZIP CRC");
    if (!directory) files.set(name, content);
  }
  check(cursor === start && files.has("game.json"), "Missing game.json or unregistered ZIP bytes");
  const game = JSON.parse(utf8.decode(files.get("game.json")));
  const entry = game?.entry ?? "index.html";
  check(game && typeof game === "object" && !Array.isArray(game) && text(entry) &&
    files.get(entry)?.length && /\.html$/i.test(entry), "Missing game HTML entry");
  return files;
}

async function statFile(file) {
  const stat = await lstat(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  check(!stat || (stat.isFile() && stat.nlink === 1), "Unsafe template cache file");
  return stat;
}

// The main process owns one instance per private cache directory. Serialize
// reservations and atomic replacements, not network transfers.
/** @param {{baseUrl: string, publicKey: import('node:crypto').KeyObject | string, cacheDir: string, maxCacheBytes?: number | (() => number), coverPins?: Record<string, string>, loadCatalog?: () => Promise<Buffer>, excludedTemplateId?: string}} options */
export function createGameTemplateCache({ baseUrl, publicKey, cacheDir, maxCacheBytes = MAX_CACHE, coverPins = {}, loadCatalog, excludedTemplateId }) {
  function readCatalog(raw) {
    const catalog = signedCatalog(raw, key);
    for (const entry of catalog.entries.values()) {
      if (!entry.coverSha256 && coverPins[entry.sha256] && !catalog.revoked.has(coverPins[entry.sha256])) {
        entry.coverSha256 = digest(coverPins[entry.sha256]);
      }
    }
    return catalog;
  }
  const budget = () => (typeof maxCacheBytes === "function" ? maxCacheBytes() : maxCacheBytes);
  check(typeof maxCacheBytes === "function" || (Number.isSafeInteger(maxCacheBytes) && maxCacheBytes > 0 && maxCacheBytes <= MAX_CACHE), 'Invalid cache budget');
  const base = new URL(baseUrl);
  const local = ["localhost", "[::1]"].includes(base.hostname) || /^127\.\d+\.\d+\.\d+$/.test(base.hostname);
  check(!base.username && !base.password && !base.search && !base.hash &&
    (base.protocol === "https:" || (local && base.protocol === "http:")), "Expected HTTPS or loopback URL");
  base.pathname = base.pathname.replace(/\/*$/, "/");
  const key = typeof publicKey === "string" ? createPublicKey(publicKey) : publicKey;
  check(key instanceof KeyObject && key.type === "public" && key.asymmetricKeyType === "ed25519", "Expected Ed25519 public key");
  const root = path.resolve(cacheDir);
  const catalogFile = path.join(root, "catalog.json");
  const pending = new Map();
  const queued = [];
  let active = 0;
  let current, refreshing, unsaved;
  let writes = Promise.resolve();

  async function reserve(bytes, pressure = false) {
    const limit = budget();
    check(Number.isSafeInteger(limit) && limit > 0 && limit <= MAX_CACHE, 'Invalid cache budget');
    const victims = [];
    let total = bytes;
    for (const name of await readdir(root)) {
      const file = path.join(root, name);
      if (/^template-[a-f0-9-]{36}\.tmp$/.test(name)) {
        await unlink(file);
        continue;
      }
      if (file !== catalogFile && !/^[a-f0-9]{64}\.(zip|webp)$/.test(name)) continue;
      const stat = await statFile(file);
      if (!stat) continue;
      total += stat.size;
      if (file !== catalogFile && !pending.has(name)) victims.push({ file, ...stat });
    }
    for (const victim of victims.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (!pressure && total <= limit) break;
      if (pending.has(path.basename(victim.file))) continue;
      await unlink(victim.file);
      total -= victim.size;
    }
    check(total <= limit, "Template cache full");
  }

  function store(file, data) {
    const job = writes.then(async () => {
      const temp = path.join(root, `template-${randomUUID()}.tmp`);
      for (const retry of [false, true]) {
        await reserve(data.length, retry);
        try {
          await writeFile(temp, data, { flag: "wx", mode: 0o600, flush: true });
          await rename(temp, file);
          return;
        } catch (error) {
          if (error.code !== "EEXIST") await unlink(temp).catch(() => {});
          if (retry || error.code !== "ENOSPC") throw error;
        }
      }
    });
    writes = job.catch(() => {});
    return job;
  }

  async function restore() {
    if (current) return;
    await mkdir(root, { recursive: true, mode: 0o700 });
    check((await lstat(root)).isDirectory(), "Unsafe cache directory");
    if (!current) {
      await reserve(0);
      const stat = await statFile(catalogFile);
      if (stat) {
        check(stat.size <= MAX_CATALOG, "Cached catalog too large");
        const saved = readCatalog(await readFile(catalogFile));
        current ??= saved;
      }
    }
  }

  async function refresh() {
    await restore();
    let raw;
    try {
      raw = loadCatalog ? await loadCatalog() : await downloadTemplateData(new URL("catalog", base), MAX_CATALOG);
      check(raw.length <= MAX_CATALOG, "Catalog too large");
    } catch (error) {
      if (current && (error instanceof TypeError || error.name === "TimeoutError" || error.status >= 500)) return current;
      throw error;
    }
    const next = readCatalog(raw);
    if (current) {
      if (current.hash === next.hash && !unsaved) return current;
      check(next.hash === current.hash || next.revision > current.revision, "Catalog rollback or revision conflict");
      for (const hash of current.revoked) check(next.revoked.has(hash), "Revocation rollback");
      for (const [index, entry] of next.entries) {
        const old = current.entries.get(index);
        check(!old || (old.sha256 === entry.sha256 && old.bytes === entry.bytes), "Template version changed digest or size");
      }
    }
    // A failed disk write must not re-enable a known revoked pack in memory.
    current = next;
    unsaved = true;
    await store(catalogFile, raw);
    unsaved = false;
    return next;
  }

  function update() {
    refreshing ??= refresh().finally(() => { refreshing = undefined; });
    return refreshing;
  }

  function lookup(id, version, cover) {
    const entry = current.entries.get(`${id}:${version}`);
    check(entry && entry.id === id && entry.version === version, "Unknown template version");
    check(!current.revoked.has(entry.sha256), "Template revoked");
    if (cover) check(entry.coverSha256 && !current.revoked.has(entry.coverSha256), "Missing or revoked cover");
    return entry;
  }

  async function load(name, hash, limit, cover) {
    const file = path.join(root, name);
    const stat = await statFile(file);
    if (stat && stat.size <= limit) {
      const data = await readFile(file);
      if (data.length && (cover || data.length === limit) && sha256(data) === hash) {
        const now = new Date();
        await utimes(file, now, now);
        return cover ? data : { files: unpack(data), size: data.length };
      }
    }
    if (stat) await unlink(file);
    const data = await downloadTemplateData(new URL(`${cover ? "covers" : "packs"}/${name}`, base), limit);
    check(data.length && (cover || data.length === limit) && sha256(data) === hash, "Template size or SHA256 mismatch");
    const result = cover ? data : { files: unpack(data), size: data.length };
    await store(file, data);
    return result;
  }

  async function schedule(name, hash, limit, cover) {
    if (active >= 4) await new Promise(resolve => queued.push(resolve));
    else active++;
    try {
      check(!current.revoked.has(hash), "Template revoked");
      return await load(name, hash, limit, cover);
    } finally {
      pending.delete(name);
      if (queued.length) queued.shift()();
      else active--;
    }
  }

  async function get(id, version, cover) {
    check(text(id) && text(version), "Expected template id and version");
    check(id !== excludedTemplateId, "Unknown template version");
    if (!current || (refreshing && !cover)) await update();
    const entry = lookup(id, version, cover);
    const hash = cover ? entry.coverSha256 : entry.sha256;
    const name = hash + (cover ? ".webp" : ".zip");
    if (!pending.has(name)) {
      pending.set(name, schedule(name, hash, cover ? MAX_COVER : entry.bytes, cover));
    }
    const result = await pending.get(name);
    if (refreshing && !cover) await refreshing;
    const latest = lookup(id, version, cover);
    check(entry.sha256 === latest.sha256 && (!cover || hash === latest.coverSha256), "Template changed during download");
    if (cover) return `data:image/webp;base64,${result.toString("base64")}`;
    check(result.size === latest.bytes, "Template size mismatch");
    const files = new Map();
    for (const [name, bytes] of result.files) files.set(name, Buffer.from(bytes));
    return { entry: { ...latest }, files };
  }

  return {
    async catalog(cacheOnly = false) {
      if (cacheOnly) await restore();
      else await update();
      if (!current) return [];
      const { entries, revoked } = current;
      const list = [...entries.values()].filter(entry => entry.id !== excludedTemplateId && !revoked.has(entry.sha256)).map(entry => ({ ...entry }));
      // Only inspect cached packs, without downloading or touching their LRU timestamps.
      const names = new Set(await readdir(root));
      for (const entry of list) {
        const name = entry.sha256 + '.zip';
        if (!names.has(name)) continue;
        const file = path.join(root, name);
        try {
          if ((await statFile(file))?.size === entry.bytes && (cacheOnly || sha256(await readFile(file)) === entry.sha256)) entry.cached = true;
        } catch { /* Eviction or an unreadable file is a cache miss. */ }
      }
      return list;
    },
    resolve: (id, version) => get(id, version, false),
    cover: (id, version) => get(id, version, true),
  };
}
