import { expect, test } from "bun:test";
import { defaultPart, original, validParts, type PartEdits } from "../src/react-app/domains/three-d/edits";
import { parseProject, serializeProject } from "../src/react-app/domains/three-d/project";

const source = "b".repeat(64);
const camera = { target: [0, 0, 0], offset: [0, 0, 1] };
const small = { vertices: 3, triangles: 1 };
const sources = [small, { vertices: 12, triangles: 4 }] as const;
const legacy = serializeProject(source, original, camera, 0);

test("旧工程不添加 parts，默认零件的材质相互独立", () => {
  expect("parts" in original).toBe(false);
  expect("parts" in parseProject(legacy, source, 0, sources).edits).toBe(false);
  const part = defaultPart(1);
  expect(part).toEqual({
    source: 1, x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1,
    hidden: false, deleted: false, surface: {},
  });
  expect(part.surface).not.toBe(defaultPart(1).surface);
});

test("稀疏编辑与边界值往返保留，读写时都需要对应的原件信息", () => {
  const edits = { ...original, parts: {
    1: { ...defaultPart(1), deleted: true },
    65: { ...defaultPart(1), x: -4, y: 4, rx: 180, rz: -180, sx: 0.05, sy: 5, sz: 1.5,
      surface: { color: "#Ff01a0", roughness: 0, metalness: 1 } },
  } };
  const text = serializeProject(source, edits, camera, 0, sources);
  expect(parseProject(text, source, 0, sources).edits).toEqual(edits);
  expect(() => parseProject(text, source, 0)).toThrow("invalid_3d_project");
  expect(() => serializeProject(source, edits, camera, 0)).toThrow("invalid_3d_project");
});

test("只接受规范的编号和完整的零件记录，材质遵循全局规则", () => {
  const part = defaultPart(0);
  const invalid: unknown[] = [null, [], 0, { 0: null }, { 0: [] }, { 0: { source: 0 } }];
  for (const key of ["", "00", "-0", "-1", "0.0", "1e0", " 0", "constructor", "__proto__"]) {
    invalid.push({ [key]: part });
  }
  for (const patch of [
    { extra: true }, { hidden: 0 }, { deleted: "false" }, { surface: null }, { surface: [] },
    { x: -4.01 }, { y: 4.01 }, { z: "1" }, { rx: -181 }, { ry: 181 }, { rz: NaN },
    { sx: 0.049 }, { sy: 5.01 }, { sz: Infinity }, { surface: { color: "#abc" } },
    { surface: { roughness: -0.1 } }, { surface: { metalness: 1.1 } }, { surface: { map: "file" } },
  ]) invalid.push({ 0: { ...part, ...patch } });
  for (const parts of invalid) {
    expect(validParts(parts as PartEdits, sources)).toBe(false);
    const text = JSON.stringify({ ...JSON.parse(legacy), edits: { ...original, parts } });
    expect(() => parseProject(text, source, 0, sources)).toThrow("invalid_3d_project");
  }
});

test("原件编号固定，副本只能引用原件，删除副本应移除键", () => {
  expect(validParts({ 0: defaultPart(1) }, sources)).toBe(false);
  for (const id of [-1, 0.5, 2]) expect(validParts({ 3: defaultPart(id) }, sources)).toBe(false);
  const parts: PartEdits = {};
  for (let id = 2; id < 66; id++) parts[id] = defaultPart(0);
  expect(validParts(parts, sources)).toBe(true);
  parts[2].deleted = true;
  expect(validParts(parts, sources)).toBe(false);
  delete parts[2];
  expect(validParts(parts, sources)).toBe(true);
  expect(validParts({ ...parts, 66: defaultPart(0) }, sources)).toBe(false);
});

test("未编辑原件或已删除原件的可见副本都能保留场景", () => {
  const hidden = { ...defaultPart(0), hidden: true };
  const deleted = { ...defaultPart(1), deleted: true };
  expect(validParts({}, sources)).toBe(true);
  expect(validParts({ 0: hidden }, sources)).toBe(true);
  expect(validParts({ 0: hidden, 1: deleted }, sources)).toBe(false);
  expect(validParts({ 0: hidden, 1: deleted, 2: hidden }, sources)).toBe(false);
  expect(validParts({ 0: hidden, 1: deleted, 2: defaultPart(1) }, sources)).toBe(true);
});

test("512 条编辑上限独立于 2048 个绘制实例上限", () => {
  const many = Array(2048).fill(small);
  const parts: PartEdits = {};
  for (let i = 0; i < 512; i++) parts[i] = defaultPart(i);
  expect(validParts(parts, many)).toBe(true);
  expect(validParts({ ...parts, 512: defaultPart(512) }, many)).toBe(false);
  expect(validParts({ 2048: defaultPart(0) }, many)).toBe(false);
  expect(validParts({ 2048: defaultPart(0) }, many.slice(1))).toBe(true);
});

test("顶点和三角形预算计入未编辑原件、已删除原件及隐藏副本，原件编辑不重复计费", () => {
  const parts = { 1: { ...defaultPart(1), deleted: true }, 2: { ...defaultPart(1), hidden: true } };
  const large = { vertices: 999_999, triangles: 999_999 };
  const rest = { vertices: 2, triangles: 2 };
  expect(validParts(parts, [rest, large])).toBe(true);
  for (const key of ["vertices", "triangles"]) {
    const over = [{ ...rest, [key]: 3 }, large];
    expect(validParts(parts, over)).toBe(false);
    expect(() => serializeProject(source, { ...original, parts }, camera, 0, over)).toThrow("invalid_3d_project");
    expect(validParts(parts, [{ ...rest, [key]: -1 }, large])).toBe(false);
  }
});
