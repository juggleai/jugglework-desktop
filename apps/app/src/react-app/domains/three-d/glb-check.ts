const MiB = 1024 * 1024;
const MAX_BYTES = 64 * MiB;
const MAX_PIXELS = 48 * MiB;
const MAX_VERTICES = 2_000_000;
const MAX_TRIANGLES = 2_000_000;
const WEBP = "EXT_texture_webp";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(`Invalid or unsupported GLB: ${reason}`);
}

function uint(value: unknown, max = MAX_BYTES, min = 0): number {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max, "integer out of range");
  return value;
}

function list(value: unknown = [], max = 4096, min = 0): unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max, "array size");
  return value;
}

function ref<T>(items: T[], index: unknown): T {
  return items[uint(index, items.length - 1)];
}

function text(value: unknown) {
  check(typeof value === "string" && value.length <= 512 && !/[<>]|(?:javascript|vbscript|data)\s*:/i.test(value), "metadata");
}

// Closed schemas, including unused definitions. Never pass arbitrary extras through to userData.
function object(value: unknown, fields: string): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value), "object expected");
  const allowed = fields ? fields.split(" ") : [];
  for (const [key, item] of Object.entries(value)) {
    check(allowed.includes(key), "unexpected field");
    if (key === "name") text(item);
    if (key === "extras") object(item, "");
  }
  return value as Record<string, unknown>;
}

function finite(value: unknown) {
  check(typeof value === "number" && Number.isFinite(Math.fround(value)), "non-finite number");
}

function vector(value: unknown, size: number) {
  if (value !== undefined) list(value, size, size).forEach(finite);
}

function container(data: ArrayBuffer) {
  check(data instanceof ArrayBuffer && data.byteLength >= 32 && data.byteLength <= MAX_BYTES, "file size");
  const file = new DataView(data);
  const word = (offset: number) => file.getUint32(offset, true);
  check(word(0) === 0x46546c67 && word(4) === 2 && word(8) === data.byteLength, "header");
  const size = word(12);
  const bin = 20 + size;
  check(word(16) === 0x4e4f534a && size <= 2 * MiB && size % 4 === 0 && bin + 8 < data.byteLength, "JSON chunk");
  check(word(bin + 4) === 0x004e4942 && word(bin) % 4 === 0 && bin + 8 + word(bin) === data.byteLength, "BIN chunk");

  const json = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(data, 20, size));
  // Bound nesting and container/element count before JSON.parse allocates the object graph.
  let quoted = false, depth = 0, tokens = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted) {
      if (c === "[" || c === "{") check(++depth <= 32, "JSON depth");
      if (c === "]" || c === "}") depth--;
      if (c === "," || c === "[" || c === "{") check(++tokens <= 100_000, "JSON complexity");
    }
  }
  const root = object(JSON.parse(json), "asset scene scenes nodes meshes buffers bufferViews accessors materials textures images samplers extensionsUsed extensionsRequired extras");
  const asset = object(root.asset, "version minVersion generator copyright extras");
  check(asset.version === "2.0" && (asset.minVersion === undefined || asset.minVersion === "2.0"), "asset version");
  if (asset.generator !== undefined) text(asset.generator);
  if (asset.copyright !== undefined) text(asset.copyright);
  const buffer = object(list(root.buffers, 1, 1)[0], "byteLength name extras");
  const length = uint(buffer.byteLength, word(bin), 1);
  check(word(bin) - length <= 3, "BIN padding");
  return { root, bytes: new DataView(data, bin + 8, length) };
}

