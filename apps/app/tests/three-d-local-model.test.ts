import { expect, test } from "bun:test";
import { Group, LoadingManager, Mesh, MeshStandardMaterial, Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { checkGlb } from "../src/react-app/domains/three-d/glb-check";
import { exportEditedGlb } from "../src/react-app/domains/three-d/export-glb";
import { importLocalModel } from "../src/react-app/domains/three-d/local-model";
import { createSampleGlb } from "../src/react-app/domains/three-d/sample";

const xyz = new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0]);
const png64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const png = Uint8Array.from(atob(png64), c => c.charCodeAt(0));
const dataURI = (bytes: Uint8Array) => "data:application/octet-stream;base64," + btoa(String.fromCharCode(...bytes));
const triangle = "v 0 0 0\nv 2 0 0\nv 0 1 0\n";
const obj = (text: string, name = "test.obj") => new File([text], name);
const bin = () => new File([xyz], "mesh.bin");

function gltf(patch: object = {}) {
  return new File([JSON.stringify({
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    buffers: [{ uri: dataURI(new Uint8Array(xyz.buffer)), byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [2, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    ...patch,
  })], "本地 模型.GLTF");
}

async function reject(files: File[], message: string) {
  const error = await importLocalModel(files).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe(message);
}

function json(data: ArrayBuffer) {
  checkGlb(data);
  const size = new DataView(data).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, size)));
}

// Exercise the same loader and material bindings as the editor. Bun has no image
// decoder: inspect the actual embedded texture bytes instead of creating a URL.
async function load(data: ArrayBuffer) {
  checkGlb(data);
  const loader = new GLTFLoader(new LoadingManager().setURLModifier(() => { throw new Error("unexpected URL"); }));
  loader.register(parser => ({
    name: "offline-test",
    async loadTexture(index) {
      const image = parser.json.images[parser.json.textures[index].source];
      expect(new Uint8Array(await parser.getDependency("bufferView", image.bufferView))).toEqual(png);
      return new Texture();
    },
  }));
  const { scene } = await loader.parseAsync(data, "");
  const mesh = scene.children[0];
  if (!(mesh instanceof Mesh) || !(mesh.material instanceof MeshStandardMaterial)) throw new Error("expected standard mesh");
  const pivot = new Group().add(scene);
  checkGlb(exportEditedGlb(data, scene, pivot, [mesh.material]));
  return mesh;
}

test("GLB keeps the original checked bytes, with a safe leaf name", async () => {
  const bytes = createSampleGlb();
  const result = await importLocalModel([new File([bytes], "../../folder\\飞船.GLB")]);
  expect(result.name).toBe("飞船.glb");
  expect(result.format).toBe("GLB");
  expect(result.geometryOnly).toBe(false);
  expect(new Uint8Array(result.data)).toEqual(new Uint8Array(bytes));
  checkGlb(result.data);
  new Uint8Array(bytes)[0] = 0;
  await reject([new File([bytes], "bad.glb")], "invalid");
});

