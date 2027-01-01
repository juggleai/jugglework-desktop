// Lexically bound by the plugin's activate() wrapper, not a global IPC handle.
declare const workshopServices: { gameAssets?: (input: unknown) => Promise<unknown> } | undefined;

export function getGameService() {
  return typeof workshopServices === "undefined" ? undefined : workshopServices?.gameAssets;
}
