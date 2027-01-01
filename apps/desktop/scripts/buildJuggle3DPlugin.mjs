import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { parseArgs } from "node:util";
import { buildWorkshopArchive } from "./buildWorkshopPlugin.mjs";
import { juggle3DPluginId, juggle3DVersion } from "../electron/juggle3DDeclaration.mjs";

const root = fileURLToPath(new URL("../../app/src/react-app/domains/three-d/", import.meta.url));
const shared = ["react", "react/jsx-runtime", "@tanstack/react-query", "@/components/ui/button", "@/components/ui/dialog",
  "@/components/ui/popover", "@/components/ui/sonner", "@/app/lib/jugglework-server", "@/lib/utils", "@/i18n",
  "../session/files/use-workspace-tree", "../session/session-surface-visibility"];

// Build only utilities used by the extension, against the host's theme tokens.
// No reset or theme overrides: the host continues to own light/dark mode.
async function workshopStyles(inputs) {
  const app = createRequire(new URL("../../app/package.json", import.meta.url));
  const { compile } = app("tailwindcss");
  const { Scanner } = createRequire(app.resolve("@tailwindcss/vite"))("@tailwindcss/oxide");
  const scanner = new Scanner({ sources: [] });
  const sources = inputs.filter(name => !name.startsWith("../") && name.endsWith(".tsx"));
  const candidates = scanner.scanFiles(await Promise.all(sources.map(async name => ({
    content: await readFile(join(root, name), "utf8"), extension: "tsx",
  }))));
  const css = await readFile(join(root, "../../../app/index.css"), "utf8");
  const theme = css.match(/@theme inline \{[^}]*\}/)?.[0];
  const dark = css.match(/@custom-variant dark [^;]+;/)?.[0];
  if (!theme || !dark || !candidates.length) throw Error(`Missing workshop theme (${!!theme}, ${!!dark}) or sources (${sources.length}, ${candidates.length})`);
  const defaults = await readFile(app.resolve("tailwindcss/theme.css"), "utf8");
  const compiler = await compile(`@media reference {${defaults}}\n${theme}\n${dark}\n@layer utilities { @tailwind utilities; }`);
  return compiler.build(candidates);
}

function compile(entry, external = []) {
  const output = buildSync({ absWorkingDir: root, entryPoints: [entry], write: false, bundle: true, metafile: true,
    platform: "browser", target: "es2022", format: external.length ? "cjs" : "esm", external,
    jsx: "automatic", minify: true, legalComments: "inline", define: { "process.env.NODE_ENV": '"production"' } });
  const inputs = Object.keys(output.metafile.inputs);
  for (const file of inputs) {
    if (file.startsWith("../") && !file.includes("/node_modules/") && !/^\.\.\/\.\.\/\.\.\/i18n\/locales\/(en|zh)\.ts$/.test(file)) {
      throw Error(`Unexpected host source in plugin: ${file}`);
    }
  }
  return { code: output.outputFiles[0].text, inputs };
}

export async function buildJuggle3DPluginArchive(version = juggle3DVersion) {
  const { code, inputs } = compile("plugin-entry.ts", shared);
  // The ABI supplies React and host UI singletons, not Node's require or a filesystem path.
  const studio = `export const abi=1,version=${JSON.stringify(version)};
export const styles=${JSON.stringify(await workshopStyles(inputs))};
export function activate(shared,createParser,workshopServices){
  const module={exports:{}},exports=module.exports;
  function require(id){if(!Object.hasOwn(shared,id))throw Error('Missing Juggle3D host binding: '+id);return shared[id]}
  ${code}
  return module.exports;
}`;
  return buildWorkshopArchive(juggle3DPluginId, version, studio, compile("local-model.worker.ts").code,
    ["directory:list", "game:assets", "media:model3d"]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { out, version } } = parseArgs({ options: { out: { type: "string" }, version: { type: "string" } } });
  if (!out) throw new Error("Required: --out <new package.zip>");
  await writeFile(out, await buildJuggle3DPluginArchive(version), { flag: "wx", mode: 0o600 });
}
