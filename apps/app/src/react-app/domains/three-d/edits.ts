export type Surface = { color: string; metalness: number; roughness: number };
export type PartEdit = {
  source: number; x: number; y: number; z: number; rx: number; ry: number; rz: number;
  sx: number; sy: number; sz: number; hidden: boolean; deleted: boolean; surface: Partial<Surface>;
};
export type PartEdits = Record<number, PartEdit>;
export type Edits = {
  rx: number; ry: number; rz: number; scale: number; x: number; y: number; z: number;
  ground: boolean; grid: boolean; shadow: boolean;
  intensity: number; azimuth: number; elevation: number; ambient: number;
  background: "transparent" | "solid" | "gradient"; start: string; end: string;
  surfaces: Record<number, Partial<Surface>>;
  parts?: PartEdits;
};

export const original: Edits = {
  rx: 0, ry: 0, rz: 0, scale: 1, x: 0, y: 0, z: 0, ground: false, grid: false, shadow: false,
  intensity: 1.65, azimuth: 53, elevation: 50, ambient: 1,
  background: "transparent", start: "#dceeff", end: "#64748b", surfaces: {},
};

export function defaultPart(source: number): PartEdit {
  return {
    source, x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1,
    hidden: false, deleted: false, surface: {},
  };
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function inRange(value: unknown, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export function validSurface(value: unknown): value is Partial<Surface> {
  return plainObject(value) && Object.entries(value).every(([key, n]) => {
    if (key === "color") return typeof n === "string" && /^#[0-9a-f]{6}$/i.test(n);
    return (key === "metalness" || key === "roughness") && inRange(n, 0, 1);
  });
}

const partKeys = new Set(Object.keys(defaultPart(0)));
function validPart(part: PartEdit) {
  return plainObject(part) && Object.keys(part).every(key => partKeys.has(key))
    && Number.isSafeInteger(part.source) && typeof part.hidden === "boolean" && typeof part.deleted === "boolean"
    && [part.x, part.y, part.z].every(n => inRange(n, -4, 4))
    && [part.rx, part.ry, part.rz].every(n => inRange(n, -180, 180))
    && [part.sx, part.sy, part.sz].every(n => inRange(n, 0.05, 5))
    && validSurface(part.surface);
}

export function validParts(parts: PartEdits, sources: readonly { vertices: number; triangles: number }[]): boolean {
  if (!plainObject(parts) || !Array.isArray(sources) || !sources.length || sources.length > 2048) return false;
  const keys = Object.keys(parts);
  if (keys.length > 512) return false;

  // Match glb-check's instance budget, including untouched, hidden and deleted originals.
  let draws = sources.length, visible = sources.length, vertices = 0, triangles = 0;
  for (const source of sources) {
    if (!source || !Number.isSafeInteger(source.vertices) || source.vertices < 0
      || !Number.isSafeInteger(source.triangles) || source.triangles < 0) return false;
    vertices += source.vertices;
    triangles += source.triangles;
  }
  for (const key of keys) {
    const id = Number(key);
    if (!/^(0|[1-9]\d*)$/.test(key) || id >= sources.length + 64) return false;
    const part = parts[id];
    if (!validPart(part) || part.source < 0 || part.source >= sources.length) return false;
    if (id < sources.length) {
      if (part.source !== id) return false;
      if (part.hidden || part.deleted) visible--;
    } else {
      // Copies reference the original geometry even if its own instance was deleted.
      if (part.deleted) return false;
      const source = sources[part.source];
      draws++;
      vertices += source.vertices;
      triangles += source.triangles;
      if (!part.hidden) visible++;
    }
  }
  return visible > 0 && draws <= 2048 && vertices <= 2_000_000 && triangles <= 2_000_000;
}

export type History = { past: Edits[]; value: Edits; future: Edits[] };
export const initialHistory: History = { past: [], value: original, future: [] };
export function updateHistory(history: History, action: Edits | "undo" | "redo", merge = false): History {
  const { past, value, future } = history;
  if (action === "undo") return past.length ? { past: past.slice(0, -1), value: past[past.length - 1], future: [value, ...future] } : history;
  if (action === "redo") return future.length ? { past: [...past, value], value: future[0], future: future.slice(1) } : history;
  return { past: merge && past.length ? past : [...past.slice(-29), value], value: action, future: [] };
}
