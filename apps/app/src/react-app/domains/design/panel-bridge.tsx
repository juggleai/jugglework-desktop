/** @jsxImportSource react */
import { useCallback, useMemo } from "react";
import { GLOBAL_VOICE_SIDE_PANEL_KEY, useUiStateStore } from "../../shell/ui-state-store";
import {
  type DesignPanelTab, useActivePanelTab, usePanelTabStore, useSessionPanelState,
} from "../session/panel/panel-tab-store";
import { useCloseTab } from "../session/panel/use-side-panel-tabs";
import {create} from 'zustand';

type Preview = () => Promise<boolean>;
const usePreviews=create<Record<string,Preview>>(()=>({}));
export function registerPreview(key:string,preview:Preview){
  usePreviews.setState({[key]:preview});
  return ()=>{
    if(usePreviews.getState()[key]!==preview)return;
    const next={...usePreviews.getState()};delete next[key];usePreviews.setState(next,true);
  };
}
export function useDesignPreview(workspace?:string|null,session?:string|null){
  return usePreviews(state=>state[JSON.stringify([workspace,session])]);
}

// The tab owns the container, not the panel slot (which remounts on fullscreen).
function createHostGetter() {
  let node: HTMLElement | null = null;
  return () => {
    if (!node && typeof document !== "undefined") {
      node = document.createElement("div");
      node.className = "relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden";
    }
    return node;
  };
}

export function DesignPanelHost({ tab }: { tab: DesignPanelTab }) {
  const mount = useCallback((slot: HTMLDivElement | null) => {
    const node = tab.getHost();
    if (!slot || !node) return;
    slot.appendChild(node);
    return () => {
      if (node.parentNode === slot) node.remove();
    };
  }, [tab.getHost]);
  return <div ref={mount} className="min-h-0 min-w-0 flex-1 overflow-hidden" />;
}

function findDesign(session: string, workspace: string, id: string) {
  return usePanelTabStore.getState().sessions[session]?.tabs.find((tab): tab is DesignPanelTab =>
    tab.type === "design" && tab.workspaceId === workspace && tab.designId === id);
}

/** Render one keyed portal per open UUID, including inactive tabs. */
export function useDesignPanel(session: string, workspace: string) {
  const { tabs: allTabs } = useSessionPanelState(session);
  const active = useActivePanelTab(session, workspace);
  const visible = useUiStateStore(({ sidePanelState }) =>
    sidePanelState[session] === "panel" && sidePanelState[GLOBAL_VOICE_SIDE_PANEL_KEY] !== "voice");
  const activeId = visible && active?.type === "design" ? active.designId : null;
  const tabs = useMemo(() => allTabs.flatMap(tab =>
    tab.type === "design" && tab.workspaceId === workspace ? [tab.designId] : []), [allTabs, workspace]);
  const closeTab = useCloseTab();

  const open = useCallback((id: string, title: string) => {
    if (!session || !workspace || !id) return;
    const existing = findDesign(session, workspace, id);
    usePanelTabStore.getState().openTab(session, {
      id: `design:${JSON.stringify([workspace, id])}`, type: "design", label: title.trim() || id,
      designId: id, workspaceId: workspace, getHost: existing?.getHost ?? createHostGetter(),
    });
    const { setSidePanelState } = useUiStateStore.getState();
    setSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, null);
    setSidePanelState(session, "panel");
  }, [session, workspace]);

  const close = useCallback((id: string) => {
    const tab = findDesign(session, workspace, id);
    if (!tab) return;
    closeTab(session, tab);
    const remaining = usePanelTabStore.getState().sessions[session]?.tabs;
    const ui = useUiStateStore.getState();
    if (!remaining?.length && ui.sidePanelState[session] === "panel") ui.setSidePanelState(session, null);
  }, [session, workspace, closeTab]);

  const host = useCallback((id: string): HTMLElement | null =>
    findDesign(session, workspace, id)?.getHost() ?? null, [session, workspace]);
  return { open, close, activeId, tabs, host, launcher:active?.type==='launcher',hasOtherTab: visible && !!active && active.type !== 'design' };
}
