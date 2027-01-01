import { expect, test } from "bun:test";
import { checkGlb } from "../src/react-app/domains/three-d/glb-check";

// Synthetic fixtures only. The BIN contains three positions, three uint16 indices and optional image bytes.
function triangle() {
  return {
    asset: { version: "2.0", generator: "离线测试" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: 42 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 6 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
  };
}

function bin(length = 42) {
  const bytes = new Uint8Array(length);
  new Float32Array(bytes.buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Uint16Array(bytes.buffer, 36, 3).set([0, 1, 2]);
  return bytes;
}

function glb(doc: unknown, bytes = bin()) {
  const json = new TextEncoder().encode(typeof doc === "string" ? doc : JSON.stringify(doc));
  const jsonSize = (json.length + 3) & ~3, binSize = (bytes.length + 3) & ~3;
  const data = new ArrayBuffer(28 + jsonSize + binSize);
  const view = new DataView(data);
  [0x46546c67, 2, data.byteLength, jsonSize, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  new Uint8Array(data, 20, jsonSize).fill(32).set(json);
  view.setUint32(20 + jsonSize, binSize, true);
  view.setUint32(24 + jsonSize, 0x004e4942, true);
  new Uint8Array(data, 28 + jsonSize).set(bytes);
  return data;
}

function reject(data: ArrayBuffer) {
  expect(() => checkGlb(data)).toThrow(Error);
}

test("accepts a padded, indexed triangle without modifying the input", () => {
  const data = glb(triangle()), copy = data.slice(0);
  expect(checkGlb(data)).toBeUndefined();
  expect(new Uint8Array(data)).toEqual(new Uint8Array(copy));
});

test("accepts non-indexed interleaved vertices, normalized colors and a transformed instance", () => {
  const bytes = new Uint8Array(48);
  for (let i = 0; i < 3; i++) {
    bytes.set(bin().subarray(12 * i, 12 * i + 12), 16 * i);
    bytes.fill(255, 16 * i + 12, 16 * i + 16);
  }
  const doc = {
    ...triangle(), scene: 0, nodes: [{ children: [1, 2] }, { mesh: 0 }, { mesh: 0, translation: [1, 0, 0] }],
    meshes: [{ primitives: [{ mode: 4, attributes: { POSITION: 0, COLOR_0: 1 } }] }],
    buffers: [{ byteLength: 48 }], bufferViews: [{ buffer: 0, byteLength: 48, byteStride: 16, target: 34962 }],
    accessors: [triangle().accessors[0], { bufferView: 0, byteOffset: 12, componentType: 5121, normalized: true, count: 3, type: "VEC4" }],
  };
  checkGlb(glb(doc, bytes));
  doc.bufferViews[0].byteLength = 47;
  reject(glb(doc, bytes));
  doc.bufferViews[0].byteLength = doc.buffers[0].byteLength = 52;
  Object.assign(doc.accessors[1], { byteOffset: 14 }); // 4 bytes cross the 16-byte record boundary
  const padded = new Uint8Array(52);
  padded.set(bytes);
  expect(() => checkGlb(glb(doc, padded))).toThrow(/interleaved range/);
});

test("rejects oversized files, invalid framing, bad UTF-8, deeply nested or oversized JSON", () => {
  reject(new ArrayBuffer(64 * 1024 * 1024 + 1));
  reject(new ArrayBuffer(8));
  const data = glb(triangle());
  const binHeader = 20 + new DataView(data).getUint32(12, true);
  for (const offset of [0, 4, 8, 12, 16, 20, binHeader, binHeader + 4]) {
    const bad = data.slice(0);
    new Uint8Array(bad)[offset] = 255;
    reject(bad);
  }
  reject(glb(JSON.stringify(triangle()) + " ".repeat(2 * 1024 * 1024)));
  reject(glb("[".repeat(5000) + "]".repeat(5000)));
  reject(glb({ ...triangle(), asset: { version: "1.0" } }));
  reject(glb({ ...triangle(), buffers: [{ byteLength: 40 }] }));
  reject(glb({ ...triangle(), buffers: [{ byteLength: 45 }] }));
});

test("rejects every URI slot, even on unused resources and with escaped key names", () => {
  for (const uri of ["https://example.invalid/a", "//host/a", "../a", "a.bin", "file:///a", "blob:x", "data:image/png;base64,AA==", "javascript:alert(1)", ""]) {
    reject(glb({ ...triangle(), buffers: [{ byteLength: 42, uri }] }));
    reject(glb({ ...triangle(), images: [{ uri }] }));
  }
  reject(glb(JSON.stringify(triangle()).replace('"byteLength":42', '"u\\u0072i":"a","byteLength":42')));
  reject(glb({ ...triangle(), buffers: [{ byteLength: 42 }, { byteLength: 1, uri: "b" }] }));
});

test("rejects script and unknown fields, plugins, compressed and dynamic features", () => {
  const doc = triangle();
  for (const patch of [
    { extensionsUsed: ["KHR_draco_mesh_compression"] }, { extensionsRequired: ["EXT_meshopt_compression"] },
    { extensions: { CUSTOM: {} } }, { extras: { script: "alert(1)" } }, { nodes: [{ mesh: 0, name: "<script>" }] },
    { animations: [{}] }, { skins: [{}] }, { nodes: [{ mesh: 0, skin: 0 }] },
    { bufferViews: [{ ...doc.bufferViews[0], extensions: { EXT_meshopt_compression: {} } }, doc.bufferViews[1]] },
    { materials: [{ normalTexture: { index: 0, extensions: { CUSTOM: {} } } }] },
    { textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }] },
  ]) reject(glb({ ...doc, ...patch }));
  for (const patch of [{ mode: 5 }, { targets: [{}] }, { extensions: { KHR_draco_mesh_compression: {} } }, { material: 1 }]) {
    reject(glb({ ...doc, meshes: [{ primitives: [{ ...doc.meshes[0].primitives[0], ...patch }] }] }));
  }
  reject(glb(JSON.stringify(doc).replace('"mesh":0', '"mesh":0,"__proto__":{"uri":"x"}')));
});

test("rejects invalid references, misalignment, out-of-view spans, sparse and placeholder accessors", () => {
  const doc = triangle();
  for (const patch of [{ buffer: 1 }, { byteOffset: -1 }, { byteOffset: 8 }, { byteStride: 8 }, { byteStride: 13 }, { byteStride: 16 }]) {
    reject(glb({ ...doc, bufferViews: [{ ...doc.bufferViews[0], ...patch }, doc.bufferViews[1]] }));
  }
  for (const patch of [
    { bufferView: undefined }, { bufferView: "0" }, { bufferView: 2 }, { byteOffset: 2 }, { byteOffset: 4 },
    { count: 0 }, { count: 2.5 }, { count: 2 ** 32 }, { sparse: {} }, { type: "VEC2" }, { componentType: 5125 },
  ]) reject(glb({ ...doc, accessors: [{ ...doc.accessors[0], ...patch }, doc.accessors[1]] }));
  const bad = bin();
  bad[40] = 3;
  reject(glb(doc, bad)); // index refers past the last vertex
  new DataView(bad.buffer).setFloat32(0, NaN, true);
  bad[40] = 2;
  reject(glb(doc, bad));
  doc.accessors[1].count = 2;
  reject(glb(doc));
});

test("rejects cycles, shared children, unreachable nodes and excessive depth", () => {
  for (const nodes of [
    [{ mesh: 0, children: [0] }], [{ children: [1] }, { mesh: 0, children: [0] }],
    [{ children: [1, 1] }, { mesh: 0 }], [{ mesh: 0 }, { children: [1] }], [{ mesh: 0, children: [1] }],
    Array.from({ length: 65 }, (_, i) => i === 64 ? { mesh: 0 } : { children: [i + 1] }),
  ]) reject(glb({ ...triangle(), nodes }));
});

test("counts geometry reused by primitives and instances, not just unique BIN bytes", () => {
  const doc = triangle();
  doc.meshes[0].primitives = Array(32).fill(doc.meshes[0].primitives[0]);
  doc.nodes = Array(65).fill({ mesh: 0 });
  doc.scenes[0].nodes = doc.nodes.map((_, i) => i);
  expect(() => checkGlb(glb(doc))).toThrow(/instance budget/);
  const large = triangle();
  large.buffers[0].byteLength = large.bufferViews[0].byteLength = 12000;
  large.accessors[0].count = 1000;
  large.meshes[0].primitives = Array(2001).fill(large.meshes[0].primitives[0]);
  expect(() => checkGlb(glb(large, bin(12000)))).toThrow(/geometry budget/);
});

// Tiny encoded PNG and WebP fixtures; the JPEG only needs marker segments for header inspection.
const decode = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const png = decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
const webp = decode("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==");
const jpeg = Uint8Array.of(255, 216, 255, 224, 0, 4, 0, 0, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 217);

function textured(image: Uint8Array, mimeType: string) {
  const bytes = bin(44 + image.length);
  bytes.set(image, 44);
  const doc = {
    ...triangle(), buffers: [{ byteLength: bytes.length }],
    bufferViews: [...triangle().bufferViews, { buffer: 0, byteOffset: 44, byteLength: image.length }],
    meshes: [{ primitives: [{ ...triangle().meshes[0].primitives[0], material: 0 }] }],
    images: [{ bufferView: 2, mimeType }], textures: [{ source: 0, sampler: 0 }], samplers: [{ wrapS: 10497 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.2 }, doubleSided: true }],
  };
  return { doc, bytes };
}

