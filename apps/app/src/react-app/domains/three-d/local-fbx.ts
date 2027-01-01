import { checkGlb } from "./glb-check";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_VERTICES = 250_000;
const MAX_TRIANGLES = 250_000;

type Failure = "size" | "resources" | "invalid" | "format";
class FbxError extends Error {}

function check(ok: unknown, reason: Failure = "invalid"): asserts ok {
  if (!ok) throw new FbxError(reason);
}

type Geometry = { vertices: Float32Array; corners: Int32Array };

// Closed ASCII grammar. No general FBX object tree, arbitrary property bags, or
// skipping unknown blocks. Only numeric mesh data survives parsing.
function parse(text: string): Geometry[] {
  check(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text), "format");
  const lexer = /[ \t\r\n]+|;[^\r\n]*|"[^"\r\n]*"|[A-Za-z_]\w*|[+\-.\d][+\-.\deE]*|[{},:*]/y;
  function next(): string {
    while (lexer.lastIndex < text.length) {
      const match = lexer.exec(text);
      check(match);
      const token = match[0];
      if (/^[ \t\r\n;]/.test(token)) continue;
      check(token.length <= 512, "size");
      return token;
    }
    return "";
  }
  let token = next();
  function read() {
    const value = token;
    check(value);
    token = next();
    return value;
  }
  function expect(value: string) {
    check(read() === value);
  }
  function integer() {
    const s = read();
    check(/^(?:0|-?[1-9]\d*)$/.test(s) && Number.isSafeInteger(Number(s)));
    return Number(s);
  }
  function scalar() {
    const s = read();
    check(s.length <= 48 && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s));
    const value = Number(s);
    check(Math.abs(value) <= 1e9);
    return value;
  }
  function label() {
    const s = read();
    check(s.startsWith('"'));
    check(!/[\\/<>]|(?:data|file|blob|javascript):/i.test(s), "resources");
  }

  let fields = 0;
  function field() {
    check(++fields <= 1024, "size");
    const key = read();
    check(!/texture|video|filename|content|media|reference|url|image|path/i.test(key), "resources");
    expect(":");
    return key;
  }
  function block(visit: (key: string) => void, repeated: string[] = []) {
    expect("{");
    const seen = new Set<string>();
    while (token !== "}") {
      const key = field();
      check(!seen.has(key) || repeated.includes(key));
      seen.add(key);
      visit(key);
    }
    expect("}");
  }

  check(token === "FBXHeaderExtension", "format");
  field();
  let version = 0;
  block(key => {
    if (key === "FBXVersion") version = integer();
    else if (key === "FBXHeaderVersion") integer();
    else if (key === "Creator") label();
    else throw new FbxError("format");
  });
  check(version >= 7100 && version <= 7700 && version % 100 === 0, "format");

  // Check aggregate declared counts BEFORE allocating, even for disconnected meshes.
  let vertexValues = 0, cornerCount = 0;
  function geometry(): Geometry {
    let vertices: Float32Array | undefined, corners: Int32Array | undefined;
    block(key => {
      if (key === "GeometryVersion") { integer(); return; }
      check(key === "Vertices" || key === "PolygonVertexIndex", "format");
      expect("*");
      const count = integer();
      check(count > 0);
      expect("{");
      expect("a");
      expect(":");
      if (key === "Vertices") {
        check((vertexValues += count) <= MAX_VERTICES * 3, "size");
        check(count >= 9 && count % 3 === 0);
        vertices = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          if (i) expect(",");
          vertices[i] = scalar();
        }
      } else {
        check((cornerCount += count) <= MAX_TRIANGLES * 3, "size");
        corners = new Int32Array(count);
        for (let i = 0; i < count; i++) {
          if (i) expect(",");
          const index = integer();
          check(index >= -MAX_VERTICES && index < MAX_VERTICES);
          corners[i] = index;
        }
      }
      expect("}");
    });
    check(vertices && corners);
    return { vertices, corners };
  }

  // Accept explicit default transforms, never silently drop a pivot or transform.
  function model() {
    block(key => {
      if (key === "Version") integer();
      else if (key === "Shading") check(["T", "Y", "1"].includes(read()), "format");
      else if (key === "Culling") expect('"CullingOff"');
      else if (key === "Properties70") block(property => {
        check(property === "P", "format");
        const name = read();
        check(['"Lcl Translation"', '"Lcl Rotation"', '"Lcl Scaling"'].includes(name), "format");
        expect(","); expect(name); expect(","); expect('""'); expect(","); expect('"A"');
        for (let i = 0; i < 3; i++) {
          expect(",");
          check(scalar() === (name === '"Lcl Scaling"' ? 1 : 0), "format");
        }
      }, ["P"]);
      else throw new FbxError("format");
    });
  }

  const meshes = new Map<number, Geometry>(), models = new Set<number>();
  check(field() === "Objects", "format");
  block(key => {
    check(key === "Geometry" || key === "Model", "format");
    check(meshes.size + models.size < 128, "size");
    const id = integer();
    check(id > 0 && !meshes.has(id) && !models.has(id));
    expect(","); label(); expect(",");
    check(read() === '"Mesh"', "format");
    if (key === "Geometry") meshes.set(id, geometry());
    else { model(); models.add(id); }
  }, ["Geometry", "Model"]);
  check(meshes.size > 0 && models.size === meshes.size);

  // Require a bijection Geometry -> Model -> scene root. No instancing,
  // hierarchies, cycles, orphan objects or property connections.
  const parents = new Map<number, number>();
  check(field() === "Connections", "format");
  block(key => {
    check(key === "C" && read() === '"OO"', "format");
    expect(","); const child = integer();
    expect(","); const parent = integer();
    check(!parents.has(child));
    parents.set(child, parent);
  }, ["C"]);
  check(!token, "format");
  check(parents.size === meshes.size + models.size);
  for (const id of meshes.keys()) {
    const parent = parents.get(id);
    check(parent !== undefined && models.delete(parent) && parents.get(parent) === 0);
  }
  return [...meshes.values()];
}

