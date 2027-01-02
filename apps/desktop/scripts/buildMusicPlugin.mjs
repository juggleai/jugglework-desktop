import { writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { musicPluginId, musicVersion } from "../electron/juggle3DDeclaration.mjs";
import { buildWorkshopArchive } from "./buildWorkshopPlugin.mjs";
import { compileWorkshopStudio } from "./compileWorkshopStudio.mjs";

const root = fileURLToPath(new URL("../../app/src/react-app/domains/music/", import.meta.url));
const shared = ["react", "react/jsx-runtime", "@/components/ui/button", "@/components/ui/dialog", "@/components/ui/popover", "@/i18n"];

export async function buildMusicPluginArchive(version = musicVersion, compile = compileWorkshopStudio) {
  if (version !== musicVersion) throw Error("Unsupported Music workshop version");
  const studio = await compile({ root, name: "Music", version, shared, scanTS: true });
  // ABI 1's empty parser and empty grant list are both supplied by the packager.
  return buildWorkshopArchive(musicPluginId, version, studio);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { out, version } } = parseArgs({ options: { out: { type: "string" }, version: { type: "string" } } });
  if (!out) throw Error("Required: --out <new package.zip>");
  await writeFile(out, await buildMusicPluginArchive(version), { flag: "wx", mode: 0o600 });
}
