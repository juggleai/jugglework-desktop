import { expect, test } from "bun:test";
import { BoxGeometry, Mesh, OrthographicCamera, Scene, Vector2, Vector3, type WebGLRenderer } from "three";
import { gameAssetPlan, spriteMetadata, studioPresets } from "../src/react-app/domains/three-d/assets-config";
import { initialHistory, original, updateHistory } from "../src/react-app/domains/three-d/edits";
import { renderSheet } from "../src/react-app/domains/three-d/sheet";

test("四个布景预设只修改背景与灯光，整组可一步撤销和重做", () => {
  const keep = {
    rx: 18, ry: -30, rz: 42, x: 0.1, y: 0.2, z: -0.3, scale: 1.2, ground: true, grid: true,
    surfaces: { 0: { color: "#123456", metalness: 0.7, roughness: 0.3 } },
  };
  const before = updateHistory(initialHistory, { ...original, ...keep });
  expect(studioPresets.map(p => p.id)).toEqual(["product", "game", "cartoon", "metal"]);
  for (const { patch } of studioPresets) {
    expect(Object.keys(patch).sort()).toEqual(["ambient", "azimuth", "background", "elevation", "end", "intensity", "shadow", "start"]);
    const applied = updateHistory(before, { ...before.value, ...patch });
    expect(applied.value).toMatchObject(keep);
    expect(applied.value.surfaces).toBe(keep.surfaces);
    const undone = updateHistory(applied, "undo");
    expect(undone.value).toBe(before.value);
    expect(updateHistory(undone, "redo").value).toBe(applied.value);
  }
});

test("游戏资产批次只含所选格式及对应的离线模块声明", () => {
  const glb = Uint8Array.of(1), png = Uint8Array.of(2);
  const model = { name: "model", format: "glb", bytes: glb };
  const sheet = { name: "sprites", format: "png", bytes: png };
  const moduleFor = (model: string | null, sprites: string | null) => ({ name: "asset", exports: [
    { name: "sprites", type: "json", from: sprites }, { name: "modelBytes", type: "bytes", from: model },
    { name: "spriteUrl", type: "url", from: sprites },
  ] });
  expect(gameAssetPlan("model", 128, { glb, png })).toEqual({ files: [model], module: moduleFor("model", null) });
  expect(() => gameAssetPlan("both", 128, { glb })).toThrow();
  expect(() => gameAssetPlan("model", 128, { png })).toThrow();
  for (const size of [128, 256, 512] as const) {
    const meta = { name: "sprites", format: "json", text: JSON.stringify(spriteMetadata("sprites.png", size)) };
    expect(gameAssetPlan("sprites", size, { glb, png })).toEqual({ files: [sheet, meta], module: moduleFor(null, "sprites") });
    expect(gameAssetPlan("both", size, { glb, png })).toEqual({ files: [model, sheet, meta], module: moduleFor("model", "sprites") });
  }
});

for (const size of [128, 256, 512] as const) {
  test(`精灵图 JSON 与 renderSheet 的 ${size}px 透明画布、帧矩形和相机方向逐帧一致`, async () => {
    const image = `道具.v2-sprites-${size}.png`;
    const meta = spriteMetadata(image, size);
    expect(meta).toMatchObject({
      image, transparent: true, origin: "top-left", columns: 4, rows: 2, frameWidth: size, frameHeight: size,
      camera: { projection: "orthographic", azimuthZero: "+Z", azimuthPositiveToward: "+X", elevationDegrees: 15 },
    });
    expect(meta.frames.map(frame => frame.azimuthDegrees)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);

    const scene = new Scene();
    const subject = new Mesh(new BoxGeometry());
    scene.add(subject);
    let alpha = 1;
    const axes: Vector3[] = [];
    const rects: number[][] = [];
    const sheet = {
      width: 0, height: 0,
      getContext: () => ({ drawImage: (_source: unknown, ...rect: number[]) => rects.push(rect) }),
      toBlob: (done: BlobCallback, type: string) => done(new Blob([], { type })),
    };
    const renderer = {
      domElement: { ownerDocument: { createElement: () => sheet } },
      getSize: (out: Vector2) => out.set(640, 480), setSize() {},
      getClearAlpha: () => alpha, setClearAlpha(value: number) { alpha = value; },
      render(_scene: Scene, camera: OrthographicCamera) {
        expect(alpha).toBe(0);
        expect(camera).toBeInstanceOf(OrthographicCamera);
        axes.push(camera.getWorldDirection(new Vector3()).negate());
      },
    } as unknown as WebGLRenderer;
    await renderSheet(renderer, scene, subject, "sprites", size);
    expect([meta.width, meta.height]).toEqual([sheet.width, sheet.height]);
    expect(meta.frames.map(f => [f.x, f.y, f.width, f.height])).toEqual(rects);
    expect(axes).toHaveLength(meta.frames.length);
    meta.frames.forEach((frame, i) => {
      expect(frame.index).toBe(i);
      const { x, y, z } = axes[i];
      expect((Math.atan2(x, z) * 180 / Math.PI + 360) % 360).toBeCloseTo(frame.azimuthDegrees);
      expect(Math.asin(y) * 180 / Math.PI).toBeCloseTo(meta.camera.elevationDegrees);
    });
  });
}
