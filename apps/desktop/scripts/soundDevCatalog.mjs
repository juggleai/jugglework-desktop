import { soundPluginId as id, soundVersion as version } from "../electron/juggle3DDeclaration.mjs";
import { buildSoundPluginArchive } from "./buildSoundPlugin.mjs";
import { createWorkshopDevCatalog } from "./workshopDevCatalog.mjs";

export async function createSoundDevCatalog(userData, target, storage) {
  return createWorkshopDevCatalog(userData, target, storage, {
    id, version, label: "声音工作台", name: "JuggleSound", archive: await buildSoundPluginArchive(),
    grants: ["media:audio", "voice:enroll"],
  });
}