test("accepts embedded PNG, JPEG, WebP and the restricted WebP source extension", () => {
  for (const [image, mime] of [[png, "image/png"], [jpeg, "image/jpeg"], [webp, "image/webp"]] as const) {
    const { doc, bytes } = textured(image, mime);
    checkGlb(glb(doc, bytes));
  }
  const { doc, bytes } = textured(webp, "image/webp");
  const ext = { ...doc, extensionsUsed: ["EXT_texture_webp"], extensionsRequired: ["EXT_texture_webp"],
    textures: [{ extensions: { EXT_texture_webp: { source: 0 } } }] };
  checkGlb(glb(ext, bytes));
  reject(glb({ ...ext, textures: [{ extensions: { EXT_texture_webp: { source: 0, uri: "a" } } }] }, bytes));
  reject(glb({ ...ext, textures: [{ extensions: { EXT_texture_webp: { source: 1 } } }] }, bytes));
});

test("checks VP8 dimensions against VP8X and rejects animated WebP", () => {
  const frame = Uint8Array.of(
    82, 73, 70, 70, 40, 0, 0, 0, 87, 69, 66, 80, // RIFF ... WEBP
    86, 80, 56, 88, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // VP8X: 1x1
    86, 80, 56, 32, 10, 0, 0, 0, 0, 0, 0, 0x9d, 1, 0x2a, 1, 0, 1, 0,
  );
  const data = () => {
    const { doc, bytes } = textured(frame, "image/webp");
    return glb(doc, bytes);
  };
  checkGlb(data());
  frame[44] = 2;
  expect(() => checkGlb(data())).toThrow(/canvas/);
  frame[44] = 1;
  frame[20] = 2;
  expect(() => checkGlb(data())).toThrow(/animated WebP/);
});

