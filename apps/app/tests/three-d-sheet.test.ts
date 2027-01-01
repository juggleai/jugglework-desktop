import { expect, test } from "bun:test";
import {
  BoxGeometry, Group, Mesh, OrthographicCamera, Scene, Vector2, Vector3, type WebGLRenderer,
} from "three";
import { renderSheet } from "../src/react-app/domains/three-d/sheet";

function fixture(fail?: "render" | "copy" | "encode") {
  const scene = new Scene();
  const parent = new Group();
  const subject = new Mesh(new BoxGeometry(2, 4, 3));
  scene.add(parent);
  parent.add(subject);
  parent.position.set(10, -5, 7);
  subject.position.set(-2, 3, 1);
  subject.rotation.set(0.7, 0.2, -0.4);
  subject.scale.set(1, 2, 0.5);
  const center = new Vector3(8, -2, 8);
  const current = new Vector2(930, 610);
  let alpha = 0.75;
  const cameras: OrthographicCamera[] = [];
  const tiles: number[][] = [];
  const sheet = {
    width: 0, height: 0,
    getContext(type: string) {
      expect(type).toBe("2d");
      return {
        drawImage(source: unknown, ...rect: number[]) {
          expect(source).toBe(renderer.domElement);
          expect(current.toArray()).toEqual(rect.slice(2));
          expect(cameras.length).toBe(tiles.length + 1);
          if (fail === "copy" && tiles.length === 1) throw new Error("copy");
          tiles.push(rect);
        },
      };
    },
    toBlob(done: BlobCallback, type: string) {
      checkRestored();
      expect(type).toBe("image/png");
      queueMicrotask(() => done(fail === "encode" ? null : new Blob([], { type })));
    },
  };
  function checkRestored() {
    expect(current.toArray()).toEqual([930, 610]);
    expect(alpha).toBe(0.75);
  }
  const renderer = {
    domElement: { ownerDocument: { createElement: (tag: string) => tag === "canvas" ? sheet : null } },
    getSize: (out: Vector2) => out.copy(current),
    setSize(w: number, h: number, css: boolean) {
      expect(css).toBe(false);
      current.set(w, h);
    },
    getClearAlpha: () => alpha,
    setClearAlpha(value: number) { alpha = value; },
    render(input: Scene, camera: OrthographicCamera) {
      expect(input).toBe(scene);
      expect(alpha).toBe(0);
      expect(camera).toBeInstanceOf(OrthographicCamera);
      if (fail === "render" && cameras.length === 1) throw new Error("render");
      camera.updateMatrixWorld();
      cameras.push(camera.clone());
    },
  } as unknown as WebGLRenderer;

  function run(kind: "views" | "sprites", size: 128 | 256 | 512) {
    const result = renderSheet(renderer, scene, subject, kind, size);
    checkRestored();
    return result;
  }
  function checkFraming() {
    const positions = subject.geometry.attributes.position;
    for (const camera of cameras) {
      expect(camera.projectionMatrix.equals(cameras[0].projectionMatrix)).toBe(true);
      const projected = center.clone().project(camera);
      expect(projected.x).toBeCloseTo(0);
      expect(projected.y).toBeCloseTo(0);
      for (let i = 0; i < positions.count; i++) {
        const p = new Vector3().fromBufferAttribute(positions, i).applyMatrix4(subject.matrixWorld).project(camera);
        expect(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z))).toBeLessThan(0.99);
      }
    }
  }
  return { run, sheet, tiles, cameras, checkFraming };
}

test("views: front, side, back, top and iso share a centered orthographic frame", async () => {
  const { run, sheet, tiles, cameras, checkFraming } = fixture();
  const png = run("views", 256);
  expect([sheet.width, sheet.height]).toEqual([1280, 256]);
  expect(tiles).toEqual([0, 256, 512, 768, 1024].map(x => [x, 0, 256, 256]));
  const axes = [[0, 0, 1], [1, 0, 0], [0, 0, -1], [0, 1, 0], [1, 1, 1]];
  cameras.forEach((camera, i) => {
    const axis = camera.getWorldDirection(new Vector3()).negate();
    expect(axis.distanceTo(new Vector3().fromArray(axes[i]).normalize())).toBeLessThan(1e-6);
  });
  expect(cameras[3].up.toArray()).toEqual([0, 0, -1]);
  expect(cameras[4].up.toArray()).toEqual([0, 1, 0]);
  checkFraming();
  expect((await png).type).toBe("image/png");
});

for (const size of [128, 512] as const) {
  test(`sprites: ${size}px tiles orbit from +Z toward +X in row order`, async () => {
    const { run, sheet, tiles, cameras, checkFraming } = fixture();
    const png = run("sprites", size);
    expect([sheet.width, sheet.height]).toEqual([4 * size, 2 * size]);
    expect(tiles).toEqual([0, size].flatMap(y => [0, size, 2 * size, 3 * size].map(x => [x, y, size, size])));
    const angles = [0, 45, 90, 135, 180, -135, -90, -45];
    cameras.forEach((camera, i) => {
      const axis = camera.getWorldDirection(new Vector3()).negate();
      expect(Math.atan2(axis.x, axis.z) * 180 / Math.PI).toBeCloseTo(angles[i]);
      expect(axis.y).toBeGreaterThan(0);
      expect(axis.y).toBeLessThan(0.5);
      expect(axis.y).toBeCloseTo(-cameras[0].getWorldDirection(new Vector3()).y);
    });
    checkFraming();
    expect((await png).type).toBe("image/png");
  });
}

for (const stage of ["render", "copy", "encode"] as const) {
  test(`restores renderer synchronously on ${stage} failure`, async () => {
    const { run } = fixture(stage);
    await expect(run("views", 128)).rejects.toThrow(stage === "encode" ? "3d_export_failed" : stage);
  });
}
