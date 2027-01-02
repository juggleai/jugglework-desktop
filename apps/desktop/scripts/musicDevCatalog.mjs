import { musicPluginId as id, musicVersion as version } from "../electron/juggle3DDeclaration.mjs";
import { buildMusicPluginArchive } from "./buildMusicPlugin.mjs";
import { createWorkshopDevCatalog } from "./workshopDevCatalog.mjs";

export async function createMusicDevCatalog(userData, target, storage, compile = undefined) {
  return createWorkshopDevCatalog(userData, target, storage, {
    id, version, label: "音乐工坊", name: "JuggleMusic", archive: await buildMusicPluginArchive(version, compile), grants: [],
  });
}
