import { create } from "zustand";
import type { JuggleGameInitialized } from "@jugglework/types/desktop-ipc";

type Workspace = { id: string; workspaceType?: string; projectType?: string; gameProjectId?: string; hidden?: boolean | null };

// Only explicit chat creation queues a bind. The workshop also emits session.created
// and owns its own binding, so never infer a new chat from SSE or tab selection.
export const usePendingGameBindings = create<JuggleGameInitialized[]>(() => []);

export function queueGameBinding(workspace: Workspace | null | undefined, sessionId: string) {
  if (workspace?.workspaceType !== "local" || workspace.hidden || workspace.projectType !== "game") return;
  const gameProjectId = workspace.gameProjectId?.trim();
  if (!gameProjectId || !sessionId) return;
  const workspaceId = workspace.id;
  usePendingGameBindings.setState(pending => pending.some(item => item.workspaceId === workspaceId && item.sessionId === sessionId)
    ? pending : [...pending, { workspaceId, gameProjectId, sessionId }], true);
}

export function finishGameBinding({ workspaceId, gameProjectId, sessionId }: JuggleGameInitialized) {
  usePendingGameBindings.setState(pending => pending.filter(item => item.workspaceId !== workspaceId ||
    item.gameProjectId !== gameProjectId || item.sessionId !== sessionId), true);
}

export function listenForGameInitialization<T extends Workspace>(update: (apply: (items: T[]) => T[]) => void) {
  return window.__JUGGLEWORK_ELECTRON__?.onGameInitialized?.(event => {
    const { workspaceId, gameProjectId, sessionId } = event;
    if (!workspaceId || !gameProjectId?.trim() || !sessionId) return;
    finishGameBinding(event);
    // Publication already succeeded. A full route refresh can activate a different
    // workspace and reset the session list; patch only the published metadata.
    update(items => items.map(item => item.id === workspaceId && item.workspaceType === "local" && !item.hidden
      ? { ...item, projectType: "game", gameProjectId } : item));
  });
}
