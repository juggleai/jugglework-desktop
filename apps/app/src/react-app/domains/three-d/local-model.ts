import { checkGlb } from "./glb-check";
import { importLocalFbx } from "./local-fbx";

const MiB = 1024 * 1024;
const MAX_BYTES = 64 * MiB;
const MAX_FILES = 64;
const MAX_VERTICES = 2_000_000;
const MAX_CORNERS = 128;

type Failure = "format" | "size" | "resources" | "invalid";
type Format = "GLB" | "GLTF" | "OBJ" | "FBX";
type Fields = Record<string, unknown>;

class ImportFailure extends Error {
  constructor(reason: Failure) { super(reason); }
}

function check(ok: unknown, reason: Failure = "invalid"): asserts ok {
  if (!ok) throw new ImportFailure(reason);
}

function exportName(name: string) {
  const leaf = name.normalize("NFKC").split(/[\\/]/).pop()!;
  const stem = Array.from(leaf.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N} _.-]+/gu, "_").replace(/\.{2,}/g, "_"))
    .slice(0, 60).join("").replace(/^[ .-]+|[ .]+$/g, "");
  return (!stem || /^(con|prn|aux|nul|com\d|lpt\d) *(\.|$)/i.test(stem) ? "model" : stem) + ".glb";
}

async function read(file: File) {
  const data = await file.arrayBuffer();
  check(data instanceof ArrayBuffer && data.byteLength === file.size && data.byteLength > 0);
  return data;
}

const align = (size: number) => Math.ceil(size / 4) * 4;

// Keep offsets into the eventual BIN, without repeatedly concatenating large buffers.
class Binary {
  private length = 0;
  private parts: { offset: number; bytes: Uint8Array }[] = [];

  append(bytes: Uint8Array) {
    const offset = align(this.length);
    this.length = offset + bytes.length;
    check(this.length <= MAX_BYTES, "size");
    this.parts.push({ offset, bytes });
    return { buffer: 0, byteOffset: offset, byteLength: bytes.length };
  }

  pack(doc: Fields) {
    doc.buffers = [{ byteLength: this.length }];
    const json = new TextEncoder().encode(JSON.stringify(doc));
    const size = align(json.length), bin = align(this.length), total = 28 + size + bin;
    check(size <= 2 * MiB && total <= MAX_BYTES, "size");
    const data = new ArrayBuffer(total), header = new DataView(data);
    [0x46546c67, 2, total, size, 0x4e4f534a].forEach((n, i) => header.setUint32(i * 4, n, true));
    new Uint8Array(data, 20, size).fill(32).set(json);
    header.setUint32(20 + size, bin, true);
    header.setUint32(24 + size, 0x004e4942, true);
    const body = new Uint8Array(data, 28 + size);
    for (const { offset, bytes } of this.parts) body.set(bytes, offset);
    return data;
  }
}

function object(value: unknown): Fields {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}

function records(value: unknown, limit: number): Fields[] {
  check(Array.isArray(value));
  check(value.length <= limit, "size");
  return value.map(object);
}

function uint(value: unknown, max: number) {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max);
  return value;
}

function parseGltf(text: string) {
  // Same pre-parse limits as checkGlb. The source may also contain large base64 strings.
  let quoted = false, depth = 0, tokens = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted) {
      if (c === "[" || c === "{") check(++depth <= 32, "size");
      if (c === "]" || c === "}") check(--depth >= 0);
      if (c === "," || c === "[" || c === "{") check(++tokens <= 100_000, "size");
    }
  }
  const doc = object(JSON.parse(text));
  check(object(doc.asset).version === "2.0");
  return doc;
}

function base64(value: string) {
  check(value.length > 0 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value));
  const length = value.length / 4 * 3 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0);
  const bytes = new Uint8Array(length);
  // Avoid a second full-size binary string on top of the source, JSON and output.
  for (let i = 0, p = 0; i < value.length; i += 65536) {
    const chunk = atob(value.slice(i, i + 65536));
    for (let j = 0; j < chunk.length; j++) bytes[p++] = chunk.charCodeAt(j);
  }
  return bytes;
}

