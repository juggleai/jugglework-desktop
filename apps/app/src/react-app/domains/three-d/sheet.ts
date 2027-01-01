import {
  Box3, OrthographicCamera, Vector2, Vector3, type Object3D, type Scene, type WebGLRenderer,
} from "three";

const views = [
  new Vector3(0, 0, 1), new Vector3(1, 0, 0), new Vector3(0, 0, -1),
  new Vector3(0, 1, 0), new Vector3(1, 1, 1),
];
const sprites = Array.from({ length: 8 }, (_, i) => {
  const angle = i * Math.PI / 4;
  return new Vector3(Math.sin(angle), Math.tan(Math.PI / 12), Math.cos(angle));
});

export function renderSheet(
  renderer: WebGLRenderer, scene: Scene, subject: Object3D, kind: "views" | "sprites", size: 128 | 256 | 512,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    subject.updateWorldMatrix(true, false);
    const bounds = new Box3().setFromObject(subject, true);
    const center = bounds.getCenter(new Vector3());
    // The padded half-diagonal fits every projection without changing scale between frames.
    const half = bounds.getSize(new Vector3()).length() * 0.55;
    if (!Number.isFinite(half) || half <= 0) throw new Error("invalid_3d_bounds");
    const camera = new OrthographicCamera(-half, half, half, -half, 0, 4 * half);
    const directions = kind === "views" ? views : sprites;
    const columns = kind === "views" ? 5 : 4;
    const sheet = renderer.domElement.ownerDocument.createElement("canvas");
    sheet.width = columns * size;
    sheet.height = Math.ceil(directions.length / columns) * size;
    const ctx = sheet.getContext("2d");
    if (!ctx) throw new Error("3d_export_failed");

    const original = renderer.getSize(new Vector2());
    const alpha = renderer.getClearAlpha();
    try {
      renderer.setSize(size, size, false);
      renderer.setClearAlpha(0);
      for (const [i, direction] of directions.entries()) {
        camera.position.copy(direction).setLength(2 * half).add(center);
        if (direction.x === 0 && direction.z === 0) camera.up.set(0, 0, -1);
        else camera.up.set(0, 1, 0);
        camera.lookAt(center);
        renderer.render(scene, camera);
        // Copy immediately: the viewer does not preserve the WebGL drawing buffer.
        ctx.drawImage(renderer.domElement, (i % columns) * size, Math.floor(i / columns) * size, size, size);
      }
    } finally {
      renderer.setClearAlpha(alpha);
      renderer.setSize(original.x, original.y, false);
    }
    sheet.toBlob(blob => blob ? resolve(blob) : reject(new Error("3d_export_failed")), "image/png");
  });
}
