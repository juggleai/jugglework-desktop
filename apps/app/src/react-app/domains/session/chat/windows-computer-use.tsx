import { useLayoutEffect, useState } from "react";
import { useDesktopRestriction } from "../../cloud/desktop-config-provider";
import { isJuggleWorkExtensionHidden, JUGGLEWORK_EXTENSION_STATE_CHANGED } from "../../settings/extension-state";
import { useSessionSurfaceVisible } from "../session-surface-visibility";
import { ComputerUseCard, type Scope } from "./computer-use-card";

type Props = Scope & { connected: () => Promise<boolean> };

export function WindowsComputerUse(props: Props) {
  const visible = useSessionSurfaceVisible();
  const blocked = useDesktopRestriction("allowBuiltInExtensions");
  const desktop = typeof window !== "undefined" ? window.__JUGGLEWORK_ELECTRON__ : undefined;
  if (!visible || blocked || !props.workspaceId?.trim() || !props.sessionId?.trim() ||
      desktop?.meta?.platform !== "windows" || !desktop.invokeDesktop) return null;
  return <ConnectedCard key={JSON.stringify([props.workspaceId, props.sessionId])} {...props} />;
}

function ConnectedCard({ workspaceId, sessionId, connected }: Props) {
  const [enabled, setEnabled] = useState(false);
  useLayoutEffect(() => {
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    // Windows Computer Use is MCP-backed, not a local toggle. Settings can
    // remove the server without emitting an extension preference event.
    const refresh = async () => {
      const current = ++generation;
      clearTimeout(timer);
      try {
        const active = !isJuggleWorkExtensionHidden("computer-use") && await connected();
        if (generation !== current) return;
        setEnabled(active);
        timer = setTimeout(refresh, 5000);
      } catch {
        if (generation === current) { setEnabled(false); timer = setTimeout(refresh, 5000); }
      }
    };
    const storage = (event: StorageEvent) => {
      if (!event.key || event.key.endsWith(".computer-use")) void refresh();
    };
    window.addEventListener("storage", storage);
    window.addEventListener(JUGGLEWORK_EXTENSION_STATE_CHANGED, refresh);
    void refresh();
    return () => {
      generation++;
      clearTimeout(timer);
      window.removeEventListener("storage", storage);
      window.removeEventListener(JUGGLEWORK_EXTENSION_STATE_CHANGED, refresh);
    };
  }, [connected]);
  return enabled ? <ComputerUseCard workspaceId={workspaceId} sessionId={sessionId} /> : null;
}
