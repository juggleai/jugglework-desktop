/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { DesignPanelHost, useDesignPanel } from "../src/react-app/domains/design/panel-bridge";
import { useActivePanelTab, usePanelTabStore } from "../src/react-app/domains/session/panel/panel-tab-store";
import { useUiStateStore } from "../src/react-app/shell/ui-state-store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("design tabs retain portal targets across focus, native selection and fullscreen remount", async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "document");
  const ui = useUiStateStore.getState();
  const store = usePanelTabStore.getState();
  const id = crypto.randomUUID(), other = crypto.randomUUID();
  let panel!: ReturnType<typeof useDesignPanel>;
  let view!: ReactTestRenderer;
  function Probe({ session = "a", workspace = "w", expanded = false }) {
    panel = useDesignPanel(session, workspace);
    const tab = useActivePanelTab(session, workspace);
    return tab?.type === "design" && panel.activeId ? <DesignPanelHost key={String(expanded)} tab={tab} /> : null;
  }
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      createElement: () => ({ parentNode: null, remove() { this.parentNode = null; } }),
    } });
    await act(() => { view = create(<Probe />, { createNodeMock: () => ({
      appendChild(node: { parentNode: unknown }) { node.parentNode = this; },
    }) }); });
    await act(() => panel.open(id, "First"));
    const node = panel.host(id)!;
    const slot = node.parentNode;
    expect(slot).toBeTruthy();
    await act(() => panel.open(other, "Second"));
    expect(node.parentNode).toBeNull();
    await act(() => panel.open(id, "Renamed"));
    expect(panel.tabs).toEqual([id, other]);
    expect(panel.activeId).toBe(id);
    await act(() => view.update(<Probe expanded />));
    expect(panel.host(id)).toBe(node);
    expect(node.parentNode).toBeTruthy();
    expect(node.parentNode).not.toBe(slot);
    const [first, second] = usePanelTabStore.getState().sessions.a.tabs;
    expect(first.label).toBe("Renamed");
    await act(() => store.selectTab("a", second.id));
    expect(panel.activeId).toBe(other);
    await act(() => store.closeTab("a", second.id));
    expect(panel.host(other)).toBeNull();
    expect(panel.activeId).toBe(id);
    await act(() => ui.setSidePanelState("a", null));
    expect(panel.activeId).toBeNull();
    expect(panel.host(id)).toBe(node);
    await act(() => view.update(<Probe workspace="another" />));
    expect(panel.tabs).toEqual([]);
    expect(panel.host(id)).toBeNull();
    await act(() => view.update(<Probe session="b" />));
    await act(() => panel.open(id, "Independent"));
    expect(panel.host(id)).not.toBe(node);
    await act(() => panel.close(id));
    expect(useUiStateStore.getState().sidePanelState.b).toBeNull();
    await act(() => view.update(<Probe />));
    expect(panel.host(id)).toBe(node);
    await act(() => store.clearSession("a"));
    expect(panel.host(id)).toBeNull();
  } finally {
    await act(() => view?.unmount());
    usePanelTabStore.setState(store);
    useUiStateStore.setState(ui);
    if (prior) Object.defineProperty(globalThis, "document", prior);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