test("checks image bytes, references, dimensions and cumulative pixels including texture aliases", () => {
  const hugePng = png.slice(), hugeJpeg = jpeg.slice(), hugeWebp = webp.slice();
  new DataView(hugePng.buffer).setUint32(16, 4097);
  hugeJpeg[13] = 32;
  new DataView(hugeWebp.buffer).setUint32(21, 8191, true);
  for (const [image, mime] of [[hugePng, "image/png"], [hugeJpeg, "image/jpeg"], [hugeWebp, "image/webp"],
    [png, "image/jpeg"], [png, "image/svg+xml"], [png.slice(0, 20), "image/png"], [jpeg.slice(0, 15), "image/jpeg"]] as const) {
    const { doc, bytes } = textured(image, mime);
    reject(glb(doc, bytes));
  }
  const square = png.slice();
  new DataView(square.buffer).setUint32(16, 4096);
  new DataView(square.buffer).setUint32(20, 4096);
  const { doc, bytes } = textured(square, "image/png");
  checkGlb(glb(doc, bytes));
  reject(glb({ ...doc, images: Array(4).fill(doc.images[0]) }, bytes));
  reject(glb({ ...doc, textures: Array(4).fill(doc.textures[0]) }, bytes));
  reject(glb({ ...doc, images: [{ ...doc.images[0], uri: "a.png" }] }, bytes));
  reject(glb({ ...doc, materials: [{ normalTexture: { index: 1 } }] }, bytes));
});
