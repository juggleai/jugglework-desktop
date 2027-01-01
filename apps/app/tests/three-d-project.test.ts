import { expect, test } from "bun:test";
import { fingerprint, maxProjectBytes, parseProject, serializeProject, storageKey } from "../src/react-app/domains/three-d/project";
import { original } from "../src/react-app/domains/three-d/edits";

const source = "a".repeat(64);
const edits = { ...original, rx: 35, surfaces: { 0: { color: "#f01a00", metalness: 0.3 } } };
const camera = { target: [1, 2, -3], offset: [0.25, -0.2, 0.7] };
const file = serializeProject(source, edits, camera, 1);

test("project roundtrip includes settings and relative framing only", () => {
  expect(parseProject(file, source, 1)).toEqual({ format: "juggle3d", version: 1, source, edits, camera });
});
test("same file in another workspace, path or revision does not inherit a local draft", async () => {
  const hash = await fingerprint(Uint8Array.of(1).buffer);
  const other = await fingerprint(Uint8Array.of(2).buffer);
  const key = (ws: string, path: string, id: string) => storageKey(JSON.stringify([ws, path]), id);
  expect(new Set([key("a", "a", hash), key("b", "a", hash), key("a", "b", hash), key("a", "a", other)]).size).toBe(4);
  expect(() => parseProject(file, hash, 1)).toThrow();
});
test("reject oversized, mismatched, non-finite, unsafe or incomplete projects before applying settings", () => {
  const doc = JSON.parse(file);
  for (const patch of [
    { version: 2 }, { url: "https://example.invalid" }, { edits: null }, { camera: { ...camera, offset: [0,0,0] } },
    { camera: { ...camera, target: [1,2] } }, { camera: { ...camera, offset: [0,Infinity,1] } },
    ...[{ start: "url(external)" }, { scale: 0 }, { grid: 1 }, { background: "image" }, { rz: -181 },
      { surfaces: { 1: {} } }, { surfaces: { 0: { roughness: -1 } } }, { surfaces: { constructor: {} } },
      { surfaces: { 0: { map: "file" } } }].map(p => ({ edits: { ...edits, ...p } })),
  ]) expect(() => parseProject(JSON.stringify({ ...doc, ...patch }), source, 1)).toThrow();
  for (const text of [file + " ".repeat(maxProjectBytes), "{", file.replace('"rx":35', '"rx":1e400')]) {
    expect(() => parseProject(text, source, 1)).toThrow();
  }
});
