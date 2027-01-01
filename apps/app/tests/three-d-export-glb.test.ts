import { expect, test } from "bun:test";
import {
  Box3, DirectionalLight, GridHelper, Group, LoadingManager, Matrix4, Mesh, MeshStandardMaterial,
  type Object3D, Scene, Texture, Vector3,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { exportEditedGlb } from "../src/react-app/domains/three-d/export-glb";
import { checkGlb } from "../src/react-app/domains/three-d/glb-check";
import { createSampleGlb } from "../src/react-app/domains/three-d/sample";

const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), c => c.charCodeAt(0));

async function load(data: ArrayBuffer) {
  checkGlb(data);
  const manager = new LoadingManager().setURLModifier(() => { throw new Error("Unexpected resource request"); });
  const loader = new GLTFLoader(manager);
  // Bun has no DOM image decoder. Read and verify the actual embedded bytes instead.
  loader.register(parser => ({
    name: "offline-texture",
    async loadTexture(index) {
      const image = parser.json.images[parser.json.textures[index].source];
      expect(new Uint8Array(await parser.getDependency("bufferView", image.bufferView))).toEqual(png);
      return new Texture();
    },
  }));
  const { scene } = await loader.parseAsync(data, "");
  const surfaces = new Set<MeshStandardMaterial>();
  scene.traverse(node => {
    if (node instanceof Mesh && node.material instanceof MeshStandardMaterial) surfaces.add(node.material);
  });
  return { model: scene, surfaces: [...surfaces] };
}

async function viewer(data: ArrayBuffer) {
  const { model, surfaces } = await load(data);
  const bounds = new Box3().setFromObject(model, true);
  const center = bounds.getCenter(new Vector3());
  const units = bounds.getSize(new Vector3()).length() / 2;
  model.position.sub(center).multiplyScalar(1 / units);
  model.scale.multiplyScalar(1 / units);
  const pivot = new Group().add(model);
  new Scene().add(pivot, new GridHelper(), new DirectionalLight(), new Mesh());
  return { model, surfaces, pivot, center, units, bounds };
}

function chunks(data: ArrayBuffer) {
  const length = new DataView(data).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length)));
  return { json, bin: new Uint8Array(data, 20 + length) };
}

const triangle = { attributes: { POSITION: 0 } };
function fixture(fields: object, image = false) {
  const length = 36 + (image ? png.length : 0);
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [triangle] }],
    buffers: [{ byteLength: length }],
    bufferViews: [{ buffer: 0, byteLength: 36 }, ...(image ? [{ buffer: 0, byteOffset: 36, byteLength: png.length }] : [])],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [2, 3, 1] }],
    ...fields,
  }));
  const size = (json.length + 3) & ~3;
  const data = new ArrayBuffer(28 + size + ((length + 3) & ~3));
  const view = new DataView(data);
  [0x46546c67, 2, data.byteLength, size, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
  new Uint8Array(data, 20, size).fill(32).set(json);
  view.setUint32(20 + size, data.byteLength - 28 - size, true);
  view.setUint32(24 + size, 0x004e4942, true);
  new Float32Array(data, 28 + size, 9).set([0, 0, 0, 2, 0, 0, 0, 3, 1]);
  if (image) new Uint8Array(data, 28 + size + 36).set(png);
  return data;
}

test("星舟: round-trip linear PBR without changing the input, other finishes, scene or BIN", async () => {
  const data = createSampleGlb(), original = data.slice(0);
  const { model, surfaces, pivot } = await viewer(data);
  const [hull, ...trim] = surfaces;
  expect(hull.name).toBe("船体");
  hull.color.set("#2277ab");
  hull.metalness = 0.72;
  hull.roughness = 0.15;
  const output = exportEditedGlb(data, model, pivot, Object.freeze(surfaces));
  const loaded = await load(output);
  expect(loaded.surfaces[0].color.getHex()).toBe(0x2277ab);
  expect(loaded.surfaces[0].metalness).toBe(0.72);
  expect(loaded.surfaces[0].roughness).toBe(0.15);
  expect(loaded.surfaces.slice(1).map(m => m.color.getHex())).toEqual(trim.map(m => m.color.getHex()));
  const { json, bin } = chunks(output);
  const expected = chunks(original);
  expected.json.materials[0].pbrMetallicRoughness = {
    baseColorFactor: [...hull.color.toArray(), 1], metallicFactor: 0.72, roughnessFactor: 0.15,
  };
  expect(json).toEqual(expected.json);
  expect(bin).toEqual(expected.bin);
  expect(new Uint8Array(data)).toEqual(new Uint8Array(original));
  expect(output).not.toBe(data);
});

