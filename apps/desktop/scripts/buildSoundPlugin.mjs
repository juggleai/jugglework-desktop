import { writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { soundGrants, soundPluginId, soundVersion } from "../electron/juggle3DDeclaration.mjs";
import { buildWorkshopArchive } from "./buildWorkshopPlugin.mjs";
import { compileWorkshopStudio } from "./compileWorkshopStudio.mjs";

const root = fileURLToPath(new URL("../../app/src/react-app/domains/sound/", import.meta.url));
// The host scopes dialog/popover portals. Icons are bundled from lucide-react.
const shared = ["react", "react/jsx-runtime", "@/components/ui/button", "@/components/ui/dialog", "@/components/ui/popover", "@/i18n"];

export async function buildSoundPluginArchive(version = soundVersion) {
  if (version !== soundVersion) throw Error("Unsupported Sound workshop version");
  const studio = await compileWorkshopStudio({ root, name: "Sound", version, shared, scanTS: true });
  // ABI 1 requires parser.mjs even though Sound has no worker.
  return buildWorkshopArchive(soundPluginId, version, studio, undefined, [...soundGrants]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { out, version } } = parseArgs({ options: { out: { type: "string" }, version: { type: "string" } } });
  if (!out) throw Error("Required: --out <new package.zip>");
  await writeFile(out, await buildSoundPluginArchive(version), { flag: "wx", mode: 0o600 });
}