function imageMime(type: string) {
  return type === "image/jpg" ? "image/jpeg" : type;
}

// Resolve in the selection only. Relative folders are labels, never filesystem paths.
function resourcePath(uri: string) {
  check(uri.length <= 1024 && !/%(?:2f|5c)/i.test(uri), "resources");
  let path: string;
  try { path = decodeURIComponent(uri).normalize("NFC"); }
  catch { throw new ImportFailure("resources"); }
  if (path.startsWith("./")) path = path.slice(2);
  check(!/[\\:%?#\x00-\x1f\x7f]/.test(path) && path.split("/").every(part => part && part !== "." && part !== ".."), "resources");
  return path.toLowerCase();
}

async function gltf(text: string, files: readonly File[]) {
  const doc = parseGltf(text), bin = new Binary();
  const buffers = records(doc.buffers, 64), views = records(doc.bufferViews, 8192);
  const images = doc.images === undefined ? [] : records(doc.images, 64);
  const originalViews = views.length;
  check(buffers.length && originalViews);
  const selected = new Map<string, File>();
  for (const file of files) {
    const key = file.name.normalize("NFC").toLowerCase();
    check(!selected.has(key), "resources");
    selected.set(key, file);
  }
  const loaded = new Map<string, { path: string; view: ReturnType<Binary["append"]> }>();
  let metadata = text.length;

  async function resource(uri: unknown, image: boolean) {
    check(typeof uri === "string" && uri.length, "resources");
    if (/^data:/i.test(uri)) {
      const header = /^data:([^;,]{1,48});base64,/i.exec(uri);
      check(header, "resources");
      const mime = imageMime(header[1].toLowerCase());
      check(image ? ["image/png", "image/jpeg", "image/webp"].includes(mime)
        : ["application/octet-stream", "application/gltf-buffer"].includes(mime), "resources");
      metadata -= uri.length;
      return { view: bin.append(base64(uri.slice(header[0].length))), mime };
    }
    const path = resourcePath(uri), leaf = path.split("/").pop()!;
    const file = selected.get(leaf);
    check(file && (image ? /\.(png|jpe?g|webp)$/.test(leaf) : leaf.endsWith(".bin")), "resources");
    const mime = imageMime("image/" + leaf.split(".").pop());
    const cached = loaded.get(leaf);
    if (cached) {
      check(cached.path === path, "resources");
      return { view: cached.view, mime };
    }
    const view = bin.append(new Uint8Array(await read(file)));
    loaded.set(leaf, { path, view });
    return { view, mime };
  }

  const spans = [];
  for (const buffer of buffers) {
    // Buffers are replaced wholesale, so do not silently discard unknown fields/extensions.
    check(Object.keys(buffer).every(key => ["uri", "byteLength", "name", "extras"].includes(key)));
    if (buffer.name !== undefined) check(typeof buffer.name === "string" && buffer.name.length <= 512);
    if (buffer.extras !== undefined) check(!Object.keys(object(buffer.extras)).length);
    const { view } = await resource(buffer.uri, false);
    check(buffer.byteLength === view.byteLength);
    spans.push(view);
  }
  // A view must fit its *original* buffer, not padding or a neighbouring resource.
  for (const view of views) {
    const span = spans[uint(view.buffer, spans.length - 1)];
    const offset = view.byteOffset === undefined ? 0 : uint(view.byteOffset, span.byteLength);
    uint(view.byteLength, span.byteLength - offset);
    view.buffer = 0;
    view.byteOffset = span.byteOffset + offset;
  }
  for (const accessor of records(doc.accessors, 8192)) uint(accessor.bufferView, originalViews - 1);
  for (const image of images) {
    if (image.uri === undefined) {
      uint(image.bufferView, originalViews - 1);
      continue;
    }
    check(image.bufferView === undefined);
    const { view, mime } = await resource(image.uri, true);
    check(image.mimeType === undefined || (typeof image.mimeType === "string" && imageMime(image.mimeType) === mime));
    image.mimeType = mime;
    image.bufferView = views.push(view) - 1;
    delete image.uri;
  }
  check(metadata <= 4 * MiB && views.length <= 8192, "size");
  doc.bufferViews = views;
  return bin.pack(doc);
}

function* rows(text: string) {
  let lines = 0;
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    check(++lines <= 3_000_000 && match[0].length <= 16384, "size");
    const line = match[0].split("#", 1)[0].trim();
    if (!line || /^(?:o|g|s|mtllib|usemtl)(?:\s|$)/.test(line)) continue;
    const row = line.split(/\s+/, MAX_CORNERS + 2);
    check(row.length <= MAX_CORNERS + 1, "size");
    yield row;
  }
}

function scalar(token: string) {
  check(token.length <= 64 && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(token));
  const n = Math.fround(Number(token));
  check(Number.isFinite(n));
  return n;
}

function index(token: string, count: number) {
  check(/^[+-]?\d{1,10}$/.test(token));
  const n = Number(token), id = n < 0 ? count + n : n - 1;
  check(id >= 0 && id < count);
  return id;
}

type Corner = { position: number; normal: number };

function corner(token: string, v: number, vt: number, vn: number): Corner {
  const parts = token.split("/", 4);
  check(parts.length <= 3 && parts[parts.length - 1]);
  if (parts[1]) index(parts[1], vt);
  return { position: index(parts[0], v) * 3, normal: parts[2] ? index(parts[2], vn) * 3 : -1 };
}

function unit(x: number, y: number, z: number) {
  const length = Math.hypot(x, y, z);
  check(length > 0 && Number.isFinite(length));
  return [x / length, y / length, z / length];
}

// Project onto the plane with greatest signed area. Clip ears rather than using a
// triangle fan, which would fill in concave faces. Keep the authored winding.
function triangulate(face: Corner[], xyz: Float32Array, budget: { remaining: number }) {
  if (face.length === 3) return [0, 1, 2];
  const area = [0, 0, 0];
  const ring = face.map((_, i) => i);
  for (const i of ring) {
    const a = face[i].position, b = face[(i + 1) % face.length].position;
    for (let j = 0; j < 3; j++) {
      const k = (j + 1) % 3;
      area[j] += xyz[a + j] * xyz[b + k] - xyz[a + k] * xyz[b + j];
    }
  }
  const magnitudes = area.map(Math.abs);
  const axis = magnitudes.indexOf(Math.max(...magnitudes));
  const sign = Math.sign(area[axis]);
  check(sign);
  const x = face.map(p => xyz[p.position + axis]), y = face.map(p => xyz[p.position + (axis + 1) % 3]);
  function turn(a: number, b: number, c: number) {
    check(--budget.remaining >= 0, "size");
    return sign * ((x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]));
  }
  const result: number[] = [];
  while (ring.length > 3) {
    const ear = ring.findIndex((b, i) => {
      const a = ring[(i + ring.length - 1) % ring.length], c = ring[(i + 1) % ring.length];
      if (turn(a, b, c) <= 0) return false;
      if (ring.some(p => p !== a && p !== b && p !== c && turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0)) return false;
      result.push(a, b, c);
      return true;
    });
    check(ear >= 0);
    ring.splice(ear, 1);
  }
  check(turn(ring[0], ring[1], ring[2]) > 0);
  return result.concat(ring);
}

