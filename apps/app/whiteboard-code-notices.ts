import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { requireMatch, sha256 } from "./web-distribution-assets";
import manifest from "./third-party/web-assets.json";

type Chunk = {
  type: "chunk";
  fileName: string;
  imports: readonly string[];
  dynamicImports: readonly string[];
  modules: Record<string, { renderedLength: number }>;
};

export const WHITEBOARD_NPM_NOTICES = "whiteboard-npm-notices.txt";
const packagePath = /\/\.pnpm\/[^/]+\/node_modules\/((?:@[^/]+\/)?[^/]+)(?=\/|$)/;
// Match the shipped notice names, not maintenance scripts such as license-update.mjs.
const noticeName = /^(?:licen[cs]e(?:-mit)?|copying|notice|copyright(?:notice)?)(?:\.txt|\.md)?$/i;

export function collectWhiteboardCodeNotices(bundle: Iterable<Chunk | { type: "asset" }>) {
  const chunks = new Map<string, Chunk>();
  for (const item of bundle) if (item.type === "chunk") chunks.set(item.fileName, item);
  const entry = [...chunks.keys()].filter((name) => /^assets\/whiteboard-[^/]+\.js$/.test(name));
  requireMatch(entry.length === 1, "expected whiteboard entry");
  const pending = [...entry];
  const visited = new Set<string>();
  const rendered = new Set<string>();
  const roots = new Set<string>();
  while (pending.length) {
    const name = pending.pop()!;
    if (visited.has(name)) continue;
    const chunk = chunks.get(name);
    requireMatch(!!chunk, `unresolved whiteboard chunk ${name}`);
    visited.add(name);
    pending.push(...chunk.imports, ...chunk.dynamicImports);
    for (const [module, info] of Object.entries(chunk.modules)) {
      if (!info.renderedLength) continue;
      const id = module.replace(/^\0/, "").split("?")[0].split(sep).join("/");
      rendered.add(id);
      const match = packagePath.exec(id);
      if (match) roots.add(id.slice(0, match.index + match[0].length));
      else requireMatch(!id.includes("/node_modules/"), `untracked whiteboard npm module ${id}`);
    }
  }

  const packages = new Map<string, Map<string, Buffer>>();
  const rows = (id: string, files: Map<string, Buffer>) =>
    [...files].map(([name, bytes]) => `${id}\t${name}\t${sha256(bytes)}\n`).join("");
  for (const root of roots) {
    const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const id = `${name}@${version}`;
    for (const [file, digest] of Object.entries(manifest.whiteboardNpm.embeddedInputs[id as keyof typeof manifest.whiteboardNpm.embeddedInputs] ?? {})) {
      const path = `${root}/${file}`;
      requireMatch(rendered.has(path) && sha256(readFileSync(path)) === digest, `whiteboard embedded input changed: ${id}/${file}`);
    }
    const files = new Map<string, Buffer>();
    for (const file of readdirSync(root, { withFileTypes: true }).filter((item) => item.isFile()).map((item) => item.name).sort()) {
      if (noticeName.test(file)) files.set(file, readFileSync(join(root, file)));
    }
    const existing = packages.get(id);
    requireMatch(!existing || rows(id, existing) === rows(id, files), `inconsistent whiteboard notices for ${id}`);
    packages.set(id, files);
  }

  const ids = [...packages.keys()].sort();
  const inventory = ids.map((id) => rows(id, packages.get(id)!)).join("");
  const expected = manifest.whiteboardNpm;
  requireMatch(sha256(ids.join("\n") + "\n") === expected.packageVersionsSha256,
    "whiteboard npm package graph changed; review the production license inventory");
  requireMatch(sha256(inventory) === expected.rootNoticesSha256,
    "whiteboard npm root notices changed; review the production license inventory");

  const text: Uint8Array[] = [Buffer.from([
    "JuggleWork — whiteboard npm package notices", "",
    `Unmodified root notice texts from npm (${ids.length} package/version pairs in the whiteboard graph).`,
    "For supplemental attributions, including packages without root notices, see NOTICE.txt.",
    "This is not an inventory of all renderer code.", "", "",
  ].join("\n"))];
  for (const id of ids) {
    for (const [name, bytes] of packages.get(id)!) {
      text.push(Buffer.from(`=== ${id} / ${name} ===\n`), bytes, Buffer.from("\n\n"));
    }
  }
  return Buffer.concat(text);
}
