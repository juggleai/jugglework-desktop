import { build } from "esbuild";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const src = path.resolve(desktop, "../../modules/openGame");
const dest = path.join(desktop, "resources/openGame");
await mkdir(path.dirname(dest), { recursive: true });
const stage = await mkdtemp(path.join(path.dirname(dest), ".openGame-build-"));
try {
  await build({ entryPoints: [path.join(src, "service.mjs")], outfile: path.join(stage, "service.mjs"),
    bundle: true, format: "esm", platform: "node", target: "node22" });
  for (const name of ["templates", "LICENSE", "NOTICE.txt"]) {
    await cp(path.join(src, name), path.join(stage, name), { recursive: true });
  }
  const files = {};
  for (const entry of await readdir(stage, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(stage, file).split(path.sep).join("/")] = createHash("sha256").update(await readFile(file)).digest("hex");
  }
  await writeFile(path.join(stage, "manifest.json"), JSON.stringify({ version: 1, files }, null, 2));
  // Only replace the generated directory after the full bundle has been built.
  await rm(dest, { recursive: true, force: true });
  await rename(stage, dest);
} finally {
  await rm(stage, { recursive: true, force: true });
}