function obj(text: string) {
  // Count first: no unbounded arrays of lines, boxed coordinates or expanded faces.
  let positions = 0, normals = 0, uv = 0, count = 0;
  for (const row of rows(text)) {
    switch (row[0]) {
      case "v": check([4, 5, 7, 8].includes(row.length)); positions++; break;
      case "vn": check(row.length === 4); normals++; break;
      case "vt": check(row.length >= 2 && row.length <= 4); uv++; break;
      case "f": check(row.length >= 4); count += (row.length - 3) * 3; break;
      default: throw new ImportFailure("invalid");
    }
    check(positions + normals + uv <= MAX_VERTICES && count <= MAX_VERTICES, "size");
  }
  check(count && positions >= 3);
  const xyz = new Float32Array(positions * 3), directions = new Float32Array(normals * 3);
  const output = new Float32Array(count * 6), normalOffset = count * 3;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const budget = { remaining: 24_000_000 };
  let v = 0, vt = 0, vn = 0, cursor = 0;
  for (const row of rows(text)) {
    if (row[0] !== "f") {
      const [x, y, z] = row.slice(1).map(scalar);
      if (row[0] === "v") xyz.set([x, y, z], 3 * v++);
      else if (row[0] === "vn") directions.set(unit(x, y, z), 3 * vn++);
      else vt++;
      continue;
    }
    const face = row.slice(1).map(token => corner(token, v, vt, vn));
    const triangles = triangulate(face, xyz, budget);
    for (let i = 0; i < triangles.length; i += 3) {
      const a = face[triangles[i]].position, b = face[triangles[i + 1]].position, c = face[triangles[i + 2]].position;
      const ux = xyz[b] - xyz[a], uy = xyz[b + 1] - xyz[a + 1], uz = xyz[b + 2] - xyz[a + 2];
      const vx = xyz[c] - xyz[a], vy = xyz[c + 1] - xyz[a + 1], vz = xyz[c + 2] - xyz[a + 2];
      const flat = unit(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      for (let j = 0; j < 3; j++) {
        const { position, normal } = face[triangles[i + j]];
        for (let k = 0; k < 3; k++) {
          const value = xyz[position + k];
          min[k] = Math.min(min[k], value);
          max[k] = Math.max(max[k], value);
          output[cursor] = value;
          output[normalOffset + cursor++] = normal < 0 ? flat[k] : directions[normal + k];
        }
      }
    }
  }
  const bin = new Binary(), attribute = { componentType: 5126, count, type: "VEC3" };
  return bin.pack({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 } }] }],
    bufferViews: [0, normalOffset * 4].map(offset => bin.append(new Uint8Array(output.buffer, offset, normalOffset * 4))),
    accessors: [{ ...attribute, bufferView: 0, min, max }, { ...attribute, bufferView: 1 }],
  });
}

