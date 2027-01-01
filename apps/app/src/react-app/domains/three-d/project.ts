import { original, validParts, validSurface, type Edits, type PartEdits } from "./edits";

export type CameraPose = { target: number[]; offset: number[] };
export type Project = { format: "juggle3d"; version: 1; source: string; edits: Edits; camera: CameraPose };
export const maxProjectBytes = 256 * 1024;

export async function fingerprint(data: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

export function storageKey(scope: string, source: string) {
  return `juggle3d:v1:${JSON.stringify([scope, source])}`;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("invalid_3d_project");
}
function record(value: unknown, keys?: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  if (keys) check(Object.keys(value).every(key => keys.includes(key)));
}
function number(value: unknown, min: number, max: number) {
  check(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max);
}
function color(value: unknown) {
  check(typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value));
}
function vector(value: unknown): asserts value is number[] {
  check(Array.isArray(value) && value.length === 3);
  for (const n of value) number(n, -10000, 10000);
}

// Both local drafts and imported files are untrusted. A project contains settings, never paths or URLs.
export function parseProject(text: string, source: string, materials: number, sources: readonly { vertices: number; triangles: number }[] = []): Project {
  check(text.length <= maxProjectBytes && new TextEncoder().encode(text).length <= maxProjectBytes);
  const doc: unknown = JSON.parse(text);
  record(doc, ["format", "version", "source", "edits", "camera"]);
  check(doc.format === "juggle3d" && doc.version === 1 && doc.source === source && /^[a-f0-9]{64}$/.test(source));
  const { edits: v, camera } = doc;
  record(camera, ["target", "offset"]); vector(camera.target); vector(camera.offset);
  number(Math.hypot(...camera.offset), 0.001, 10);
  record(v, [...Object.keys(original), "parts"]);
  if ("parts" in v) check(validParts(v.parts as PartEdits, sources));
  for (const key of ["rx", "ry", "rz", "azimuth"]) number(v[key], -180, 180);
  for (const key of ["x", "y", "z"]) number(v[key], -1, 1);
  for (const key of ["ground", "grid", "shadow"]) check(typeof v[key] === "boolean");
  number(v.scale, 0.1, 2); number(v.intensity, 0, 5); number(v.ambient, 0, 3); number(v.elevation, 10, 89);
  check(v.background === "transparent" || v.background === "solid" || v.background === "gradient");
  color(v.start); color(v.end); record(v.surfaces);
  for (const [key, surface] of Object.entries(v.surfaces)) {
    check(/^(0|[1-9]\d*)$/.test(key) && Number(key) < materials);
    check(validSurface(surface));
  }
  return doc as Project;
}

export function serializeProject(source: string, edits: Edits, camera: CameraPose, materials: number, sources: readonly { vertices: number; triangles: number }[] = []) {
  const text = JSON.stringify({ format: "juggle3d", version: 1, source, edits, camera });
  parseProject(text, source, materials, sources);
  return text;
}
