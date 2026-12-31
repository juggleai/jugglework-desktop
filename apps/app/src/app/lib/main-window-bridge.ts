import type { ProductSessionIpcInvoke } from "../../react-app/domains/session/sync/product-session-ipc";

export type MainWindowSessionIpc = {
  fence?(): Promise<void>;
  signOut?(): Promise<void>;
  preferredModel?(organizationId: string): Promise<{ providerID: string; modelID: string } | null>;
  activate?(selection: { organizationId: string; providerRowId: string; modelId: string }): Promise<void>;
  invoke: ProductSessionIpcInvoke;
  onRevoked(listener: () => void): () => void;
};

declare global {
  interface Window {
    __JUGGLEWORK_V2_MAIN_WINDOW__?: MainWindowSessionIpc;
  }
}

type Selection = { kind: "legacy" | "blocked" | "dual-blocked" } | { kind: "product" | "dual"; bridge: MainWindowSessionIpc };

function ordinaryElectronWindow() {
  try {
    return !!window.__JUGGLEWORK_ELECTRON__ && "invokeDesktop" in window.__JUGGLEWORK_ELECTRON__ &&
      typeof window.__JUGGLEWORK_ELECTRON__.invokeDesktop === "function" &&
      new URLSearchParams(window.location?.search).get("file-context") !== "1";
  } catch {
    return false;
  }
}

export function readMainWindowSessionIpc(): Selection {
  if (typeof window === "undefined" || !("__JUGGLEWORK_V2_MAIN_WINDOW__" in window)) return { kind: "legacy" };
  try {
    const bridge = window.__JUGGLEWORK_V2_MAIN_WINDOW__;
    if (typeof bridge?.invoke === "function" && typeof bridge.onRevoked === "function") {
      return { kind: ordinaryElectronWindow() ? "dual" : "product", bridge };
    }
  } catch {
    // A present but unusable preload is still a candidate window.
  }
  return { kind: ordinaryElectronWindow() ? "dual-blocked" : "blocked" };
}

export function dualMainWindowBridge() {
  const selection = readMainWindowSessionIpc();
  return selection.kind === "dual" ? selection.bridge : null;
}
