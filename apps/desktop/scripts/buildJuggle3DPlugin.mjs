import { writeFile } from "node:fs/promises";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildWorkshopArchive } from "./buildWorkshopPlugin.mjs";
import { compileWorkshopModule, compileWorkshopStudio } from "./compileWorkshopStudio.mjs";
import { juggle3DPluginId, juggle3DVersion } from "../electron/juggle3DDeclaration.mjs";

const root = fileURLToPath(new URL("../../app/src/react-app/domains/three-d/", import.meta.url));
const shared = ["react", "react/jsx-runtime", "@tanstack/react-query", "@/components/ui/button", "@/components/ui/dialog",
  "@/components/ui/popover", "@/components/ui/sonner", "@/app/lib/jugglework-server", "@/lib/utils", "@/i18n",
  "../session/files/use-workspace-tree", "../session/session-surface-visibility"];

export async function buildJuggle3DPluginArchive(version = juggle3DVersion) {
  const studio = await compileWorkshopStudio({ root, name: "Juggle3D", version, shared, allowLocales: true });
  const parser = compileWorkshopModule(root, "local-model.worker.ts", [], true);
  return buildWorkshopArchive(juggle3DPluginId, version, studio, parser.code,
    ["directory:list", "game:assets", "media:model3d"]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { out, version } } = parseArgs({ options: { out: { type: "string" }, version: { type: "string" } } });
  if (!out) throw new Error("Required: --out <new package.zip>");
  await writeFile(out, await buildJuggle3DPluginArchive(version), { flag: "wx", mode: 0o600 });
}