function triangulate(meshes: Geometry[]) {
  let triangles = 0;
  for (const { vertices, corners } of meshes) {
    let count = 0;
    for (const index of corners) {
      // FBX encodes the final corner as -(vertex + 1).
      check((index < 0 ? -index - 1 : index) < vertices.length / 3);
      check(++count <= 4, "format");
      if (index < 0) {
        check(count >= 3);
        triangles += count - 2;
        count = 0;
      }
    }
    check(count === 0);
  }
  check(triangles <= MAX_TRIANGLES, "size");
  const data = new Float32Array(triangles * 18); // interleaved position and flat normal
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let offset = 0;
  for (const { vertices: v, corners } of meshes) {
    function normal(a: number, b: number, c: number) {
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
      const vx = v[c] - v[a], vy = v[c + 1] - v[a + 1], vz = v[c + 2] - v[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      const length = Math.hypot(x, y, z);
      check(length > 0);
      return [x / length, y / length, z / length];
    }
    function emit(a: number, b: number, c: number, n: number[]) {
      for (const p of [a, b, c]) {
        for (let k = 0; k < 3; k++) {
          const value = v[p + k];
          min[k] = Math.min(min[k], value);
          max[k] = Math.max(max[k], value);
          data[offset++] = value;
        }
        data.set(n, offset);
        offset += 3;
      }
    }
    const face: number[] = [];
    for (const index of corners) {
      face.push((index < 0 ? -index - 1 : index) * 3);
      if (index >= 0) continue;
      const [a, b, c, d] = face;
      const n = normal(a, b, c);
      emit(a, b, c, n);
      if (face.length === 4) {
        // Both diagonals must give consistently wound, coplanar triangles.
        for (const m of [normal(a, c, d), normal(b, c, d), normal(b, d, a)]) {
          check(n[0] * m[0] + n[1] * m[1] + n[2] * m[2] > 1 - 1e-6, "format");
        }
        emit(a, c, d, n);
      }
      face.length = 0;
    }
  }
  return { data, min, max };
}

function encode({ data, min, max }: ReturnType<typeof triangulate>): ArrayBuffer {
  const accessor = { bufferView: 0, componentType: 5126, type: "VEC3", count: data.length / 6 };
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 }, doubleSided: true }],
    buffers: [{ byteLength: data.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: data.byteLength, byteStride: 24, target: 34962 }],
    accessors: [{ ...accessor, min, max }, { ...accessor, byteOffset: 12 }],
  }));
  const size = (json.length + 3) & ~3;
  const output = new ArrayBuffer(28 + size + data.byteLength);
  const view = new DataView(output);
  [0x46546c67, 2, output.byteLength, size, 0x4e4f534a].forEach((word, i) => view.setUint32(i * 4, word, true));
  new Uint8Array(output, 20, size).fill(32).set(json);
  view.setUint32(20 + size, data.byteLength, true);
  view.setUint32(24 + size, 0x004e4942, true);
  for (let i = 0; i < data.length; i++) view.setFloat32(28 + size + i * 4, data[i], true);
  checkGlb(output);
  return output;
}

/** Local ASCII FBX 7.1–7.7 subset: merge flat, identity mesh pairs in source coordinates. */
export async function importLocalFbx(file: File): Promise<ArrayBuffer> {
  try {
    check(/\.fbx$/i.test(file.name), "format");
    check(file.size > 0 && file.size <= MAX_BYTES, "size");
    const bytes = await file.arrayBuffer();
    check(bytes.byteLength === file.size && bytes.byteLength <= MAX_BYTES, "size");
    check(!new TextDecoder().decode(bytes.slice(0, 18)).startsWith("Kaydara FBX Binary"), "format");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return encode(triangulate(parse(text)));
  } catch (error) {
    throw new Error(error instanceof FbxError ? error.message : "invalid");
  }
}
