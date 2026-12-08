import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { excalidrawFontsDir } from "../vite-whiteboard-assets";
import { ARIMO_PATH, collectWebDistributionAssets, patchExcalidrawFonts, verifyBundledWebFonts, verifyExcalidrawFontReferences } from "../web-distribution-assets";
import { collectWhiteboardCodeNotices } from "../whiteboard-code-notices";
import manifest from "../third-party/web-assets.json";

const appRoot = join(import.meta.dir, "..");
const fonts = excalidrawFontsDir(appRoot);

test("collects locked local licenses and accounts for renderer font copies", () => {
  const distribution = collectWebDistributionAssets(appRoot, fonts);
  expect(distribution.whiteboardFonts.size).toBe(234);
  expect(distribution.webFonts.size).toBe(15);
  expect(distribution.whiteboardFonts.has(ARIMO_PATH)).toBe(true);
  expect([...distribution.whiteboardFonts.keys()].some((name) => name.startsWith("Liberation/"))).toBe(false);
  expect([...distribution.notices.keys()].sort()).toEqual([
    "ComicShanns-MIT.txt", "Excalidraw-MIT.txt", "NOTICE.txt", "OFL-1.1.txt",
    "Radix-Primitives-MIT.txt", "fastdom-MIT.txt", "geist-OFL-1.1.txt", "ibm-plex-sans-OFL-1.1.txt", "lucide-LICENSE.txt",
    "react-remove-scroll-bar-MIT.txt", "whiteboard-embedded-notices.txt",
  ]);
  expect(distribution.notices.get("Excalidraw-MIT.txt")?.toString()).toContain("Copyright (c) 2020 Excalidraw");
  expect(distribution.notices.get("ComicShanns-MIT.txt")?.toString()).toContain("Copyright (c) 2024 Kyle Beechly");
});

test("rejects a whiteboard graph with unresolved or unreviewed dependencies", () => {
  const chunk = (fileName: string, dynamicImports: string[] = []) => ({
    type: "chunk" as const, fileName, imports: [], dynamicImports, modules: {},
  });
  const entry = "assets/whiteboard-test.js";
  expect(() => collectWhiteboardCodeNotices([chunk(entry, ["assets/missing.js"])]))
    .toThrow(/unresolved whiteboard chunk/);
  expect(() => collectWhiteboardCodeNotices([chunk(entry)]))
    .toThrow(/npm package graph changed/);
});

test("rejects the retired font even as a renamed non-font asset", () => {
  const source = readFileSync(join(fonts, "Liberation/LiberationSans-Regular.woff2"));
  expect(() => verifyBundledWebFonts(new Map(), [{ type: "asset", fileName: "assets/blob.bin", source }])).toThrow(/retired font bytes/);
  expect(() => verifyBundledWebFonts(new Map(), [{ type: "chunk", fileName: "assets/blob.js", code: '"https://at.alicdn.com/t/font_4376445_test.woff"' }])).toThrow(/retired font reference/);
});

test("rejects a missing or altered local license", () => {
  const fixture = mkdtempSync(join(tmpdir(), "jw-distribution-"));
  try {
    cpSync(join(appRoot, "third-party"), join(fixture, "third-party"), { recursive: true });
    const ofl = join(fixture, "third-party", "OFL-1.1.txt");
    rmSync(ofl);
    expect(() => collectWebDistributionAssets(fixture, fonts)).toThrow(/ENOENT.*OFL-1\.1\.txt/);
    writeFileSync(ofl, "SIL OPEN FONT LICENSE Version 1.1\n");
    expect(() => collectWebDistributionAssets(fixture, fonts)).toThrow(/mismatch.*OFL-1\.1\.txt/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("both pinned variants retain verified local faces and family 9, without subsetting code", () => {
  const { whiteboardFonts } = collectWebDistributionAssets(appRoot, fonts);
  for (const path of Object.keys(manifest.excalidraw.fontChunks)) {
    const original = readFileSync(join(fonts, "../..", path), "utf8");
    const result = patchExcalidrawFonts(path, original)!;
    expect(result).toContain(`./fonts/${ARIMO_PATH}`);
    expect(result).toMatch(/"Liberation Sans":\s*9\b/);
    expect(result).not.toMatch(/LiberationSans-Regular\.woff2|ASSETS_FALLBACK_URL|sourceMappingURL|subset-\w+\.chunk|WorkerPool|new Worker\(/);
    expect(() => verifyExcalidrawFontReferences(path, result, whiteboardFonts)).not.toThrow();
    expect(() => verifyExcalidrawFontReferences(path, result.replace(ARIMO_PATH, "Other/unknown.woff2"), whiteboardFonts)).toThrow(/unreviewed Excalidraw font URLs/);
    expect(() => patchExcalidrawFonts(path, `${original}\n`)).toThrow(/mismatch/);
  }
});

test("rejects both inherited WASM payloads whether emitted as bytes or in new JS", () => {
  const path = "prod/chunk-EIO257PC.js";
  const original = readFileSync(join(fonts, "../..", path), "utf8");
  expect(() => patchExcalidrawFonts(path, original)).toThrow(/retired font-subsetting module/);
  const payloads = [...original.matchAll(/AGFzbQ[a-zA-Z0-9+/=]{50,}/g)].map(([payload]) => payload);
  expect(payloads).toHaveLength(2);
  for (const payload of payloads) {
    expect(() => verifyBundledWebFonts(new Map(), [{ type: "chunk", fileName: "assets/renamed.js", code: `export default '${payload}'` }]))
      .toThrow(/retired whiteboard WASM/);
    expect(() => verifyBundledWebFonts(new Map(), [{ type: "asset", fileName: "assets/renamed.bin", source: Buffer.from(payload, "base64") }]))
      .toThrow(/retired whiteboard WASM/);
  }
});

test("rejects unknown, changed, missing or newly inlined renderer fonts", () => {
  const source = Buffer.from([1, 2, 3]);
  const expected = new Map([["sample.woff2", source]]);
  const bundled = { type: "asset" as const, fileName: "assets/sample-ViteHash.woff2", source };
  expect(() => verifyBundledWebFonts(expected, [bundled])).not.toThrow();
  expect(() => verifyBundledWebFonts(expected, [bundled, { ...bundled, fileName: "assets/unknown.ttf" }]))
    .toThrow(/unreviewed output font/);
  expect(() => verifyBundledWebFonts(expected, [{ ...bundled, source: Buffer.from([1, 2, 4]) }]))
    .toThrow(/unreviewed output font/);
  expect(() => verifyBundledWebFonts(expected, [])).toThrow(/missing output fonts/);
  expect(() => verifyBundledWebFonts(expected, [bundled, {
    type: "chunk", fileName: "assets/sample.js", code: '"data:font/woff2;base64,d09GMgABAAAAAAEAAAAAAAAA"',
  }])).toThrow(/unreviewed inline font/);
});