function vertices(root: Object3D) {
  root.updateMatrixWorld(true);
  const points: Vector3[] = [];
  root.traverse(node => {
    if (!(node instanceof Mesh)) return;
    const position = node.geometry.attributes.position;
    for (let i = 0; i < position.count; i++) points.push(new Vector3().fromBufferAttribute(position, i).applyMatrix4(node.matrixWorld));
  });
  return points;
}

test("multiple roots, nested instances, authored matrix, XYZ rotation and actual grounding in source units", async () => {
  const data = fixture({
    scenes: [{ name: "原场景", nodes: [2, 0] }],
    nodes: [
      { mesh: 0, matrix: new Matrix4().makeRotationY(0.4).setPosition(14, -5, 17).toArray() },
      { mesh: 0, translation: [3, 2, -1] },
      { mesh: 1, children: [1], translation: [10, 6, -8], scale: [2, 1, 3] },
    ],
    meshes: [{ primitives: [triangle] }, { primitives: [triangle, { ...triangle, material: 0 }] }],
    materials: [{ name: "饰件" }],
  });
  const originals = vertices((await load(data)).model);
  const { model, pivot, surfaces, bounds, center, units } = await viewer(data);
  const baseline = new Box3().setFromObject(pivot, true).min.y;
  pivot.rotation.set(0.64, -1.03, 0.25);
  pivot.scale.setScalar(1.8);
  pivot.position.set(1.25, 0.4, -0.375);
  pivot.position.y += baseline - new Box3().setFromObject(pivot, true).min.y;
  const state = () => [pivot, model].map(o => [o.position.toArray(), o.quaternion.toArray(), o.scale.toArray(), o.matrix.toArray(), o.matrixWorld.toArray()]);
  const before = state(); // cached matrices still predate the final Y correction
  const output = exportEditedGlb(data, model, pivot, surfaces);
  expect(state()).toEqual(before);
  expect(model.parent).toBe(pivot);
  const result = await load(output);
  const points = vertices(result.model);
  expect(points).toHaveLength(originals.length);
  originals.forEach((p, i) => {
    const expected = p.sub(center).multiplyScalar(1.8).applyEuler(pivot.rotation).add(center).addScaledVector(pivot.position, units);
    expect(points[i].distanceTo(expected)).toBeLessThan(1e-8);
  });
  expect(new Box3().setFromObject(result.model, true).min.y).toBeCloseTo(bounds.min.y, 8);
  const { json } = chunks(output);
  expect(json.nodes.slice(0, 3)).toEqual(chunks(data).json.nodes);
  expect(json.nodes).toHaveLength(4);
  expect(json.scenes[0].name).toBe("原场景");
  expect(json.nodes[3].children).toEqual([2, 0]);
});

