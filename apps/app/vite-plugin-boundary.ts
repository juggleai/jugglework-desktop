import type { Plugin } from "vite";

// Check the complete Rollup graph, including dynamic imports. Keeping a lazy
// chunk in app-dist would still ship the feature to every desktop installation.
export function pluginBoundary(): Plugin {
  return {
    name: "exclude-downloaded-workshops",
    apply: "build",
    generateBundle(_, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of Object.keys(output.modules)) {
          const file = id.replaceAll("\\", "/").split("?")[0];
          if (file.includes("/node_modules/three/") || file.includes("/domains/three-d/")) {
            this.error(`Downloaded plugin implementation in ${output.fileName}: ${id}`);
          }
        }
      }
    },
  };
}