// Inspect the actual encoded dimensions, not the MIME label or just a WebP canvas.
function imageSize(d: DataView, mime: unknown): number[] {
  const u8 = (p: number) => d.getUint8(p);
  const tag = (p: number) => d.getUint32(p);
  const end = d.byteLength;
  if (mime === "image/png") {
    check(tag(0) === 0x89504e47 && tag(4) === 0x0d0a1a0a && tag(8) === 13 && tag(12) === 0x49484452, "PNG header");
    let pixels = false;
    for (let p = 33; p + 12 <= end; ) {
      const type = tag(p + 4);
      p += 12 + tag(p);
      check(p <= end && type !== 0x6163544c && type !== 0x49484452, "PNG chunk"); // no acTL or second IHDR
      if (type === 0x49444154) pixels = true;
      if (type === 0x49454e44 && pixels && p === end) return [tag(16), tag(20)];
    }
  } else if (mime === "image/jpeg" || mime === "image/jpg") {
    check(d.getUint16(0) === 0xffd8, "JPEG header");
    for (let p = 2; p < end; ) {
      check(u8(p++) === 0xff, "JPEG marker");
      while (u8(p) === 0xff) p++;
      const marker = u8(p++), length = d.getUint16(p);
      check(length >= 2 && p + length <= end, "JPEG segment");
      if (marker === 0xc0 || marker === 0xc2) {
        check(length >= 11 && u8(p + 2) === 8 && length === 8 + 3 * u8(p + 7), "JPEG frame");
        return [d.getUint16(p + 5), d.getUint16(p + 3)];
      }
      check(marker === 0xdb || marker === 0xc4 || marker === 0xdd || marker >= 0xe0, "JPEG format");
      p += length;
    }
  } else if (mime === "image/webp") {
    check(tag(0) === 0x52494646 && d.getUint32(4, true) + 8 === end && tag(8) === 0x57454250, "WebP header");
    let width = 0, height = 0;
    for (let p = 12; p + 8 <= end; ) {
      const kind = tag(p), length = d.getUint32(p + 4, true), start = p + 8;
      p = start + length + length % 2;
      check(p <= end, "WebP length");
      if (kind === 0x56503858) { // VP8X
        check(start === 20 && length === 10 && !(u8(start) & 2), "animated WebP");
        width = 1 + (d.getUint32(start + 4, true) & 0xffffff);
        height = 1 + (d.getUint32(start + 6, true) >>> 8);
      } else if (kind === 0x5650384c || kind === 0x56503820) {
        let w, h;
        if (kind === 0x5650384c) { // VP8L
          check(length >= 5 && u8(start) === 0x2f, "VP8L");
          const bits = d.getUint32(start + 1, true);
          w = 1 + (bits & 0x3fff);
          h = 1 + ((bits >>> 14) & 0x3fff);
        } else {
          check(length >= 10 && (tag(start + 2) & 0xffffff) === 0x9d012a, "VP8");
          w = d.getUint16(start + 6, true) & 0x3fff;
          h = d.getUint16(start + 8, true) & 0x3fff;
        }
        check(!width || (width === w && height === h), "WebP canvas");
        return [w, h];
      } else check(kind === 0x414c5048 || kind === 0x49434350, "WebP chunk"); // ALPH, ICCP
    }
  }
  throw new Error("Invalid or unsupported GLB image");
}

type View = { offset: number; length: number; stride: number };
type Root = Record<string, unknown>;

