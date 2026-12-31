import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { crc32 } from "node:zlib";
import { createGameTemplateCache } from "./gameTemplateCache.mjs";
import { configuredTemplates, defaultLibraryUrl, defaultSources } from "./gameTemplateDefaults.mjs";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const hash = data => createHash("sha256").update(data).digest("hex");
/** @type {[string, string, number?][]} */
const baseFiles = [["game.json", '{"entry":"index.html"}'], ["index.html", "hello"]];

test("built-in library excludes one ID across signed aggregate, CDN fallback and offline restore", async t => {
  const s = await fixture(t);
  const der = publicKey.export({ type: "spki", format: "der" });
  const keys = defaultSources.map(source => source[1]);
  defaultSources.forEach(source => { source[1] = der.toString("base64"); });
  t.after(() => defaultSources.forEach((source, i) => { source[1] = keys[i]; }));
  const blocked = { ...s.entry, id: "arkanoid-blocks" };
  const retained = defaultSources.map((_, i) => ({ ...s.entry, id: `retained-${i + 1}` }));
  const catalogs = retained.map(entry => {
    const payload = Buffer.from(JSON.stringify({ ...s.catalog, templates: [entry, blocked] }));
    return { payload: payload.toString("base64"), signature: sign(null, payload, privateKey).toString("base64") };
  });
  const customLibrary = "https://custom.example/library";
  const customSource = "https://custom.example/source";
  const last = defaultSources.length - 1;
  const fallback = `${defaultSources[last][0]}/catalog`;
  const requests = [];
  let offline = false;
  t.mock.method(globalThis, "fetch", async url => {
    const address = String(url);
    requests.push(address);
    if (offline) throw new TypeError("offline");
    if (address === defaultLibraryUrl || address === customLibrary) {
      const batches = address === defaultLibraryUrl ? catalogs.slice(0, last) : catalogs;
      return Response.json({ schemaVersion: 1, sources: batches.map((catalog, i) => ({ id: `batch${i + 1}`, catalog })) });
    }
    if (address === fallback) return Response.json(catalogs[last]);
    if (address === `${customSource}/catalog`) return Response.json(catalogs[0]);
    if (address.endsWith(`/packs/${s.entry.sha256}.zip`)) return new Response(s.pack);
    if (address.endsWith(`/covers/${s.entry.coverSha256}.webp`)) return new Response(s.cover);
    throw new Error(`Unexpected request: ${address}`);
  });
  const cache = configuredTemplates(s.cacheDir, {});
  assert.throws(() => cache.resolve(blocked.id, "1"), /未找到/);
  assert.deepEqual(requests, []);
  assert.deepEqual(await cache.catalog(), retained);
  assert.deepEqual(requests, [defaultLibraryUrl, fallback]);
  assert.throws(() => cache.resolve(blocked.id, "1"), /未找到/);
  assert.throws(() => cache.cover(blocked.id, "1"), /未找到/);
  assert.deepEqual(requests, [defaultLibraryUrl, fallback]);
  assert.equal((await cache.resolve(retained[last].id, "1")).entry.id, retained[last].id);
  assert.match(await cache.cover(retained[0].id, "1"), /^data:image\/webp;base64,/);
  const scope = hash(Buffer.concat([Buffer.from(defaultSources[last][0]), der.subarray(-32)]));
  assert.deepEqual(JSON.parse(await readFile(path.join(s.cacheDir, "game-template-cache", scope, "catalog.json"), "utf8")), catalogs[last]);

  offline = true;
  const restored = configuredTemplates(s.cacheDir, {});
  const before = requests.length;
  assert.deepEqual((await restored.catalog(true)).map(entry => entry.id), retained.map(entry => entry.id));
  assert.throws(() => restored.resolve(blocked.id, "1"), /未找到/);
  assert.throws(() => restored.cover(blocked.id, "1"), /未找到/);
  assert.equal(requests.length, before);
  assert.deepEqual((await restored.catalog()).map(entry => entry.id), retained.map(entry => entry.id));

  offline = false;
  const customAggregate = configuredTemplates(s.cacheDir, { JUGGLEWORK_GAME_TEMPLATE_LIBRARY_URL: customLibrary });
  assert.ok((await customAggregate.catalog()).some(entry => entry.id === blocked.id));
  const customDirect = configuredTemplates(s.cacheDir, {
    JUGGLEWORK_GAME_TEMPLATE_URL: customSource, JUGGLEWORK_GAME_TEMPLATE_PUBLIC_KEY: der.subarray(-32).toString("base64"),
  });
  assert.equal((await customDirect.resolve(blocked.id, "1")).entry.id, blocked.id);
});

