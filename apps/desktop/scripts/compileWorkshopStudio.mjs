import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { buildSync } from "esbuild";

// Build only utilities used by the extension, against the host's theme tokens.
// No reset or theme overrides: the host continues to own light/dark mode.
async function workshopStyles(root, inputs, scanTS) {
  const app = createRequire(new URL("../../app/package.json", import.meta.url));
  const { compile } = app("tailwindcss");
  const { Scanner } = createRequire(app.resolve("@tailwindcss/vite"))("@tailwindcss/oxide");
  const scanner = new Scanner({ sources: [] });
  const sources = inputs.filter(name => !name.startsWith("../") && (name.endsWith(".tsx") || (scanTS && name.endsWith(".ts"))));
  const candidates = scanner.scanFiles(await Promise.all(sources.map(async name => ({
    content: await readFile(join(root, name), "utf8"), extension: name.endsWith(".tsx") ? "tsx" : "ts",
  }))));
  const css = await readFile(join(root, "../../../app/index.css"), "utf8");
  const theme = css.match(/@theme inline \{[^}]*\}/)?.[0];
  const dark = css.match(/@custom-variant dark [^;]+;/)?.[0];
  if (!theme || !dark || !candidates.length) throw Error(`Missing workshop theme (${!!theme}, ${!!dark}) or sources (${sources.length}, ${candidates.length})`);
  const defaults = await readFile(app.resolve("tailwindcss/theme.css"), "utf8");
  const compiler = await compile(`@media reference {${defaults}}\n${theme}\n${dark}\n@layer utilities { @tailwind utilities; }`);
  return compiler.build(candidates);
}

export function compileWorkshopModule(root, entry, external = [], allowLocales = false) {
  const output = buildSync({ absWorkingDir: root, entryPoints: [entry], write: false, bundle: true, metafile: true,
    platform: "browser", target: "es2022", format: external.length ? "cjs" : "esm", external,
    loader: { ".md": "text" },
    jsx: "automatic", minify: true, legalComments: "inline", define: { "process.env.NODE_ENV": '"production"' } });
  const inputs = Object.keys(output.metafile.inputs);
  for (const file of inputs) {
    // Standalone encrypted persistence utility, bundled separately in each studio.
    if (file === "../workshops/private-history.ts") continue;
    if (file.startsWith("../") && !file.includes("/node_modules/") && !(allowLocales && /^\.\.\/\.\.\/\.\.\/i18n\/locales\/(en|zh)\.ts$/.test(file))) {
      throw Error(`Unexpected host source in plugin: ${file}`);
    }
  }
  return { code: output.outputFiles[0].text, inputs };
}

export async function compileWorkshopStudio({ root, name, version, shared, allowLocales = false, scanTS = false }) {
  const { code, inputs } = compileWorkshopModule(root, "plugin-entry.ts", shared, allowLocales);
  // The ABI supplies React and host UI singletons, not Node's require or a filesystem path.
  return `export const abi=1,version=${JSON.stringify(version)};
export const styles=${JSON.stringify(await workshopStyles(root, inputs, scanTS))};
export function activate(shared,createParser,workshopServices){
  const module={exports:{}},exports=module.exports;
  function require(id){if(!Object.hasOwn(shared,id))throw Error('Missing ${name} host binding: '+id);return shared[id]}
  ${code}
  return module.exports;
}`;
}