test("self-contained glTF embeds data URIs and keeps material and node properties", async () => {
  const result = await importLocalModel([gltf({
    nodes: [{ mesh: 0, translation: [1, 2, 3] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    images: [{ uri: `data:image/png;base64,${png64}` }], textures: [{ source: 0 }],
    materials: [{ name: "paint", pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.25 } }],
  })]);
  expect(result.name).toBe("本地 模型.glb");
  expect(result.format).toBe("GLTF");
  expect(result.geometryOnly).toBe(false);
  expect(JSON.stringify(json(result.data))).not.toContain('"uri"');
  const mesh = await load(result.data);
  expect(mesh.position.toArray()).toEqual([1, 2, 3]);
  expect(mesh.material.map).toBeInstanceOf(Texture);
  expect(mesh.material.metalness).toBe(0.25);
});

test("external glTF resolves selected files in any order, realigns buffers and preserves indices", async () => {
  const file = gltf({
    buffers: [{ uri: "idx.bin", byteLength: 3 }, { uri: "./mesh.bin", byteLength: 36 }],
    bufferViews: [{ buffer: 1, byteLength: 36 }, { buffer: 0, byteLength: 3 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [2, 1, 0] },
      { bufferView: 1, componentType: 5121, type: "SCALAR", count: 3 },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    images: [{ uri: "textures/sky%20blue.png" }], textures: [{ source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
  });
  const { data } = await importLocalModel([new File([png], "sky blue.PNG"), bin(), file, new File([Uint8Array.of(0, 2, 1)], "idx.bin")]);
  const doc = json(data);
  expect(doc.buffers).toHaveLength(1);
  expect(doc.images).toEqual([{ mimeType: "image/png", bufferView: 2 }]);
  const mesh = await load(data);
  expect(Array.from(mesh.geometry.index!.array)).toEqual([0, 2, 1]);
  expect(Array.from(mesh.geometry.attributes.position.array)).toEqual(Array.from(xyz));
});

test("glTF also accepts images in an existing bufferView", async () => {
  const file = gltf({
    buffers: [{ uri: "mesh.bin", byteLength: xyz.byteLength + png.length }],
    bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: png.length }],
    images: [{ bufferView: 1, mimeType: "image/png" }],
  });
  const { data } = await importLocalModel([file, new File([xyz, png], "mesh.bin")]);
  expect(json(data).images[0].bufferView).toBe(1);
});

test("glTF never follows URL schemes, absolute or traversal paths, even with a matching selected leaf", async () => {
  for (const uri of ["https://example.invalid/mesh.bin", "file:///mesh.bin", "//host/mesh.bin", "/mesh.bin", "C:/mesh.bin",
    "blob:mesh.bin", "..\\mesh.bin", "../mesh.bin", "%2e%2e/mesh.bin", "a%2fmesh.bin", "a%5cmesh.bin", "%00mesh.bin",
    "mesh.bin?x", "mesh.bin#x", "%ZZ/mesh.bin", "data:text/html;base64,AA=="]) {
    await reject([gltf({ buffers: [{ uri, byteLength: 36 }] }), bin()], "resources");
  }
  await reject([gltf({ images: [{ uri: "../sky.png" }] }), new File([png], "sky.png")], "resources");
  await reject([gltf({ images: [{ uri: "sky.png" }] })], "resources");
  const file = gltf({ buffers: [{ uri: "mesh.bin", byteLength: 36 }] });
  await reject([file], "resources");
  await reject([file, bin(), new File([xyz], "MESH.BIN")], "resources");
  await reject([gltf({ images: [{ uri: "a/sky.png" }, { uri: "b/sky.png" }] }), new File([png], "sky.png")], "resources");
});

test("merging cannot legitimize out-of-buffer ranges or dangling references to new image views", async () => {
  await reject([gltf({ buffers: [{ uri: "mesh.bin", byteLength: 35 }] }), bin()], "invalid");
  await reject([gltf({ buffers: [{ uri: "short.bin", byteLength: 35 }, { uri: "mesh.bin", byteLength: 36 }] }),
    new File([new Uint8Array(35)], "short.bin"), bin()], "invalid");
  await reject([gltf({ bufferViews: [{ buffer: 0, byteOffset: -4, byteLength: 36 }] })], "invalid");
  await reject([gltf({ images: [{ uri: "sky.png" }, { bufferView: 1, mimeType: "image/png" }] }), new File([png], "sky.png")], "invalid");
  await reject([gltf({ images: [{ uri: "sky.png", bufferView: 0 }] }), new File([png], "sky.png")], "invalid");
});

test("invalid glTF, unsupported features, bad UTF-8 and fake textures fail closed", async () => {
  for (const patch of [{ asset: { version: "1.0" } }, { animations: [{}] }, { extras: { uri: "x" } },
    { nodes: [{ mesh: 0, children: [0] }] }, { extensionsRequired: ["KHR_draco_mesh_compression"] },
    { buffers: [{ uri: "data:application/octet-stream;base64,???=", byteLength: 2 }] },
    { images: [{ uri: "data:image/png;base64,AAAA" }] }, { images: [{ uri: `data:image/jpeg;base64,${png64}` }] },
    { images: [{ mimeType: "image/webp", uri: `data:image/png;base64,${png64}` }] }]) {
    await reject([gltf(patch)], "invalid");
  }
  await reject([new File(["{"], "bad.gltf")], "invalid");
  await reject([new File([Uint8Array.of(255)], "bad.obj")], "invalid");
});

test("OBJ handles negative indices and authored normals, never reading material files", async () => {
  let reads = 0;
  const mtl = new File(["ignored"], "paint.mtl");
  mtl.arrayBuffer = async () => { reads++; throw new Error("ignored"); };
  const file = obj("mtllib paint.mtl\r\nusemtl red\r\n" + triangle + "vt .5 0\nvn 0 2 0\nf -3/1/-1 -2//1 -1/1/1 # face", "CON.OBJ");
  const result = await importLocalModel([mtl, file]);
  expect(reads).toBe(0);
  expect(result.name).toBe("model.glb");
  expect(result.format).toBe("OBJ");
  expect(result.geometryOnly).toBe(true);
  const mesh = await load(result.data);
  expect(Array.from(mesh.geometry.attributes.position.array)).toEqual(Array.from(xyz));
  expect(Array.from(mesh.geometry.attributes.normal.array)).toEqual([0, 1, 0, 0, 1, 0, 0, 1, 0]);
});

test("OBJ triangulates a concave vertical face in either winding and generates unit normals", async () => {
  const points = "v 0 0 0\nv 0 3 0\nv 0 3 3\nv 0 2 1\nv 0 0 3\n";
  for (const sign of [1, -1]) {
    const f = sign === 1 ? "f 1 2 3 4 5" : "f 5 4 3 2 1";
    const mesh = await load((await importLocalModel([obj(points + f)])).data);
    const { position, normal } = mesh.geometry.attributes;
    expect(position.count).toBe(9);
    for (let i = 0; i < normal.count; i++) expect(normal.getX(i)).toBe(sign);
    let area = 0;
    for (let i = 0; i < 9; i += 3) {
      const y = position.getY(i), z = position.getZ(i);
      area += Math.abs((position.getY(i + 1) - y) * (position.getZ(i + 2) - z)
        - (position.getZ(i + 1) - z) * (position.getY(i + 2) - y)) / 2;
    }
    expect(area).toBe(6);
  }
});

test("OBJ rejects malformed, nonfinite, degenerate and out-of-range geometry", async () => {
  for (const line of ["", "f 1 2", "f 0 2 3", "f -4 2 3", "f 1 2 4", "f 1 2 2", "f 1 2 3.0", "f 1/1 2 3",
    "f 1//1 2 3", "f 1/ 2 3", "f 1///2 2 3", "vn 0 0 0\nf 1 2 3", "v 1e40 0 1\nf 1 2 4", "v NaN 0 1\nf 1 2 4",
    "call other.obj\nf 1 2 3", "l 1 2\nf 1 2 3"]) await reject([obj(triangle + line)], "invalid");
});

test("bounds selection and complexity, and exposes only fixed errors", async () => {
  await reject([], "format");
  await reject([bin()], "format");
  await reject([gltf(), obj(triangle)], "format");
  await reject(Array(65).fill(bin()), "size");
  const file = gltf();
  let reads = 0;
  file.arrayBuffer = async () => { reads++; throw new Error("private detail"); };
  await reject([file, { name: "large.bin", size: 64 * 1024 * 1024 } as File], "size");
  expect(reads).toBe(0);
  await reject([file], "invalid");
  await reject([obj(triangle + "f" + " 1".repeat(129))], "size");
  await reject([obj("#".repeat(16385))], "size");
  await reject([new File(["[".repeat(5000) + "]".repeat(5000)], "deep.gltf")], "size");
  await reject([gltf({ nodes: Array(100_001).fill(0) })], "size");
});