/** @param {[string, string, number?][]} [files] */
function zip(files = [...baseFiles, ["assets/", ""], ["assets/球.js", "ok"]]) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, value, mode = 0] of files) {
    const filename = Buffer.from(name), content = Buffer.from(value);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt32LE(crc32(content), 14);
    header.writeUInt32LE(content.length, 18);
    header.writeUInt32LE(content.length, 22);
    header.writeUInt16LE(filename.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x314, 4);
    header.copy(record, 6, 4);
    record.writeUInt16LE(mode, 40);
    record.writeUInt32LE(offset, 42);
    offset += header.length + filename.length + content.length;
    locals.push(header, filename, content);
    central.push(record, filename);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  const directory = Buffer.concat(central);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

async function fixture(t) {
  const cacheDir = await mkdtemp(path.join(tmpdir(), "game-cache-"));
  const state = { pack: zip(), cover: Buffer.from("RIFF0000WEBP"), requests: [], cacheDir };
  const entry = { id: "demo", version: "1", title: "示例", description: "", genre: "action-rpg", orientation: "portrait",
    license: "MIT", kind: "template", logic: false, sha256: hash(state.pack), bytes: state.pack.length, coverSha256: hash(state.cover) };
  state.entry = entry;
  state.catalog = { schemaVersion: 1, revision: 1, templates: [entry], revoked: [] };
  const server = createServer((req, res) => {
    state.requests.push(req.url);
    if (state.intercept?.(req, res)) return;
    if (req.url === "/games/catalog") {
      const payload = Buffer.from(JSON.stringify(state.catalog, null, 2));
      const signature = sign(null, payload, privateKey);
      if (state.broken) signature[0] ^= 1;
      res.end(JSON.stringify({ payload: payload.toString("base64"), signature: signature.toString("base64") }));
    } else if (req.url === `/games/packs/${entry.sha256}.zip`) res.end(state.pack);
    else if (req.url === `/games/covers/${entry.coverSha256}.webp`) res.end(state.cover);
    else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  state.stop = async () => {
    if (!server.listening) return;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  };
  t.after(async () => {
    await state.stop();
    await rm(cacheDir, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/games`;
  state.open = (/** @type {import('node:crypto').KeyObject | string} */ key = publicKey) => createGameTemplateCache({ baseUrl, publicKey: key, cacheDir });
  state.cache = state.open();
  return state;
}

test('restore signed catalog and cached cover without network on restart', async t => {
  const s = await fixture(t);
  assert.deepEqual(await s.cache.catalog(true), []);
  assert.deepEqual(s.requests, []);
  await s.cache.catalog();
  const cover = await s.cache.cover('demo', '1');
  const restarted = s.open();
  assert.deepEqual(await restarted.catalog(true), [s.entry]);
  assert.equal(await restarted.cover('demo', '1'), cover);
  assert.equal(s.requests.length, 2);
  await restarted.catalog();
  assert.equal(s.requests.length, 3);
});

test('a new pack revision needs a download even when the old version is cached', async t => {
  const s = await fixture(t);
  await s.cache.resolve('demo', '1');
  assert.equal((await s.cache.catalog())[0].cached, true);
  s.catalog.revision++;
  const next = { ...s.entry, version: '2', sha256: 'a'.repeat(64) };
  s.catalog.templates = [next];
  assert.deepEqual(await s.cache.catalog(), [next]);
  assert.equal(s.requests.filter(url => url.includes('/packs/')).length, 1);
});

test("lazy signed catalog, exact version, isolated results, coalescing and offline restart", async t => {
  const s = await fixture(t);
  const { cache, entry } = s;
  const [list] = await Promise.all([cache.catalog(), cache.catalog()]);
  assert.deepEqual(list, [entry]);
  list[0].sha256 = "invalid";
  await assert.rejects(cache.resolve("demo", "2"), /version/);
  assert.deepEqual(s.requests, ["/games/catalog"]);
  const url = `data:image/webp;base64,${s.cover.toString("base64")}`;
  assert.deepEqual(await Promise.all([cache.cover("demo", "1"), cache.cover("demo", "1")]), [url, url]);
  assert.equal(s.requests.length, 2);
  const [a, b] = await Promise.all([cache.resolve("demo", "1"), cache.resolve("demo", "1")]);
  assert.deepEqual(a.entry, entry);
  assert.deepEqual([...a.files.keys()], ["game.json", "index.html", "assets/球.js"]);
  a.files.get("index.html").fill(0);
  assert.deepEqual(b.files.get("index.html"), Buffer.from("hello"));
  await cache.resolve("demo", "1");
  assert.equal(s.requests.length, 3);
  await s.stop();
  const offline = s.open(publicKey.export({ type: "spki", format: "pem" }));
  assert.deepEqual(await offline.catalog(), [{ ...entry, cached: true }]);
  assert.deepEqual(await offline.resolve("demo", "1"), b);
  assert.equal(await offline.cover("demo", "1"), url);
  await writeFile(path.join(s.cacheDir, entry.sha256 + ".zip"), Buffer.alloc(entry.bytes));
  assert.deepEqual(await offline.catalog(), [entry]);
  await assert.rejects(offline.resolve("demo", "1"));
  await assert.rejects(s.open(generateKeyPairSync("ed25519").publicKey).catalog(), /signature/);
});

test("bad signatures, metadata and rollback cannot replace trusted state", async t => {
  const s = await fixture(t);
  s.broken = true;
  await assert.rejects(s.cache.catalog(), /signature/);
  assert.deepEqual(await readdir(s.cacheDir), []);
  s.broken = false;
  s.catalog.revision = 3;
  await s.cache.catalog();
  s.catalog.revision = 2;
  await assert.rejects(s.open().catalog(), /rollback/);
  s.catalog.revision = 3;
  s.entry.title = "change";
  await assert.rejects(s.cache.catalog(), /conflict/);
  s.catalog.revision++;
  for (const change of [{ genre: "动作" }, { bytes: 33554433 }, { sha256: "../oops" }, { logic: 1 }]) {
    s.catalog.templates = [{ ...s.entry, ...change }];
    await assert.rejects(s.cache.catalog(), /metadata|SHA256/);
  }
  s.broken = true;
  await assert.rejects(s.cache.catalog(), /signature/);
  await s.stop();
  assert.equal((await s.open().catalog())[0].title, "示例");
});

test("withdrawal blocks cached assets, in-flight responses and later offline reads", async t => {
  const s = await fixture(t);
  await s.cache.cover("demo", "1");
  /** @type {(response: import('node:http').ServerResponse) => void} */
  let signalStarted;
  /** @type {Promise<import('node:http').ServerResponse>} */
  const started = new Promise(resolve => { signalStarted = resolve; });
  s.intercept = (req, res) => {
    if (!req.url.endsWith(".zip")) return false;
    signalStarted(res);
    return true;
  };
  const result = s.cache.resolve("demo", "1");
  const response = await started;
  s.catalog.revision++;
  s.catalog.revoked.push(s.entry.sha256);
  assert.deepEqual(await s.cache.catalog(), []);
  response.end(s.pack);
  await assert.rejects(result, /revoked/);
  await assert.rejects(s.cache.cover("demo", "1"), /revoked/);
  s.catalog.revision++;
  s.catalog.revoked = [];
  await assert.rejects(s.cache.catalog(), /rollback/);
  await s.stop();
  await assert.rejects(s.open().resolve("demo", "1"), /revoked/);
});

test("cover-only revocation survives HTTP 503 without blocking a cached pack", async t => {
  const s = await fixture(t);
  await s.cache.cover("demo", "1");
  const first = await s.cache.resolve("demo", "1");
  s.catalog.revision++;
  s.catalog.revoked.push(s.entry.coverSha256);
  await s.cache.catalog();
  s.intercept = (_, res) => res.writeHead(503).end();
  const restarted = s.open();
  await assert.rejects(restarted.cover("demo", "1"), /revoked/);
  assert.deepEqual(await restarted.resolve("demo", "1"), first);
});

test("bad hashes, interrupted and oversized responses never enter cache; retry succeeds", async t => {
  const s = await fixture(t);
  s.pack[0] ^= 1;
  s.cover[0] ^= 1;
  await assert.rejects(s.cache.resolve("demo", "1"), /SHA256/);
  await assert.rejects(s.cache.cover("demo", "1"), /SHA256/);
  s.intercept = (_, res) => res.destroy();
  await assert.rejects(s.cache.resolve("demo", "1"));
  s.intercept = (_, res) => {
    res.write(s.pack);
    return res.end("extra");
  };
  await assert.rejects(s.cache.resolve("demo", "1"), /too large/);
  assert.deepEqual(await readdir(s.cacheDir), ["catalog.json"]);
  s.intercept = null;
  s.pack[0] ^= 1;
  await s.cache.resolve("demo", "1");
});

test("rejects unsafe and inconsistent STORE records even with valid signed digest", async t => {
  const s = await fixture(t);
  const invalid = ["../x", "/root", "C:/x", "a\\x", "a//b", "NUL.txt", "a:stream", "x.", "INDEX.html", "index.html/x"]
    .map(name => zip([...baseFiles, [name, "bad"]]));
  invalid.push(zip([...baseFiles, ["link", "index.html", 0o120777]]), zip(baseFiles.slice(1)), zip(baseFiles.slice(0, 1)),
    zip(Array.from({ length: 513 }, (_, i) => [String(i), ""])));
  for (const offset of [6, 8, 30, 40]) {
    const data = zip();
    data[offset] ^= 8;
    invalid.push(data);
  }
  for (const data of invalid) {
    s.pack = data;
    s.entry.version = String(++s.catalog.revision);
    s.entry.sha256 = hash(data);
    s.entry.bytes = data.length;
    await s.cache.catalog();
    await assert.rejects(s.cache.resolve("demo", s.entry.version), /ZIP|game/);
  }
  assert.deepEqual(await readdir(s.cacheDir), ["catalog.json"]);
});

test("HTTPS except for loopback, no credentials or redirects", async t => {
  const s = await fixture(t);
  for (const baseUrl of ["http://example.com", "file:///tmp", "https://user@host", "http://127.0.0.1.example.com"]) {
    assert.throws(() => createGameTemplateCache({ baseUrl, publicKey, cacheDir: s.cacheDir }), /HTTPS/);
  }
  s.intercept = (_, res) => res.writeHead(302, { location: "/other" }).end();
  await assert.rejects(s.cache.catalog(), /302/);
  assert.deepEqual(s.requests, ["/games/catalog"]);
});

test("512 MiB budget evicts old objects without touching unrelated files", async t => {
  const s = await fixture(t);
  await s.cache.catalog();
  const old = path.join(s.cacheDir, "a".repeat(64) + ".zip");
  await writeFile(old, "");
  await truncate(old, 512 * 1024 ** 2);
  await writeFile(path.join(s.cacheDir, "other"), "keep");
  await s.cache.cover("demo", "1");
  assert.deepEqual((await readdir(s.cacheDir)).sort(), [s.entry.coverSha256 + ".webp", "catalog.json", "other"].sort());
});
