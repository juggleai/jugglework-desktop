import { AmbientLight, Box3, DirectionalLight, OrthographicCamera, Vector3, WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

// Bundled locally, but the asset module itself must be imported by the game's browser.
export async function start(modelBytes, sprites, spriteUrl) {
  const bytes = modelBytes();
  if (!(bytes instanceof ArrayBuffer)) throw new Error("Expected GLB ArrayBuffer");
  const { scene } = await new GLTFLoader().parseAsync(bytes, "");
  const ship = scene.getObjectByName("星舟");
  const hull = ship.children.find(mesh => mesh.material.name === "船体");
  const bounds = new Box3().setFromObject(scene, true);
  const center = bounds.getCenter(new Vector3());
  const half = bounds.getSize(new Vector3()).length() * 0.55;
  const camera = new OrthographicCamera(-half, half, half, -half, 0, 4 * half);
  const light = new DirectionalLight(0xffffff, 2);
  light.position.set(4, 6, 3);
  scene.add(new AmbientLight(0xffffff, 1.5), light);
  const renderer = new WebGLRenderer({ canvas: document.querySelector("#model"), alpha: true, preserveDrawingBuffer: true });
  const ctx = document.querySelector("#sprite").getContext("2d", { willReadFrequently: true });
  const image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error("Cannot load sprite sheet"));
    image.src = spriteUrl;
  });

  // Eight keys around S, clockwise from north. Both canvases change only on input.
  window.addEventListener("keydown", event => {
    const index = "wedcxzaq".indexOf(event.key.toLowerCase());
    if (index < 0) return;
    const { x, y, width, height, azimuthDegrees } = sprites.frames[index];
    const angle = azimuthDegrees * Math.PI / 180;
    camera.position.set(Math.sin(angle), Math.tan(Math.PI / 12), Math.cos(angle)).setLength(2 * half).add(center);
    camera.lookAt(center);
    renderer.render(scene, camera);
    ctx.clearRect(0, 0, 128, 128);
    ctx.drawImage(image, x, y, width, height, 0, 0, 128, 128);
    document.body.dataset.direction = String(azimuthDegrees);
  });
  return { color: hull.material.color.getHexString(), rotation: ship.parent.rotation.y,
    frames: sprites.frames.length, sheet: [image.naturalWidth, image.naturalHeight] };
}
