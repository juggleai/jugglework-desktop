import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const appSource = fileURLToPath(new URL("./src", import.meta.url));
const root = fileURLToPath(new URL("./code-review-workbench/", import.meta.url));

export default defineConfig({
  root,
  base: "./",
  publicDir: false,
  envDir: false,
  plugins: [react(), tailwindcss(), {
    name: "code-review-workbench-descriptor",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "review-plugin.json", source: JSON.stringify({
        kind: "code-review-workbench", bridgeVersion: 2, entry: "index.html",
      }) });
    },
  }],
  envPrefix: "JUGGLEWORK_CODE_REVIEW_BUILD_",
  resolve: { alias: { "@": appSource } },
  build: {
    target: "esnext",
    outDir: fileURLToPath(new URL("../../plugins/code-review/dist-workbench", import.meta.url)),
    emptyOutDir: true,
    // Inline shared navigation logos without widening the signed asset allowlist.
    assetsInlineLimit: (filePath) => /\/(?:assets\/toon|components\/icons\/hyperframes)\.png$/.test(filePath.replaceAll("\\", "/")),
    rollupOptions: { input: fileURLToPath(new URL("./code-review-workbench/index.html", import.meta.url)) },
  },
});
