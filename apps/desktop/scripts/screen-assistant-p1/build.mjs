import { build } from "../../../app/node_modules/vite/dist/node/index.js";
import { join, resolve } from "node:path";
import { cpSync } from "node:fs";
const root = resolve(import.meta.dirname, "../../../app");
const outDir = resolve(root, "../../tmp/screen-assistant-p1/web");
await build({
  root, configFile: false, base: "./", logLevel: "warn",
  resolve: { alias: { "@": join(root, "src") } },
  build: { outDir, emptyOutDir: true, copyPublicDir: false, minify: false, rollupOptions: { input: join(root, "pet.html") } },
});
cpSync(join(root, "public/pets/juggle"), join(outDir, "pets/juggle"), { recursive: true });
