import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import manifest from "./third-party/web-assets.json";

type Files = Map<string, Buffer>;
export const ARIMO_PATH = "Arimo/Arimo-Regular.woff2";
const oldFont = /LiberationSans-Regular\.woff2|(?:\biconfont[-.][^\s"'()]*|at\.alicdn\.com\/(?:t\/)?font_4376445)/i;
const isFont = (path: string) => /\.(?:woff2?|ttf|otf|eot|ttc)$/i.test(path);
const inlineFont = /data:(?:font\/[^;,\s]+|application\/(?:font-[^;,\s]+|x-font[^;,\s]*|vnd\.ms-fontobject));base64,[a-z0-9+/]{20}/i;
const retiredFontDigests = new Set(manifest.retiredFontSha256);
const retiredWasmDigests = new Set(Object.values(manifest.excalidraw.retiredWasmSha256));
const fontSubsetCode = /subset-(?:worker|shared)\.chunk|woff2(?:Enc|Dec)|hb_subset_or_fail|WORKER_(?:URL_NOT_DEFINED|IN_THE_MAIN_CHUNK)/;
const fontSubsetInput = /^(?:(?:dev|prod)\/subset-(?:worker|shared)\.chunk|prod\/chunk-EIO257PC|dev\/chunk-OKSO7T74)\.js$/;
export const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function requireMatch(ok: boolean, label: string): asserts ok {
  if (!ok) throw new Error(`Web distribution asset mismatch (${label}); review apps/app/third-party/README.md`);
}

function checkedFile(path: string, digest: string) {
  const bytes = readFileSync(path);
  requireMatch(sha256(bytes) === digest, path);
  return bytes;
}

export function readArimo(appRoot: string) {
  return checkedFile(join(appRoot, "third-party/Arimo-Regular.woff2"), manifest.arimoSha256);
}

// Inserted only into the two verified npm chunks. The build checks every font
// URL in those chunks against the same inventory it emits. Keep the upstream
// character filter and face order, but do not transform the selected file.
const embedLocalFont = `async toCSS(characters) {
  if (!this.getUnicodeRangeRegex().test(characters)) return;
  const [url] = this.urls;
  const base = new URL(window.EXCALIDRAW_ASSET_PATH);
  const page = new URL(document.baseURI);
  if (!(url instanceof URL) || this.urls.length !== 1 ||
      base.protocol !== page.protocol || base.origin !== page.origin || base.host !== page.host ||
      !["file:", "http:", "https:"].includes(base.protocol) ||
      !base.pathname.endsWith("/whiteboard-assets/") || !url.href.startsWith(base.href) ||
      !/^fonts\\/[\\w-]+\\/[\\w.-]+\\.woff2$/.test(url.href.slice(base.href.length))) {
    throw new Error("SVG export requires a bundled WOFF2 face");
  }
  const response = await fetch(url, {cache: "force-cache", redirect: "error", mode: "same-origin"});
  if (!response.ok) throw new Error(\`Could not read bundled font: \${url.pathname}\`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "wOF2") throw new Error("Invalid bundled WOFF2 face");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  const {family, unicodeRange, style, weight} = this.fontFace;
  return \`@font-face { font-family: \${family}; src: url(data:font/woff2;base64,\${btoa(binary)}) format("woff2"); unicode-range: \${unicodeRange}; font-style: \${style}; font-weight: \${weight}; }\`;
}
`;

export function verifyExcalidrawFontReferences(path: string, code: string, fonts: ReadonlyMap<string, Buffer>) {
  const references = new Set([...code.matchAll(/"\.\/fonts\/([^"\n]+\.woff2)"/g)].map((match) => match[1]));
  // Assistant is CSS-only in this version. Every face reachable from SVG is
  // otherwise covered, including the patched legacy alias and CJK shards.
  const expected = [...fonts.keys()].filter((name) => !name.startsWith("Assistant/")).sort();
  requireMatch([...references].sort().join("\n") === expected.join("\n"), `unreviewed Excalidraw font URLs in ${path}`);
}

export function patchExcalidrawFonts(path: string, code: string) {
  requireMatch(!fontSubsetInput.test(path), `retired font-subsetting module ${path}`);
  const digest = manifest.excalidraw.fontChunks[path as keyof typeof manifest.excalidraw.fontChunks];
  if (!digest) {
    requireMatch(!oldFont.test(code) && !fontSubsetCode.test(code), `unexpected retired font code in Excalidraw ${path}`);
    return null;
  }
  requireMatch(sha256(code) === digest, path);
  const dev = path.startsWith("dev/");
  const fallback = dev
    ? "urls.push(new URL(assetUrl, _ExcalidrawFontFace.ASSETS_FALLBACK_URL));"
    : "r.push(new URL(n,jn.ASSETS_FALLBACK_URL)),";
  // Preserve the ID, name, registration and line metrics. FontFace and SVG
  // export both use the replacement URI; the old bytes never enter Rollup.
  // Strip the old dev source map URL: its sourcesContent still has the URI.
  const rewrites: Array<[string | RegExp, string]> = [
    ["./fonts/Liberation/LiberationSans-Regular.woff2", `./fonts/${ARIMO_PATH}`],
    [fallback, ""],
    [dev ? /^__publicField\(_ExcalidrawFontFace, "ASSETS_FALLBACK_URL".*\n/m : /P\(jn,"ASSETS_FALLBACK_URL",`[^;]+?`\);/, ""],
    // These blocks are private to font subsetting in the pinned chunks.
    [dev ? /\/\/ workers\.ts\n[\s\S]+?(?=\/\/ fonts\/ExcalidrawFontFace\.ts)/ : /var fa=class\{constructor\(t\)[\s\S]+?(?=var jn=class jn)/, ""],
    [dev ? /var WorkerUrlNotDefinedError = class[\s\S]+?(?=var ExcalidrawError = class)/ : /zn=class extends Error\{constructor\(n="Worker URL is not defined!"[\s\S]+?(?=Br=class extends Error)/, ""],
    [dev ? /toCSS\(characters\) \{[\s\S]+?(?=getUnicodeRangeRegex\(\) \{)/ : /toCSS\(t\)\{[\s\S]+?(?=getUnicodeRangeRegex\(\)\{)/, embedLocalFont],
    // A missing font must fail SVG export, not silently produce a partial SVG.
    [dev ? /          try \{\n(?=            const characters = _Fonts\.getCharacters)[\s\S]+?          \} catch \(error\) \{\n[\s\S]+?          \}\n/ : /try\{let c=ne\.getCharacters\(n,o\),l=await d\.toCSS\(c\);return l\?\[r\*1e4\+s,l\]:void 0\}catch\(c\)\{console\.error\(`Couldn't transform font-face[\s\S]+?`,c\)\}/,
      dev ? "          const css = await fontFace.toCSS(_Fonts.getCharacters(charsPerFamily, family));\n          if (css) return [familyIndex * 1e4 + fontFaceIndex, css];\n"
        : "let css=await d.toCSS(ne.getCharacters(n,o));if(css)return[r*1e4+s,css];"],
  ];
  if (dev) rewrites.push([/^\/\/ fonts\/Liberation\/LiberationSans-Regular\.woff2\n/m, ""], [/^\/\/# sourceMappingURL=.*$/m, ""]);
  for (const [from, to] of rewrites) {
    requireMatch(code.split(from).length === 2, `expected one font rewrite in ${path}: ${from}`);
    code = code.replace(from, () => to);
  }
  requireMatch(!oldFont.test(code) && !fontSubsetCode.test(code) && !code.includes("ASSETS_FALLBACK_URL"), `font rewrite incomplete: ${path}`);
  return code;
}

function readFontGroup(dir: string, [count, digest]: readonly (string | number)[], select?: RegExp): Files {
  const names = readdirSync(dir).filter((name) => !select || select.test(name)).sort();
  const fonts = new Map(names.map((name) => [name, readFileSync(join(dir, name))]));
  const inventory = [...fonts].map(([name, bytes]) => `${name}\t${sha256(bytes)}\n`).join("");
  requireMatch(fonts.size === count && sha256(inventory) === digest, dir);
  return fonts;
}

function checkVersion(path: string, expected: string) {
  requireMatch(JSON.parse(readFileSync(path, "utf8")).version === expected, `${path}: expected ${expected}`);
}

export function collectWebDistributionAssets(appRoot: string, fontsDir: string) {
  const thirdParty = join(appRoot, "third-party");
  const require = createRequire(join(appRoot, "package.json"));
  const notices: Files = new Map();
  const whiteboardFonts: Files = new Map();
  const webFonts: Files = new Map();
  const families = Object.entries(manifest.whiteboardFonts);
  const familyNames = readdirSync(fontsDir).sort();
  requireMatch(familyNames.join("\n") === families.map(([name]) => name).sort().join("\n"), fontsDir);
  checkVersion(join(fontsDir, "../../../package.json"), manifest.excalidraw.version);
  for (const [family, fingerprint] of families) {
    for (const [name, bytes] of readFontGroup(join(fontsDir, family), fingerprint)) {
      if (family === "Liberation") continue; // verify the excluded upstream input, never emit it
      whiteboardFonts.set(`${family}/${name}`, bytes);
      if (family === "Assistant") webFonts.set(name, bytes);
    }
  }
  whiteboardFonts.set(ARIMO_PATH, readArimo(appRoot));

  for (const [name, digest] of Object.entries(manifest.noticeSha256)) {
    notices.set(name, checkedFile(join(thirdParty, name), digest));
  }
  notices.set("Excalidraw-MIT.txt", checkedFile(join(thirdParty, "Excalidraw-MIT.txt"), manifest.excalidraw.licenseSha256));
  for (const [name, entry] of Object.entries(manifest.fontsource)) {
    const pkg = `@fontsource-variable/${name}`;
    checkVersion(require.resolve(`${pkg}/package.json`), entry.version);
    const license = require.resolve(`${pkg}/LICENSE`);
    notices.set(`${name}-OFL-1.1.txt`, checkedFile(license, entry.licenseSha256));
    for (const [file, bytes] of readFontGroup(join(dirname(license), "files"), entry.fonts, /-wght-normal\.woff2$/)) {
      webFonts.set(file, bytes);
    }
  }

  const lucideJson = require.resolve("lucide-react/package.json");
  checkVersion(lucideJson, manifest.lucide.version);
  notices.set("lucide-LICENSE.txt", checkedFile(join(dirname(lucideJson), "LICENSE"), manifest.lucide.licenseSha256));
  return { whiteboardFonts, webFonts, notices };
}

type BundleItem = { fileName: string } & ({ type: "asset"; source: string | Uint8Array } | { type: "chunk"; code: string });

export function verifyBundledWebFonts(expected: Files, bundle: Iterable<BundleItem>) {
  const unaccounted = new Map(expected);
  for (const item of bundle) {
    const text = item.type === "chunk" ? item.code : typeof item.source === "string" ? item.source : undefined;
    if (text) {
      requireMatch(!inlineFont.test(text), `unreviewed inline font: ${item.fileName}`);
      requireMatch(!oldFont.test(text), `retired font reference: ${item.fileName}`);
      for (const match of text.matchAll(/(?<![a-z\d+/=])AGFzbQ[a-z\d+/=]{50,}/gi)) {
        requireMatch(!retiredWasmDigests.has(sha256(Buffer.from(match[0], "base64"))), `retired whiteboard WASM: ${item.fileName}`);
      }
    }
    requireMatch(!fontSubsetCode.test(item.fileName) && (!text || !fontSubsetCode.test(text)), `retired font-subsetting code: ${item.fileName}`);
    if (item.type !== "asset") continue;
    requireMatch(!retiredFontDigests.has(sha256(item.source)), `retired font bytes: ${item.fileName}`);
    requireMatch(!retiredWasmDigests.has(sha256(item.source)), `retired whiteboard WASM: ${item.fileName}`);
    if (!isFont(item.fileName)) continue;
    const match = [...unaccounted].find(([name, bytes]) => {
      const extension = name.slice(name.lastIndexOf("."));
      const actual = basename(item.fileName);
      return (actual === name || (actual.startsWith(`${name.slice(0, -extension.length)}-`) && actual.endsWith(extension)))
        && typeof item.source !== "string" && bytes.equals(item.source);
    });
    requireMatch(!!match, `unreviewed output font: ${item.fileName}`);
    if (match) unaccounted.delete(match[0]);
  }
  requireMatch(unaccounted.size === 0, `missing output fonts: ${[...unaccounted.keys()].join(", ")}`);
}
