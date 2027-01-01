import { createGameAssetImport } from "./game-asset-import.mjs";
import { isWorkshopId, isWorkshopVersion } from "./juggle3DDeclaration.mjs";
import { requireInstalledJuggleGameService } from "./juggleGamePlugin.mjs";

// Only the trusted main frame may request a target. Neither a path nor a service
// endpoint crosses the bridge. Recheck the same binding for list, inspect and write.
export function createGameAssetHost({ assertHost, trusted, blocked, requireGame,
  workshopAllowed, readWorkspaces, runtimeManager, resolveInstalledService }) {
  function checkFrame(event) {
    assertHost(event);
    if (blocked() || !trusted(event.senderFrame.url)) throw new Error("GAME_UNAUTHORIZED");
  }

  async function authorize({ event, id, version }) {
    checkFrame(event);
    if (await workshopAllowed(id, version, "game:assets") !== true) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
    await requireGame();
    checkFrame(event);
    return true;
  }

  function resolve(item) {
    if (!item || item.workspaceType !== "local" || item.projectType !== "game" || !item.gameProjectId ||
        item.hidden || item.fileAssistantManaged) return;
    const game = runtimeManager.gameWorkspace(item.id);
    if (!game || game.path !== item.path || game.gameProjectId !== item.gameProjectId || game.fileAssistantManaged ||
        runtimeManager.localGameTarget(game.path)?.id !== item.id) return;
    return game;
  }

  const bridge = createGameAssetImport({ authorize, resolveInstalledService,
    resolveGame: async (id, { event }) => {
      const items = await readWorkspaces();
      checkFrame(event);
      return resolve(items.find(item => item.id === id));
    },
  });
  async function handle(event, id, version, input) {
    try {
      checkFrame(event);
      if (!isWorkshopId(id) || !isWorkshopVersion(version)) throw new Error("GAME_INPUT_INVALID");
      const context = Object.freeze({ event, id, version });
      if (input?.kind === "targets") {
        if (Object.getPrototypeOf(input) !== Object.prototype || !Object.hasOwn(input, "kind") ||
            Reflect.ownKeys(input).length !== 1) throw new Error("GAME_INPUT_INVALID");
        await authorize(context);
        await requireInstalledJuggleGameService(resolveInstalledService);
        const items = await readWorkspaces();
        await authorize(context);
        const targets = items.flatMap(item => {
          const game = resolve(item);
          return game ? [{ workspaceId: game.id, projectId: game.gameProjectId, name: game.name || item.name }] : [];
        });
        return { ok: true, targets };
      }
      return { ok: true, ...await bridge.request(context, input) };
    } catch (error) {
      const code = error?.code || error?.message;
      return { ok: false, code: /^(GAME_|DESKTOP_PLUGIN_)[A-Z_]{1,60}$/.test(code) ? code : "GAME_IMPORT_FAILED" };
    }
  }
  return { handle, drain: bridge.drain };
}
