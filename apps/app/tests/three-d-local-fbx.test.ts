import { expect, spyOn, test } from "bun:test";
import { Box3, LoadingManager, Mesh, MeshStandardMaterial, Vector3 } from "three";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { checkGlb } from "../src/react-app/domains/three-d/glb-check";
import { importLocalFbx } from "../src/react-app/domains/three-d/local-fbx";

// A closed, outward-wound square pyramid (one quad and four triangles).
const points = "-1,0,-1,1,0,-1,1,0,1,-1,0,1,0,2,0";
const faces = "0,1,2,-4,1,0,-5,2,1,-5,3,2,-5,0,3,-5";
const objects = `\tGeometry: 11, "Geometry::Pyramid", "Mesh" {
\t\tGeometryVersion: 124
\t\tVertices: *15 {
\t\t\ta: ${points}
\t\t}
\t\tPolygonVertexIndex: *16 {
\t\t\ta: ${faces}
\t\t}
\t}
\tModel: 22, "Model::Pyramid", "Mesh" {
\t\tVersion: 232
\t\tProperties70:  {
\t\t\tP: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1
\t\t}
\t\tShading: T
\t\tCulling: "CullingOff"
\t}`;
const links = `\tC: "OO",11,22
\tC: "OO",22,0`;
const pyramid = `; FBX 7.4.0 project file
; ----------------------------------------------------
FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
\tCreator: "Local mesh fixture"
}
Objects:  {
${objects}
}
Connections:  {
${links}
}
`;

function file(text: string, name = "mesh.fbx") {
  return new File([text], name);
}

const offline = new LoadingManager().setURLModifier(() => { throw new Error("Unexpected URL"); });

async function load(data: ArrayBuffer) {
  checkGlb(data);
  const { scene, animations } = await new GLTFLoader(offline).parseAsync(data, "");
  expect(animations).toHaveLength(0);
  expect(scene.children).toHaveLength(1);
  const mesh = scene.children[0];
  if (!(mesh instanceof Mesh)) throw new Error("Expected a mesh");
  expect(mesh.material).toBeInstanceOf(MeshStandardMaterial);
  return mesh;
}

async function rejects(input: File | string, reason: string) {
  await expect(importLocalFbx(typeof input === "string" ? file(input) : input)).rejects.toThrow(new Error(reason));
}

test("a real ASCII FBX pyramid becomes an embedded GLB with correct bounds, winding and unit normals", async () => {
  const input = file(pyramid, "Pyramid.FBX");
  // Independent reader only sees this trusted, constant fixture, never the adversarial inputs.
  const original = new FBXLoader(offline).parse(await input.arrayBuffer(), "");
  expect(original.children[0]).toBeInstanceOf(Mesh);
  const data = await importLocalFbx(input);
  expect(data).toBeInstanceOf(ArrayBuffer);
  const mesh = await load(data);
  const bounds = new Box3().setFromObject(mesh, true);
  expect(bounds.equals(new Box3().setFromObject(original, true))).toBe(true);
  expect(bounds.min.toArray()).toEqual([-1, 0, -1]);
  expect(bounds.max.toArray()).toEqual([1, 2, 1]);
  const { position, normal } = mesh.geometry.attributes;
  expect(position.count).toBe(18);
  expect(normal.count).toBe(position.count);
  const inside = new Vector3(0, 0.5, 0);
  let area = 0;
  for (let i = 0; i < position.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map(j => new Vector3().fromBufferAttribute(position, i + j));
    const cross = b.sub(a).cross(c.sub(a));
    area += cross.length() / 2;
    expect(cross.dot(a.sub(inside))).toBeGreaterThan(0);
    for (let j = 0; j < 3; j++) {
      const n = new Vector3().fromBufferAttribute(normal, i + j);
      expect(n.distanceTo(cross.normalize())).toBeLessThan(1e-6);
    }
  }
  expect(area).toBeCloseTo(4 + 4 * Math.sqrt(5), 5);
  const json = new TextDecoder().decode(new Uint8Array(data, 20, new DataView(data).getUint32(12, true)));
  expect(json).not.toMatch(/Pyramid|fixture|uri|images|textures|extras/i);
});

test("merges independent mesh pairs with local indices, wrapped arrays, exponents and final index zero", async () => {
  const pair = `Geometry: 33, "Geometry::Fin", "Mesh" {
    Vertices: *9 { a: 3e0,0,0, ; fourth point is not needed
      4,0,0, 3,.5,0 }
    PolygonVertexIndex: *3 { a: 1,2,-1 }
  }
  Model: 44, "Model::Fin", "Mesh" {}`;
  const text = pyramid.replace(objects, `${pair}\n${objects}`).replace(links, `${links}\n C: "OO",44,0\n C: "OO",33,44`);
  const mesh = await load(await importLocalFbx(file(text.replaceAll("\n", "\r\n"))));
  const { position } = mesh.geometry.attributes;
  expect(position.count).toBe(21);
  expect(new Vector3().fromBufferAttribute(position, 2).toArray()).toEqual([3, 0, 0]);
  expect(new Box3().setFromObject(mesh, true).max.toArray()).toEqual([4, 2, 1]);
});