function checkMaterials(root: Root, bytes: DataView, views: View[]) {
  const used = list(root.extensionsUsed, 1), required = list(root.extensionsRequired, 1);
  check(used.every(x => x === WEBP) && required.every(x => x === WEBP && used.includes(WEBP)), "extension");
  let pixels = 0, encoded = 0;
  const images = list(root.images, 64).map(value => {
    const image = object(value, "mimeType bufferView name extras");
    const v = ref(views, image.bufferView);
    check(!v.stride && (encoded += v.length) <= MAX_BYTES, "image bytes");
    const [w, h] = imageSize(new DataView(bytes.buffer, bytes.byteOffset + v.offset, v.length), image.mimeType);
    check(w > 0 && h > 0 && w <= 4096 && h <= 4096 && (pixels += w * h) <= MAX_PIXELS, "image dimensions");
    return { webp: image.mimeType === "image/webp", pixels: w * h };
  });
  const samplers = list(root.samplers, 64);
  for (const value of samplers) {
    const s = object(value, "magFilter minFilter wrapS wrapT name extras");
    for (const key of ["magFilter", "minFilter", "wrapS", "wrapT"]) if (s[key] !== undefined) uint(s[key], 65535);
  }
  let texturePixels = 0;
  const textures = list(root.textures, 64).map(value => {
    const t = object(value, "source sampler extensions name extras");
    if (t.sampler !== undefined) ref(samplers, t.sampler);
    let size = t.source === undefined ? 0 : ref(images, t.source).pixels;
    if (t.extensions !== undefined) {
      const ext = object(object(t.extensions, WEBP)[WEBP], "source");
      const image = ref(images, ext.source);
      check(used.includes(WEBP) && image.webp && (size || required.includes(WEBP)), "WebP source");
      size = Math.max(size, image.pixels);
    }
    check(size && (texturePixels += size) <= MAX_PIXELS, "texture budget");
    return size;
  });
  function textureInfo(value: unknown) {
    if (value === undefined) return;
    const info = object(value, "index texCoord scale strength");
    const size = ref(textures, info.index);
    if (info.texCoord !== undefined && uint(info.texCoord, 1)) check((texturePixels += size) <= MAX_PIXELS, "texture clones");
    if (info.scale !== undefined) finite(info.scale);
    if (info.strength !== undefined) finite(info.strength);
  }
  const materials = list(root.materials, 512);
  for (const value of materials) {
    const m = object(value, "name extras pbrMetallicRoughness normalTexture occlusionTexture emissiveTexture emissiveFactor alphaMode alphaCutoff doubleSided");
    const p = object(m.pbrMetallicRoughness === undefined ? {} : m.pbrMetallicRoughness, "baseColorFactor baseColorTexture metallicFactor roughnessFactor metallicRoughnessTexture");
    [p.baseColorTexture, p.metallicRoughnessTexture, m.normalTexture, m.occlusionTexture, m.emissiveTexture].forEach(textureInfo);
    vector(p.baseColorFactor, 4);
    vector(m.emissiveFactor, 3);
    for (const n of [p.metallicFactor, p.roughnessFactor, m.alphaCutoff]) if (n !== undefined) finite(n);
    check(m.doubleSided === undefined || typeof m.doubleSided === "boolean", "doubleSided");
    check([undefined, "OPAQUE", "BLEND", "MASK"].includes(m.alphaMode as string), "alphaMode");
  }
  return materials;
}

function geometry(root: Root, bytes: DataView, views: View[], mats: unknown[]) {
  let total = 0;
  const accessors = list(root.accessors, 8192, 1).map(value => {
    const a = object(value, "bufferView byteOffset componentType count type normalized min max name extras");
    const v = ref(views, a.bufferView);
    const offset = a.byteOffset === undefined ? 0 : uint(a.byteOffset);
    const components = ["", "SCALAR", "VEC2", "VEC3", "VEC4"].indexOf(a.type as string);
    const type = a.componentType;
    const width = type === 5121 ? 1 : type === 5123 ? 2 : type === 5125 || type === 5126 ? 4 : 0;
    check(components > 0 && width && offset % width === 0 && (v.offset + offset) % width === 0, "accessor format");
    const index = components === 1, float = type === 5126;
    check(index ? !float && !v.stride : type !== 5125, "component type");
    const normalized = a.normalized === undefined ? false : a.normalized;
    check(normalized === (!index && !float), "normalized");
    const count = uint(a.count, index ? MAX_TRIANGLES * 3 : MAX_VERTICES, 1);
    const packed = components * width, stride = v.stride || packed;
    check(stride >= packed && offset + (count - 1) * stride + packed <= v.length, "accessor range");
    // Three constructs whole interleaved records, including the last record's padding.
    if (stride !== packed) {
      check(offset % stride + packed <= stride && (Math.floor(offset / stride) + count) * stride <= v.length, "interleaved range");
    }
    check((total += count * stride) <= 2 * MAX_BYTES, "accessor budget");
    vector(a.min, components);
    vector(a.max, components);
    let maxIndex = 0;
    for (let i = 0, p = offset + v.offset; i < count; i++, p += stride) {
      if (index) maxIndex = Math.max(maxIndex, width === 1 ? bytes.getUint8(p) : width === 2 ? bytes.getUint16(p, true) : bytes.getUint32(p, true));
      if (float) for (let c = 0; c < packed; c += 4) check(Number.isFinite(bytes.getFloat32(p + c, true)), "vertex value");
    }
    return { count, components, float, maxIndex };
  });
  let draws = 0, vertices = 0, triangles = 0;
  return list(root.meshes, 2048, 1).map(value => {
    const mesh = object(value, "primitives name extras");
    const primitives = list(mesh.primitives, 2048, 1);
    let points = 0, faces = 0;
    for (const item of primitives) {
      const p = object(item, "mode attributes indices material extras");
      check(p.mode === undefined || p.mode === 4, "triangles only");
      if (p.material !== undefined) ref(mats, p.material);
      const attrs = object(p.attributes, "POSITION NORMAL TANGENT TEXCOORD_0 TEXCOORD_1 COLOR_0");
      const { count } = ref(accessors, attrs.POSITION);
      for (const [key, id] of Object.entries(attrs)) {
        const a = ref(accessors, id);
        const valid = key.startsWith("TEXCOORD") ? a.components === 2 : key === "COLOR_0" ? a.components >= 3
          : a.float && a.components === (key === "TANGENT" ? 4 : 3);
        check(a.count === count && valid, "vertex attribute");
      }
      let elements = count;
      if (p.indices !== undefined) {
        const a = ref(accessors, p.indices);
        check(a.components === 1 && a.maxIndex < count, "index range");
        elements = a.count;
      }
      check(elements % 3 === 0, "triangle count");
      points += count;
      faces += elements / 3;
    }
    check((draws += primitives.length) <= 2048 && (vertices += points) <= MAX_VERTICES && (triangles += faces) <= MAX_TRIANGLES, "geometry budget");
    return { draws: primitives.length, points, faces };
  });
}