export type LocalModel = {
  data: ArrayBuffer; name: string; format: Format; geometryOnly: boolean;
};

/** Only explicitly supplied files are readable. */
export async function importLocalModel(files: readonly File[]): Promise<LocalModel> {
  try {
    check(files.length <= MAX_FILES, "size");
    const selection = files.slice();
    let total = 0;
    for (const file of selection) {
      check(Number.isSafeInteger(file.size) && file.size >= 0 && (total += file.size) <= MAX_BYTES, "size");
      check(file.name.length <= 1024, "size");
    }
    const models = selection.filter(file => /\.(?:glb|gltf|obj|fbx)$/i.test(file.name));
    check(models.length === 1, "format");
    const file = models[0], name = exportName(file.name);
    const format = file.name.split(".").pop()!.toUpperCase() as Format;
    if (format === "FBX") {
      try { return { data: await importLocalFbx(file), name, format, geometryOnly: true }; }
      catch (error) {
        if (error instanceof Error && (error.message === "size" || error.message === "resources" || error.message === "format")) {
          throw new ImportFailure(error.message);
        }
        throw error;
      }
    }
    let data = await read(file);
    if (format !== "GLB") {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
      data = format === "GLTF" ? await gltf(text, selection) : obj(text);
    }
    checkGlb(data);
    return { data, name, format, geometryOnly: format === "OBJ" };
  } catch (error) {
    if (error instanceof ImportFailure) throw error;
    throw new Error("invalid");
  }
}
