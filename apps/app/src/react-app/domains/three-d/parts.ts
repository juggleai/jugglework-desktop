import { Box3, Group, MathUtils, Matrix4, Mesh, MeshStandardMaterial, Vector3, type Object3D } from "three";
import { defaultPart, validParts, type PartEdit, type PartEdits } from "./edits";

export type PartInfo = {
  name: string; groups: { id: number; name: string }[]; surface: number; vertices: number; triangles: number;
};
function partIds(sources: readonly PartInfo[], edits: PartEdits = {}) {
  return [...sources.map((_, id) => id), ...Object.keys(edits).map(Number).filter(id => id >= sources.length)]
    .filter(id => !edits[id]?.deleted);
}

// Never reparent authored nodes, mutate their geometry or clone textures. Each occurrence
// has a centered TRS handle above its complete original mesh-to-preview matrix.
export function createParts(model: Object3D, materials: MeshStandardMaterial[]) {
  const root = new Group();
  const sources: { mesh: Mesh; center: Vector3; relative: Matrix4 }[] = [];
  const info: PartInfo[] = [];
  const slots = new Map(materials.map((material, i) => [material, i]));
  model.updateWorldMatrix(true, true); // pivot is still identity
  model.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return;
    const surface = slots.get(mesh.material);
    if (surface === undefined) throw new Error("unsupported_part_material");
    const groups: PartInfo["groups"] = [];
    for (let parent = mesh.parent; parent && parent !== model; parent = parent.parent) {
      groups.unshift({ id: parent.id, name: parent.userData.name || parent.name || `#${parent.id}` });
    }
    const name = mesh.userData.name || mesh.material.name || mesh.name || `Mesh ${info.length + 1}`;
    const geo = mesh.geometry, vertices = geo.attributes.position.count;
    info.push({ name, groups, surface, vertices, triangles: (geo.index?.count ?? vertices) / 3 });
    geo.computeBoundingBox();
    const center = geo.boundingBox!.getCenter(new Vector3()).applyMatrix4(mesh.matrixWorld);
    const relative = new Matrix4().makeTranslation(-center.x, -center.y, -center.z).multiply(mesh.matrixWorld);
    sources.push({ mesh, center, relative });
  });
  model.visible = false;
  type Instance = { source: number; handle: Group; mesh: Mesh; privateMaterial?: MeshStandardMaterial };
  const instances = new Map<number, Instance>();
  function remove(id: number, item: Instance) {
    root.remove(item.handle);
    item.privateMaterial?.dispose();
    instances.delete(id);
  }
  function apply(parts: PartEdits = {}) {
    if (!validParts(parts, info)) throw new Error("invalid_parts");
    for (const [id, item] of instances) {
      const edit = parts[id];
      if (edit?.deleted || edit?.hidden || (edit?.source ?? id) !== item.source) remove(id, item);
    }
    for (const id of partIds(info, parts)) {
      const part = parts[id] ?? defaultPart(id);
      if (part.hidden) continue;
      const { source } = part;
      const { mesh: base, center, relative } = sources[source];
      const shared = materials[info[source].surface];
      let item = instances.get(id);
      if (!item) {
        const mesh = new Mesh(base.geometry, base.material);
        mesh.castShadow = true;
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(relative);
        mesh.userData.partId = id;
        const handle = new Group().add(mesh);
        root.add(handle);
        item = { source, mesh, handle };
        instances.set(id, item);
      }
      const { handle, mesh } = item;
      handle.position.set(part.x, part.y, part.z).add(center);
      handle.rotation.set(MathUtils.degToRad(part.rx), MathUtils.degToRad(part.ry), MathUtils.degToRad(part.rz));
      handle.scale.set(part.sx, part.sy, part.sz);
      const patch = part.surface;
      if (Object.keys(patch).length) {
        const material = item.privateMaterial ??= shared.clone();
        if (patch.color) material.color.set(patch.color); else material.color.copy(shared.color);
        material.metalness = patch.metalness ?? shared.metalness;
        material.roughness = patch.roughness ?? shared.roughness;
        mesh.material = material;
      } else {
        mesh.material = base.material;
        item.privateMaterial?.dispose(); item.privateMaterial = undefined;
      }
    }
    root.updateWorldMatrix(true, true);
  }
  apply();
  function pose(id: number): Pick<PartEdit, "x" | "y" | "z" | "rx" | "ry" | "rz" | "sx" | "sy" | "sz"> {
    const { handle, source } = instances.get(id)!;
    const { x, y, z } = handle.position.clone().sub(sources[source].center);
    const round = (n: number, min: number, max: number) => MathUtils.clamp(Number(n.toFixed(5)), min, max);
    const angle = (n: number) => round(MathUtils.radToDeg(n), -180, 180);
    return { x: round(x, -4, 4), y: round(y, -4, 4), z: round(z, -4, 4),
      rx: angle(handle.rotation.x), ry: angle(handle.rotation.y), rz: angle(handle.rotation.z),
      sx: round(handle.scale.x, .05, 5), sy: round(handle.scale.y, .05, 5), sz: round(handle.scale.z, .05, 5) };
  }
  function snapshot() {
    return [...instances].sort(([a], [b]) => a - b).map(([id, { handle, mesh, source }]) => {
      handle.updateMatrix();
      const suffix = id >= info.length ? ` · ${id - info.length + 1}` : "";
      return { source, name: info[source].name.slice(0, 500) + suffix, matrix: handle.matrix.clone().multiply(mesh.matrix), material: mesh.material as MeshStandardMaterial };
    });
  }
  return { root, info, instances, apply, snapshot, pose,
    bounds: () => { root.updateWorldMatrix(true, false); return new Box3().setFromObject(root, true); },
    dispose: () => { for (const [id, item] of instances) remove(id, item); },
  };
}

export type PartScene = ReturnType<typeof createParts>;
