import { workspaceBootstrap, type WorkspaceList } from "@/app/lib/desktop";
import { toast } from "@/components/ui/sonner";
import { workspaceSessionRoute } from "../../../shell/workspace-routes";
import type { HyperFramesProject } from "../panel/hyperframes-result";

type Scope = { workspaceId: string; sessionId: string };
type Bridge = {
  hyperframesChatEnabled?: boolean;
  hyperframesSyncHistory?: (scope: Scope) => Promise<{
    changed: boolean;
    current: Omit<HyperFramesProject, "kind"> | null;
  }>;
};

// Raw snapshots retain reverted turns; live transcripts use AI SDK tool parts.
export function hasHyperFramesTurn(messages?: readonly { parts: readonly unknown[] }[]) {
  return messages?.some(message => message.parts.some(part => {
    if (!part || typeof part !== "object") return false;
    const p = part as Record<string, unknown>;
    return (p.type === "tool" && p.tool === "jugglework_hyperframes_render") ||
      (p.type === "dynamic-tool" && p.toolName === "jugglework_hyperframes_render") ||
      (p.type === "text" && p.synthetic === true && typeof p.text === "string" &&
        p.text.startsWith("[jugglework:hyperframes:v1]"));
  })) ?? false;
}

// Remember only scope IDs, never prompts. Undo can remove the last visible HF turn.
const known = new Set<string>();
let pending = Promise.resolve();

export function prepareHyperFramesHistorySync(workspaceId: string, sessionId: string, hasTurn: () => boolean) {
  if (typeof window === "undefined" || !workspaceId || !sessionId) return;
  const bridge = window.__JUGGLEWORK_ELECTRON__ as Bridge | undefined;
  if (bridge?.hyperframesChatEnabled !== true) return;
  const route = workspaceSessionRoute(workspaceId, sessionId);
  const active = () => window.location.hash.slice(1).split("?")[0].replace(/\/$/, "") === route;
  if (!active() || (!known.has(route) && !hasTurn())) return;

  return () => {
    known.add(route);
    // The host accepts one operation at a time. Keep rapid cursor changes in order.
    pending = pending.then(async () => {
      if (!active()) return;
      const state = await workspaceBootstrap() as WorkspaceList;
      const workspace = state.workspaces.find(item => item.id === workspaceId);
      if (!active() || state.selectedId !== workspaceId || (state.activeId && state.activeId !== workspaceId) ||
        workspace?.workspaceType !== "local" || workspace.hidden || workspace.fileAssistantManaged) return;
      if (!bridge.hyperframesSyncHistory) throw new Error("HyperFrames history unavailable");
      const { changed, current } = await bridge.hyperframesSyncHistory({ workspaceId, sessionId });
      if (changed && active()) {
        window.dispatchEvent(new CustomEvent("hyperframes-history-sync", { detail: { workspaceId, sessionId, current } }));
      }
    }).catch(() => {
      if (active()) toast.error("聊天历史已更新，但 HyperFrames 文件未恢复。");
    });
    return pending;
  };
}