test("bind by primitive, not material name or array order; split only independently edited loader clones", async () => {
  const shared = { ...triangle, material: 1 };
  const material = {
    name: "同名", alphaMode: "MASK", alphaCutoff: 0.2, doubleSided: true, emissiveFactor: [0.1, 0.2, 0.3],
    pbrMetallicRoughness: { baseColorFactor: [0.2, 0.5, 0.4, 0.35], baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 0 } },
  };
  const data = fixture({
    scenes: [{ nodes: [1, 0] }], nodes: [{ mesh: 0 }, { mesh: 1 }],
    meshes: [{ primitives: [{ ...triangle, material: 0 }, shared] },
      { primitives: [shared, { material: 1, attributes: { POSITION: 0, COLOR_0: 0 } }] }],
    materials: [{ name: "同名" }, material], images: [{ mimeType: "image/png", bufferView: 1 }], textures: [{ source: 0 }],
  }, true);
  const { model, pivot, surfaces } = await viewer(data);
  expect(surfaces).toHaveLength(3);
  surfaces[1].color.setRGB(0.125, 0.25, 0.75);
  surfaces[1].roughness = 0.6;
  surfaces[2].metalness = 0.45;
  const output = exportEditedGlb(data, model, pivot, surfaces);
  const { json, bin } = chunks(output);
  expect(bin).toEqual(chunks(data).bin);
  expect(json.materials[1]).toEqual(material);
  expect(json.materials[2]).toEqual({ ...material, pbrMetallicRoughness: {
    ...material.pbrMetallicRoughness, baseColorFactor: [0.125, 0.25, 0.75, 0.35], roughnessFactor: 0.6,
  } });
  const loaded = await load(output);
  expect(loaded.surfaces).toHaveLength(3);
  expect(loaded.surfaces[0].color.toArray()).toEqual([0.2, 0.5, 0.4]);
  expect(loaded.surfaces[1].color.toArray()).toEqual([0.125, 0.25, 0.75]);
  expect(loaded.surfaces[1].map).toBeInstanceOf(Texture);
  expect(loaded.surfaces[1].metalnessMap).toBeInstanceOf(Texture);
  expect(loaded.surfaces[1].opacity).toBe(0.35);
  expect(loaded.surfaces[2].metalness).toBe(0.45);
});

test("implicit material stays implicit until edited, then remains shared across primitives and instances", async () => {
  const data = fixture({ nodes: [{ mesh: 0, children: [1] }, { mesh: 1 }], meshes: [{ primitives: [triangle] }, { primitives: [triangle, triangle] }] });
  const { model, pivot, surfaces } = await viewer(data);
  expect(surfaces).toHaveLength(1);
  expect(chunks(exportEditedGlb(data, model, pivot, surfaces)).json).toEqual(chunks(data).json);
  surfaces[0].color.set("#ee3366");
  const output = exportEditedGlb(data, model, pivot, surfaces);
  expect(chunks(output).json.materials).toHaveLength(1);
  const loaded = await load(output);
  expect(loaded.surfaces).toHaveLength(1);
  expect(loaded.surfaces[0].color.getHex()).toBe(0xee3366);
});

test("a small rotation survives even when quaternion.w rounds to one", async () => {
  const data = fixture({});
  const { model, pivot, surfaces } = await viewer(data);
  pivot.rotation.x = 1e-9;
  const { model: result } = await load(exportEditedGlb(data, model, pivot, surfaces));
  expect(result.children[0].rotation.x).toBeCloseTo(1e-9, 14);
});

test("reject invalid input, stale surfaces, broken normalization and non-finite edits", async () => {
  const data = createSampleGlb();
  const { model, pivot, surfaces } = await viewer(data);
  const save = () => exportEditedGlb(data, model, pivot, surfaces);
  expect(() => exportEditedGlb(data.slice(0, -4), model, pivot, surfaces)).toThrow(/header/);
  expect(() => exportEditedGlb(data, model, pivot, [...surfaces].reverse())).toThrow(/surface/);
  surfaces[0].roughness = NaN;
  expect(save).toThrow(/PBR/);
  surfaces[0].roughness = 0.5;
  pivot.position.x = Infinity;
  expect(save).toThrow(/pivot/);
  pivot.position.x = 0;
  model.scale.x = 0;
  expect(save).toThrow(/normalization/);
});

test("output must pass checkGlb even when a valid input already uses the entire node depth budget", async () => {
  const data = fixture({ nodes: Array.from({ length: 64 }, (_, i) => i === 63 ? { mesh: 0 } : { children: [i + 1] }) });
  const { model, pivot, surfaces } = await viewer(data);
  pivot.rotation.z = 0.2;
  expect(() => exportEditedGlb(data, model, pivot, surfaces)).toThrow(/node depth/);
});
