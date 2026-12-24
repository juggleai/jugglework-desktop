import { expect, test } from "bun:test";
import { createSourceSnapshot, sourceSnapshotLimits, verifySourceSnapshot } from "./snapshot.js";

const entry = () => ({ path: "index.html", bytes: Buffer.from("<script src='js/main.js'></script>\r\n") });
const file = (path: string) => ({ path, bytes: Uint8Array.of(42) });

test("snapshot identity is order independent and original bytes are preserved", () => {
  const source = entry();
  const expected = [...source.bytes];
  const script = file("js/main.js");
  const result = createSourceSnapshot([script, source]);
  expect(createSourceSnapshot([source, script]).manifest).toEqual(result.manifest);
  source.bytes.fill(0);
  expect([...result.files[0]!.bytes]).toEqual(expected);
  expect(verifySourceSnapshot(result.manifest, result.files).manifest).toEqual(result.manifest);
});

test("rejects unsafe paths and portable layout conflicts in either order", () => {
  for (const path of ["/a.js", "../a.js", "a//b.js", "a\\b.js", "C:a.js", "a%2fb.js", "a.", "aux.js", "x/LPT1.css", "a.js\n"]) {
    expect(() => createSourceSnapshot([entry(), file(path)])).toThrow("Invalid source path");
  }
  for (const [a, b] of [["src/a.js", "Src/b.js"], ["x", "x/y.js"], ["x.js", "X.js"], ["x", "x"]] as const) {
    expect(() => createSourceSnapshot([entry(), file(a), file(b)])).toThrow("Conflicting source path");
    expect(() => createSourceSnapshot([entry(), file(b), file(a)])).toThrow("Conflicting source path");
  }
});

test("requires an exact nonempty entry and bounds file count and byte sizes", () => {
  expect(() => createSourceSnapshot([file("Index.html")])).toThrow("index.html");
  expect(() => createSourceSnapshot([{ path: "index.html", bytes: new Uint8Array() }])).toThrow("index.html");
  expect(() => createSourceSnapshot(Array.from({ length: sourceSnapshotLimits.files + 1 }, () => entry()))).toThrow("file count");
  const full = new Uint8Array(sourceSnapshotLimits.fileBytes);
  expect(() => createSourceSnapshot([entry(), { path: "large.js", bytes: new Uint8Array(full.length + 1) }])).toThrow("file size");
  expect(() => createSourceSnapshot([entry(), ...Array.from({ length: 4 }, (_, i) => ({ path: `file-${i}.js`, bytes: full }))])).toThrow("too large");
});

test("rejects byte and manifest tampering, and verification returns detached copies", () => {
  const result = createSourceSnapshot([entry()]);
  const verified = verifySourceSnapshot(result.manifest, result.files);
  expect(() => verifySourceSnapshot({ ...result.manifest, files: [{ ...result.manifest.files[0]!, size: 1 }] }, result.files)).toThrow("manifest mismatch");
  result.files[0]!.bytes[0] = 0;
  expect(() => verifySourceSnapshot(result.manifest, result.files)).toThrow("manifest mismatch");
  expect(verifySourceSnapshot(verified.manifest, verified.files).manifest.id).toBe(result.manifest.id);
});
