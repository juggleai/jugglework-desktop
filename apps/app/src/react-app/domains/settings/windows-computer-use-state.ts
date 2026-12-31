import { createContext, useEffect, useSyncExternalStore } from "react";

export const ComputerUseHeaderContext = createContext(false);

type DesktopStatus = { enabled: boolean; available: boolean; blocked: boolean };
type DesktopRequest = { action: "desktop-status" } | { action: "desktop-toggle"; enabled: boolean };

export function isWindowsComputerUse(entry: { id?: string }) {
  return entry.id === "computer-use" && typeof window !== "undefined" && window.__JUGGLEWORK_ELECTRON__?.meta?.platform === "windows";
}

let snapshot: { status?: DesktopStatus; busy: boolean; failed: boolean } = { busy: false, failed: false };
const listeners = new Set<() => void>();
export function desktopEnabled() {
  return snapshot.status?.enabled === true && !snapshot.status.blocked;
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(next: typeof snapshot) {
  snapshot = next;
  listeners.forEach(listener => listener());
}

async function request(request: DesktopRequest) {
  const desktop = window.__JUGGLEWORK_ELECTRON__;
  if (desktop?.meta?.platform !== "windows" || snapshot.busy) return;
  publish({ ...snapshot, busy: true, failed: false });
  try {
    const send = desktop.invokeDesktop as unknown as (name: "windowsComputerUse", request: DesktopRequest) => Promise<DesktopStatus>;
    const status = await send("windowsComputerUse", request);
    if (typeof status?.enabled !== "boolean" || typeof status.available !== "boolean" || typeof status.blocked !== "boolean") {
      throw new Error("Invalid desktop status");
    }
    publish({ status, busy: false, failed: false });
    if(request.action==='desktop-toggle')window.dispatchEvent?.(new CustomEvent('jugglework:computer-use-changed',{detail:status.enabled}));
  } catch {
    publish({ busy: false, failed: true });
  }
}

export function useWindowsComputerUseStatus(active: boolean) {
  const state = useSyncExternalStore(subscribe, () => snapshot);
  useEffect(() => {
    if (!active) return;
    const refresh = () => void request({ action: "desktop-status" });
    refresh();
    window.addEventListener?.("focus", refresh);
    return () => window.removeEventListener?.("focus", refresh);
  }, [active]);
  return state;
}

export function toggleDesktop(enabled: boolean) {
  if (!snapshot.status || snapshot.status.blocked || snapshot.status.enabled === enabled) return;
  return request({ action: "desktop-toggle", enabled });
}