/** Check the same, unmodified ArrayBuffer immediately before GLTFLoader.parseAsync(data, ''). */
export function checkGlb(data: ArrayBuffer): void {
  const { root, bytes } = container(data);
  let copied = 0;
  const views = list(root.bufferViews, 8192, 1).map(value => {
    const v = object(value, "buffer byteOffset byteLength byteStride target name extras");
    const offset = v.byteOffset === undefined ? 0 : uint(v.byteOffset);
    const length = uint(v.byteLength, bytes.byteLength, 1);
    const stride = v.byteStride === undefined ? 0 : uint(v.byteStride, 252, 4);
    check(v.buffer === 0 && stride % 4 === 0 && offset + length <= bytes.byteLength, "bufferView range");
    check(v.target === undefined || v.target === 34962 || v.target === 34963, "bufferView target");
    check((copied += length) <= MAX_BYTES, "bufferView copy budget");
    return { offset, length, stride };
  });
  const materials = checkMaterials(root, bytes, views);
  const meshes = geometry(root, bytes, views, materials);
  check(root.scene === undefined || root.scene === 0, "default scene");
  const scene = object(list(root.scenes, 1, 1)[0], "nodes name extras");
  const nodes = list(root.nodes, 4096, 1);
  const seen = new Set<number>();
  let draws = 0, vertices = 0, triangles = 0;
  function visit(id: unknown, depth: number) {
    const index = uint(id, nodes.length - 1);
    check(depth <= 64 && !seen.has(index), "node depth, cycle or multiple parents");
    seen.add(index);
    const node = object(nodes[index], "children mesh matrix translation rotation scale name extras");
    check(node.matrix === undefined || (node.translation === undefined && node.rotation === undefined && node.scale === undefined), "transform");
    vector(node.matrix, 16);
    vector(node.translation, 3);
    vector(node.rotation, 4);
    vector(node.scale, 3);
    if (node.mesh !== undefined) {
      const mesh = ref(meshes, node.mesh);
      check((draws += mesh.draws) <= 2048 && (vertices += mesh.points) <= MAX_VERTICES && (triangles += mesh.faces) <= MAX_TRIANGLES, "instance budget");
    }
    for (const child of list(node.children)) visit(child, depth + 1);
  }
  for (const id of list(scene.nodes, 4096, 1)) visit(id, 1);
  check(draws > 0 && seen.size === nodes.length, "empty scene or unreachable nodes");
}
