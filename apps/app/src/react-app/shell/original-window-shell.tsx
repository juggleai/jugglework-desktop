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
  initialize(selection.kind !== "legacy");
  if (selection.kind === "legacy") return (await loadLegacy()).createLegacyWindowShell();
  return (await loadProduct()).createProductWorkspaceShell(selection.kind === "product" ? selection.bridge : null);
}
