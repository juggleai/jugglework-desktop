import {
  Box3, DirectionalLight, HemisphereLight, LoadingManager, Mesh, MeshBasicMaterial, PerspectiveCamera,
  PMREMGenerator, Scene, Texture, Vector3, WebGLRenderer, type Material, type Object3D,
  GridHelper, Group, MeshStandardMaterial, PlaneGeometry, ShadowMaterial, MathUtils,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { checkGlb } from "./glb-check";
import { original, type Edits } from "./edits";
import { renderSheet } from "./sheet";
import { exportEditedGlb } from "./export-glb";
import { fingerprint, type CameraPose } from "./project";
import { createParts } from "./parts";
import { createPartTools } from "./part-tools";

export type View = "reset" | "front" | "side" | "top" | "back" | "iso";
export type Viewer = ReturnType<typeof createViewer>;

function release(root: Object3D) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  root.traverse(node => {
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    for (const material of [node.material].flat()) materials.add(material);
  });
  for (const material of materials) {
    for (const field of Object.values(material)) if (field instanceof Texture) textures.add(field);
    material.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    if (typeof ImageBitmap !== "undefined" && texture.image instanceof ImageBitmap) texture.image.close();
  }
}

// The loader receives the exact checked bytes. It only needs its own temporary blob URLs for embedded images.
async function parse(data: ArrayBuffer) {
  checkGlb(data);
  let textureError = false;
  const manager = new LoadingManager();
  const blobs = new Set<string>();
  manager.setURLModifier(url => {
    if (!url.startsWith("blob:")) throw new Error("non_embedded_3d_resource");
    blobs.add(url);
    return url;
  });
  manager.onError = () => { textureError = true; };
  try {
    const { scene } = await new GLTFLoader(manager).parseAsync(data, "");
    if (textureError) { release(scene); throw new Error("invalid_3d_texture"); }
    return scene;
  } finally {
    for (const url of blobs) URL.revokeObjectURL(url);
  }
}

export async function mountViewer(canvas: HTMLCanvasElement, data: ArrayBuffer, signal: AbortSignal, lost: () => void) {
  signal.throwIfAborted();
  const model = await parse(data);
  try {
    signal.throwIfAborted();
    const bounds = new Box3().setFromObject(model, true);
    const size = bounds.getSize(new Vector3()).length();
    if (!Number.isFinite(size) || size <= 0) throw new Error("invalid_3d_bounds");
    model.position.sub(bounds.getCenter(new Vector3())).multiplyScalar(2 / size);
    model.scale.multiplyScalar(2 / size);
    return createViewer(canvas, model, lost, data);
  } catch (error) {
    release(model);
    throw error;
  }
}

export class GraphicsError extends Error {}

