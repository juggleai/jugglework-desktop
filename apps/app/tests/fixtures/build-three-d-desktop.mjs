import { build } from "vite";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { pluginBoundary } from "../../vite-plugin-boundary.ts";

// Compile the production components and theme, not the app bootstrap or user config.
export function buildDesktopFixture(outDir, devSample = false) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  return build({ root, configFile: false, envFile: false, envDir: false, publicDir: false, base: "./",
    define: devSample ? { "import.meta.env.DEV": "true" } : {},
    logLevel: "error", plugins: [pluginBoundary(), tailwind()], resolve: { alias: { "@": `${root}src` } },
    build: { target: "esnext", outDir, emptyOutDir: false, minify: false,
      rollupOptions: { input: `${root}tests/fixtures/three-d-desktop.html` } },
  });
}
