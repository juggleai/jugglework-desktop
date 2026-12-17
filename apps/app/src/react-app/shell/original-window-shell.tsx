import type { ReactNode } from "react";
import { readMainWindowSessionIpc, type MainWindowSessionIpc } from "../domains/session/sync/main-window-session-ipc";

// Select before importing either shell: legacy imports and bootstrap may
// register host listeners even before their React providers mount.
export async function selectOriginalWindowShell({ initialize, loadLegacy, loadProduct }: {
  initialize: (product: boolean) => void;
  loadLegacy: () => Promise<{ createLegacyWindowShell: () => Promise<ReactNode> }>;
  loadProduct: () => Promise<{ createProductWorkspaceShell: (bridge: MainWindowSessionIpc | null) => ReactNode }>;
}) {
  const selection = readMainWindowSessionIpc();
  const appRoot = selection.kind !== "product" && selection.kind !== "blocked";
  initialize(!appRoot);
  if (appRoot) return (await loadLegacy()).createLegacyWindowShell();
  return (await loadProduct()).createProductWorkspaceShell(selection.kind === "product" ? selection.bridge : null);
}
