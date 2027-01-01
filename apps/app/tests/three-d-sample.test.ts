import { expect, test } from "bun:test";
import { Box3, LoadingManager, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { checkGlb } from "../src/react-app/domains/three-d/glb-check";
import { createSampleGlb } from "../src/react-app/domains/three-d/sample";

async function loadSample() {
  const data = createSampleGlb();
  checkGlb(data);
  const manager = new LoadingManager().setURLModifier(() => { throw new Error("Unexpected resource request"); });
  const { scene } = await new GLTFLoader(manager).parseAsync(data, "");
  return scene;
}

test("星舟 is a compact, deterministic, self-contained GLB", () => {
  const data = createSampleGlb();
  expect(data).toBeInstanceOf(ArrayBuffer);
  expect(data.byteLength).toBeLessThan(128 * 1024);
  expect(checkGlb(data)).toBeUndefined();
  expect(new Uint8Array(createSampleGlb())).toEqual(new Uint8Array(data));
});

test("GLTFLoader exposes the hull first and editing it leaves the other finishes intact", async () => {
  const scene = await loadSample();
  const surfaces = new Set<MeshStandardMaterial>();
  scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    for (const material of [node.material].flat()) {
      expect(material).toBeInstanceOf(MeshStandardMaterial);
      surfaces.add(material);
    }
  });
  const [hull, ...trim] = surfaces;
  expect(hull.name).toBe("船体");
  expect(hull.color.getHex()).toBe(0xfff1d9);
  expect(trim.map(m => m.name)).toEqual(expect.arrayContaining(["鼻锥", "尾翼", "舷窗"]));
  expect(trim.some(m => m.metalness > 0.6)).toBe(true);
  const colors = trim.map(m => m.color.getHex());
  hull.color.set("#229966");
  expect(hull.color.getHex()).toBe(0x229966);
  expect(trim.map(m => m.color.getHex())).toEqual(colors);
});

test("indexed geometry has unit normals, nonzero faces and a centered +Y silhouette", async () => {
  const scene = await loadSample();
  const bounds = new Box3().setFromObject(scene, true);
  const size = bounds.getSize(new Vector3());
  expect(bounds.getCenter(new Vector3()).length()).toBeLessThan(1e-5);
  expect(size.y).toBeGreaterThan(Math.max(size.x, size.z));
  expect(Math.min(size.x, size.z)).toBeGreaterThan(size.y * 0.4);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    const { index, attributes: { position, normal } } = node.geometry;
    expect(index.count).toBeGreaterThan(0);
    expect(normal.count).toBe(position.count);
    for (let i = 0; i < normal.count; i++) {
      expect(a.fromBufferAttribute(normal, i).length()).toBeCloseTo(1, 5);
    }
    for (let i = 0; i < index.count; i += 3) {
      a.fromBufferAttribute(position, index.getX(i));
      b.fromBufferAttribute(position, index.getX(i + 1));
      c.fromBufferAttribute(position, index.getX(i + 2));
      expect(b.sub(a).cross(c.sub(a)).lengthSq()).toBeGreaterThan(0);
    }
  });
});

test("the +Z porthole and +Y nose are exposed, with a solid hull from all eight azimuths", async () => {
  const scene = await loadSample();
  scene.updateMatrixWorld();
  function visibleFrom(axis: Vector3, y = 0) {
    const origin = axis.clone().multiplyScalar(5);
    origin.y += y;
    const hit = new Raycaster(origin, axis.clone().negate()).intersectObject(scene)[0];
    if (hit?.object instanceof Mesh) return hit.object.material.name;
  }
  expect(visibleFrom(new Vector3(0, 0, 1), 0.22)).toBe("舷窗");
  expect(visibleFrom(new Vector3(0, 1, 0))).toBe("鼻锥");
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4;
    expect(visibleFrom(new Vector3(Math.sin(angle), 0, Math.cos(angle)), -0.43)).toBe("船体");
  }
});