function createViewer(canvas: HTMLCanvasElement, model: Object3D, lost: () => void, data: ArrayBuffer) {
  const scene = new Scene();
  const pivot = new Group();
  pivot.add(model);
  scene.add(pivot);
  let triangles = 0;
  const materials = new Set<Material>();
  model.traverse(node => {
    if (!(node instanceof Mesh)) return;
    node.castShadow = true;
    for (const material of [node.material].flat()) materials.add(material);
    const geo = node.geometry;
    triangles += (geo.index?.count ?? geo.attributes.position.count) / 3;
    // Do not rely on authored min/max bounds to decide whether a mesh is visible.
    geo.computeBoundingSphere();
    if (!geo.attributes.normal) geo.computeVertexNormals();
  });
  const surfaces = [...materials].filter((m): m is MeshStandardMaterial => m instanceof MeshStandardMaterial)
    .map(material => ({ material, color: material.color.clone(), metalness: material.metalness, roughness: material.roughness }));
  const parts = createParts(model, surfaces.map(s => s.material));
  pivot.add(parts.root);
  const camera = new PerspectiveCamera(36, 1, 0.01, 100);
  const wire = new MeshBasicMaterial({ color: 0x3987ce, wireframe: true });
  let renderer: WebGLRenderer;
  try { renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true }); }
  catch { wire.dispose(); throw new GraphicsError(); }
  const controls = new OrbitControls(camera, canvas);
  const key = new DirectionalLight(0xfff4e7, 1.65);
  const sky = new HemisphereLight(0xe9f3ff, 0xffe8dd, 1.15);
  key.position.set(4, 6, 3);
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.1, far: 18 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.normalBias = 0.002;
  const grid = new GridHelper(10, 40, 0x63819a, 0x94a3b8);
  grid.material.transparent = true; grid.material.opacity = 0.48;
  const floor = new Mesh(new PlaneGeometry(14, 14), new ShadowMaterial({ opacity: 0.32 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
  const baseline = parts.bounds().min.y;
  grid.position.y = baseline; floor.position.y = baseline - 0.001;
  grid.visible = floor.visible = false;
  scene.add(key, sky, grid, floor);
  let edits = original;
  let frame = 0, previousTime = 0, disposed = false;
  let revision = 0, animating = false;
  const spinListeners = new Set<() => void>();
  function cameraChanged() {
    // Automatic orbit frames must not invalidate a request to stop spinning.
    if (!animating) revision++;
    render();
  }
  let env: ReturnType<PMREMGenerator["fromScene"]> | undefined;
  let distance = 4;
  let source: Promise<string> | undefined;
  let tools: ReturnType<typeof createPartTools> | undefined;
  const render = () => {
    if (disposed) return;
    grid.visible = edits.grid && !scene.overrideMaterial;
    floor.visible = edits.shadow && !scene.overrideMaterial;
    renderer.render(scene, camera);
    tools?.draw(renderer);
  };
  function edit(next: Edits) {
    if (disposed) return;
    revision++;
    const radians = MathUtils.degToRad;
    pivot.rotation.set(radians(next.rx), radians(next.ry), radians(next.rz));
    pivot.scale.setScalar(next.scale);
    pivot.position.set(next.x, next.y, next.z);
    if (edits.surfaces !== next.surfaces) surfaces.forEach(({ material, color, roughness, metalness }, index) => {
      const patch = next.surfaces[index];
      if (patch?.color) material.color.set(patch.color); else material.color.copy(color);
      material.roughness = patch?.roughness ?? roughness;
      material.metalness = patch?.metalness ?? metalness;
    });
    if (next.parts !== edits.parts || edits.surfaces !== next.surfaces) parts.apply(next.parts);
    if (next.ground) {
      // Recompute the lowest vertex only when the pose changes, not for lighting or color edits.
      if (!edits.ground || next.parts !== edits.parts || next.rx !== edits.rx || next.ry !== edits.ry || next.rz !== edits.rz || next.scale !== edits.scale) {
        pivot.position.y += baseline - parts.bounds().min.y;
        groundY = pivot.position.y;
      } else pivot.position.y = groundY;
    }
    key.position.setFromSphericalCoords(8, radians(90 - next.elevation), radians(next.azimuth));
    key.intensity = next.intensity;
    sky.intensity = next.ambient * 1.15;
    scene.environmentIntensity = next.ambient;
    key.castShadow = renderer.shadowMap.enabled = next.shadow;
    canvas.style.background = next.background === "transparent" ? "transparent" : next.background === "solid" ? next.start
      : `linear-gradient(${next.start}, ${next.end})`;
    edits = next;
    tools?.refresh();
    render();
  }
  let groundY = 0;
  function view(direction: View) {
    revision++;
    const axis = { reset: [0.72, 0.43, 1.4], front: [0, 0, 1], side: [1, 0, 0], top: [0, 1, 0.0001], back: [0, 0, -1], iso: [1, 1, 1] };
    let radius = edits.scale;
    if (edits.parts) {
      const bounds = parts.bounds();
      bounds.getCenter(controls.target);
      radius = Math.max(.05, bounds.getSize(new Vector3()).length() / 2);
    } else controls.target.copy(pivot.position);
    controls.maxDistance = Math.max(20, distance * 2, distance * radius);
    camera.position.fromArray(axis[direction]).setLength(distance * radius).add(controls.target);
    controls.update();
    render();
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2, 2560 / Math.max(w, h));
    renderer.setSize(Math.round(w * scale), Math.round(h * scale), false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const half = Math.atan(Math.tan(camera.fov * Math.PI / 360) * Math.min(1, camera.aspect));
    const fit = Math.min(40, 1.1 / Math.sin(half));
    camera.position.sub(controls.target).multiplyScalar(fit / distance).add(controls.target);
    distance = fit;
    controls.maxDistance = Math.max(20, distance * 2);
    controls.minDistance = 0.2;
    controls.update();
    render();
  }
  const observer = new ResizeObserver(resize);
  function animate(time: number) {
    if (disposed || !controls.autoRotate) return;
    animating = true;
    try { if (controls.enabled) controls.update(Math.min(0.1, (time - previousTime) / 1000)); }
    finally { animating = false; }
    previousTime = time;
    frame = requestAnimationFrame(animate);
  }
  function spin(enabled: boolean) {
    if (enabled === controls.autoRotate) return;
    revision++;
    cancelAnimationFrame(frame);
    controls.autoRotate = enabled;
    if (enabled) { previousTime = performance.now(); frame = requestAnimationFrame(animate); }
    for (const notify of spinListeners) notify();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    spinListeners.clear(); spin(false);
    observer.disconnect();
    controls.removeEventListener("change", cameraChanged);
    canvas.removeEventListener("webglcontextlost", lost);
    tools?.dispose(); parts.dispose(); controls.dispose();
    key.shadow.dispose(); grid.dispose(); floor.geometry.dispose(); floor.material.dispose();
    if (pivot.parent === scene) release(model);
    env?.dispose(); wire.dispose(); renderer.dispose();
    renderer.forceContextLoss();
  }
  try {
    // Procedural studio lighting keeps metallic materials visible without loading an HDR file.
    const room = new RoomEnvironment();
    const pmrem = new PMREMGenerator(renderer);
    try { env = pmrem.fromScene(room, 0.04); scene.environment = env.texture; }
    finally { room.dispose(); pmrem.dispose(); }
    canvas.addEventListener("webglcontextlost", lost);
    controls.autoRotateSpeed = 1.4;
    controls.addEventListener("change", cameraChanged);
    camera.position.z = distance;
    resize(); view("reset"); observer.observe(canvas);
  } catch {
    scene.remove(pivot);
    dispose();
    throw new GraphicsError();
  }
  return {
    triangles, materials: materials.size, view, spin, dispose, edit, parts: parts.info,
    spinning: () => controls.autoRotate,
    observeSpin(notify: () => void) {
      spinListeners.add(notify);
      return () => { spinListeners.delete(notify); };
    },
    editorRevision() {
      // The part gizmo disables OrbitControls while a drag is not yet in history.
      if (disposed || !canvas.isConnected || !controls.enabled || renderer.getContext().isContextLost()) return;
      return revision;
    },
    isWireframe: () => scene.overrideMaterial === wire,
    partTools() {
      if (disposed) throw new GraphicsError();
      return tools ??= createPartTools(canvas, camera, controls, parts, render);
    },
    fingerprint: () => source ??= fingerprint(data),
    editedGlb() {
      if (disposed) throw new GraphicsError();
      return exportEditedGlb(data, model, pivot, surfaces.map(s => s.material), edits.parts ? parts.snapshot() : undefined);
    },
    cameraPose(): CameraPose {
      // Keep zoom relative to the viewport's fit distance across panel sizes.
      return { target: controls.target.toArray(), offset: camera.position.clone().sub(controls.target).divideScalar(distance).toArray() };
    },
    restoreCamera(pose: CameraPose) {
      if (disposed) return;
      revision++;
      controls.target.fromArray(pose.target);
      camera.position.fromArray(pose.offset).multiplyScalar(distance).add(controls.target);
      controls.update(); render();
    },
    observeCamera(notify: () => void) {
      // Don't keep deferring pending edit saves for the entire animation.
      const changed = () => { if (!animating) notify(); };
      const stopped = () => { if (!controls.autoRotate) notify(); };
      controls.addEventListener("change", changed);
      spinListeners.add(stopped);
      return () => {
        controls.removeEventListener("change", changed);
        spinListeners.delete(stopped);
      };
    },
    surfaces: surfaces.map(({ material, color, metalness, roughness }) => ({
      name: material.name, color: `#${color.getHexString()}`, metalness, roughness,
    })),
    thumbnail() {
      if (disposed || renderer.getContext().isContextLost()) return;
      const tile = document.createElement("canvas");
      tile.width = tile.height = 112;
      const ctx = tile.getContext("2d");
      if (!ctx || !canvas.width || !canvas.height) return;
      const override = scene.overrideMaterial;
      try {
        scene.overrideMaterial = null;
        grid.visible = false;
        floor.visible = edits.shadow;
        renderer.render(scene, camera);
        const side = Math.min(canvas.width, canvas.height);
        ctx.drawImage(canvas, (canvas.width - side) / 2, (canvas.height - side) / 2, side, side, 0, 0, 112, 112);
      } finally { scene.overrideMaterial = override; render(); }
      return tile.toDataURL("image/png");
    },
    wireframe(enabled: boolean) { revision++; scene.overrideMaterial = enabled ? wire : null; render(); },
    sheet(kind: "views" | "sprites", size: 128 | 256 | 512) {
      if (disposed) return Promise.reject(new GraphicsError());
      const override = scene.overrideMaterial;
      scene.overrideMaterial = null;
      grid.visible = floor.visible = false;
      try { return renderSheet(renderer, scene, parts.root, kind, size); }
      finally { scene.overrideMaterial = override; render(); }
    },
    png: (withBackground = false) => new Promise<Blob>((resolve, reject) => {
      if (disposed) throw new GraphicsError();
      const done = (blob: Blob | null) => blob ? resolve(blob) : reject(new Error("3d_export_failed"));
      grid.visible = false;
      try {
        renderer.render(scene, camera);
        if (!withBackground || edits.background === "transparent") return canvas.toBlob(done, "image/png");
        const output = document.createElement("canvas");
        output.width = canvas.width; output.height = canvas.height;
        const ctx = output.getContext("2d");
        if (!ctx) throw new GraphicsError();
        const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
        gradient.addColorStop(0, edits.start); gradient.addColorStop(1, edits.end);
        ctx.fillStyle = edits.background === "solid" ? edits.start : gradient;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(canvas, 0, 0); output.toBlob(done, "image/png");
      } finally { render(); }
    }),
  };
}
