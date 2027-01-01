import { Box3, Box3Helper, Raycaster, Scene, Vector2, type PerspectiveCamera, type WebGLRenderer } from "three";
import { TransformControls, type TransformControlsMode } from "three/addons/controls/TransformControls.js";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { PartScene } from "./parts";

export function createPartTools(canvas: HTMLCanvasElement, camera: PerspectiveCamera, orbit: OrbitControls, parts: PartScene, render: () => void) {
  // The handle must see pointerdown before OrbitControls takes ownership of a drag.
  orbit.disconnect();
  const gizmo = new TransformControls(camera, canvas);
  orbit.connect(canvas);
  gizmo.setSize(.74);
  const overlay = new Scene();
  const bounds = new Box3Helper(new Box3(), 0x14b8a6);
  overlay.add(bounds, gizmo.getHelper());
  let selected: number | undefined, disposed = false, dirty = false;
  let listener: { pick: (id?: number) => void; move: (id: number, pose: ReturnType<PartScene["pose"]>) => void } | undefined;
  let down: PointerEvent | undefined;
  const ray = new Raycaster();
  function start(event: PointerEvent) {
    down = listener && event.button === 0 && event.isPrimary && !gizmo.dragging ? event : undefined;
  }
  function end(event: PointerEvent) {
    const origin = down;
    down = undefined;
    if (!origin || !listener || origin.pointerId !== event.pointerId || Math.hypot(origin.clientX - event.clientX, origin.clientY - event.clientY) > 4) return;
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2), camera);
    const [hit] = ray.intersectObject(parts.root, true);
    listener.pick(hit?.object.userData.partId);
  }
  function cancel() {
    down = undefined;
    if (gizmo.dragging) {
      gizmo.reset(); dirty = false; gizmo.pointerUp(null);
    }
    orbit.enabled = true;
  }
  function refresh() {
    if (disposed) return;
    const item = selected === undefined ? undefined : parts.instances.get(selected);
    if (!item) {
      if (gizmo.object) gizmo.detach();
      gizmo.enabled = bounds.visible = false;
    } else {
      bounds.visible = gizmo.enabled = true;
      if (gizmo.object !== item.handle) gizmo.attach(item.handle);
    }
  }
  function select(id: number | undefined, mode: TransformControlsMode) {
    if (disposed) return;
    cancel(); selected = id;
    gizmo.setMode(mode);
    refresh(); render();
  }
  refresh();
  gizmo.addEventListener("change", render);
  gizmo.addEventListener("mouseDown", () => { dirty = false; orbit.enabled = false; });
  gizmo.addEventListener("objectChange", () => { dirty = true; });
  gizmo.addEventListener("mouseUp", () => {
    orbit.enabled = true;
    if (dirty && selected !== undefined && parts.instances.has(selected)) listener?.move(selected, parts.pose(selected));
    dirty = false;
  });
  canvas.addEventListener("pointerdown", start);
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", cancel);
  window.addEventListener("blur", cancel);
  return {
    select, refresh,
    observe(next: NonNullable<typeof listener>) {
      listener = next;
      return () => { if (listener === next) { listener = undefined; select(undefined, "translate"); } };
    },
    draw(renderer: WebGLRenderer) {
      if (disposed || !bounds.visible || !gizmo.object) return;
      bounds.box.setFromObject(gizmo.object);
      const clear = renderer.autoClear;
      renderer.autoClear = false;
      try { renderer.clearDepth(); renderer.render(overlay, camera); }
      finally { renderer.autoClear = clear; }
    },
    dispose() {
      disposed = true; listener = undefined;
      canvas.removeEventListener("pointerdown", start);
      canvas.removeEventListener("pointerup", end);
      canvas.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      gizmo.removeEventListener("change", render);
      gizmo.dispose(); bounds.dispose();
    },
  };
}