test("no network or object URL on success or on rejection of embedded and external resources", async () => {
  const deny = (): never => { throw new Error("Unexpected resource access"); };
  const network = spyOn(globalThis, "fetch").mockImplementation(deny);
  const blob = spyOn(URL, "createObjectURL").mockImplementation(deny);
  try {
    checkGlb(await importLocalFbx(file(pyramid)));
    for (const item of [
      'Texture: 77, "Texture::t", "" { FileName: "https://example.invalid/a.png" }',
      'Video: 77, "Video::v", "Clip" { Content: "AAAA" }',
      'RelativeFilename: "../other.png"', 'Content: "data:image/png;base64,AAAA"',
      'LayeredTexture: 88, "t", "" {}', 'Reference: "file:///other.fbx"',
    ]) await rejects(pyramid.replace(objects, `${objects}\n${item}`), "resources");
    await rejects(pyramid.replace("GeometryVersion: 124", 'FileName: "blob:abc"'), "resources");
    await rejects(pyramid.replace("Model::Pyramid", "https://example.invalid/a"), "resources");
    expect(network).not.toHaveBeenCalled();
    expect(blob).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
    blob.mockRestore();
  }
});

test("unsupported containers, versions, transforms and extra scene objects fail closed", async () => {
  await rejects(file(pyramid, "fake.obj"), "format");
  for (const text of [
    "Kaydara FBX Binary  \0\x1a\0", "v 0 0 0", pyramid.replace("7400", "6100"),
    pyramid.replace('"A",1,1,1', '"A",1,2,1'), pyramid.replace('"Mesh"', '"Shape"'),
    pyramid.replace('"Model::Pyramid", "Mesh"', '"Model::Pyramid", "LimbNode"'),
    pyramid.replace(links, 'C: "OP",11,22,"Lcl Rotation"'), `${pyramid}Takes: {}`,
    ...["AnimationStack", "AnimationCurve", "Deformer", "Pose", "NodeAttribute", "Material", "__proto__"]
      .map(key => pyramid.replace(objects, `${objects}\n${key}: 33, "test", "Skin" {}`)),
  ]) await rejects(text, "format");
});

test("rejects orphaned, duplicate, cyclic and unresolved objects and truncated syntax", async () => {
  for (const text of [
    pyramid.replace(links, ""), pyramid.replace("22,0", "22,22"), pyramid.replace("11,22", "11,99"),
    pyramid.replace(links, `${links}\nC: "OO",22,0`), pyramid.replace("Model: 22", "Model: 11"),
    pyramid.replace("*15", "*12"), pyramid.replace("*16", "*17"), pyramid.trim().slice(0, -1),
    pyramid.replace("GeometryVersion: 124", "GeometryVersion: 124 GeometryVersion: 124"),
  ]) await rejects(text, "invalid");
  await rejects(new File([new Uint8Array([0xff, 0xfe])], "bad.fbx"), "invalid");
  const unreadable = file(pyramid);
  unreadable.arrayBuffer = async () => { throw new Error("private error"); };
  await rejects(unreadable, "invalid");
});

test("rejects non-finite or malformed numbers, invalid polygon boundaries and unsafe triangulation", async () => {
  for (const value of ["NaN", "Infinity", "1e309", "1.0.0", "0x10", "1e10"]) {
    await rejects(pyramid.replace(points, points.replace("-1", value)), "invalid");
  }
  for (const indices of ["0,1,-6", "0,1,2", "1,-1", "0,1,-2", "1,1.5,-3", "0,1,-4294967299"]) {
    await rejects(pyramid.replace("*16", "*3").replace(faces, indices), "invalid");
  }
  for (const indices of ["0,2,1,-4", "0,1,2,-5", "0,1,2,3,-5"]) {
    await rejects(pyramid.replace("*16", `*${indices.split(",").length}`).replace(faces, indices), "format");
  }
});

test("bounds the file before reading, declared arrays before allocating and triangles after quad expansion", async () => {
  await rejects("", "size");
  const large = file(pyramid);
  Object.defineProperty(large, "size", { value: 16 * 1024 * 1024 + 1 });
  large.arrayBuffer = async () => { throw new Error("must not read"); };
  await rejects(large, "size");
  await rejects(pyramid.replace("*15", "*3000000000"), "size");
  await rejects(pyramid.replace("*16", "*750001"), "size");
  const quads = "0,1,2,-4,".repeat(125_001).slice(0, -1);
  await rejects(pyramid.replace("*16", "*500004").replace(faces, quads), "size");
});
