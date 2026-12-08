import { build } from "vite";
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";

const [outDir, graphPath] = process.argv.slice(2);
await build({
  build: graphPath ? { outDir, emptyOutDir: true } : { outDir, emptyOutDir: true, rollupOptions: {
    input: { distributionFixture: resolve("tests/fixtures/renderer-distribution.html") },
  } },
  plugins: graphPath ? [{ name: "distribution-dependency-evidence", generateBundle(_options, bundle) {
    const graph = {};
    for (const item of Object.values(bundle)) {
      if (item.type !== "chunk") continue;
      graph[item.fileName] = {
        imports: [...item.imports, ...item.dynamicImports],
        modules: Object.entries(item.modules).filter(([, mod]) => mod.renderedLength > 0).map(([id]) => id),
      };
    }
    writeFileSync(graphPath, JSON.stringify(graph, null, 2));
  } }] : [],
});
