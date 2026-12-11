import { bindProductSessionIpc, type ProductSessionIpcInvoke } from "./product-session-ipc";

export type MainWindowSessionIpc = {
  invoke: ProductSessionIpcInvoke;
  onRevoked(listener: () => void): () => void;
};

declare global {
  interface Window {
    __JUGGLEWORK_V2_MAIN_WINDOW__?: MainWindowSessionIpc;
  }
}

type Selection = { kind: "legacy" | "blocked" } | { kind: "product"; bridge: MainWindowSessionIpc };

export function readMainWindowSessionIpc(): Selection {
  if (typeof window === "undefined" || !("__JUGGLEWORK_V2_MAIN_WINDOW__" in window)) return { kind: "legacy" };
  try {
    const bridge = window.__JUGGLEWORK_V2_MAIN_WINDOW__;
    if (typeof bridge?.invoke === "function" && typeof bridge.onRevoked === "function") return { kind: "product", bridge };
  } catch {
    // A present but unusable preload is still a candidate window.
  }
  return { kind: "blocked" };
}

// A revocation observed for this preload stays final even if the route remounts.
const revokedBridges = new WeakSet<MainWindowSessionIpc>();

export function connectMainWindowSessionIpc(bridge: MainWindowSessionIpc) {
  const controller = new AbortController();
  let unsubscribe: (() => void) | undefined;
  if (revokedBridges.has(bridge)) controller.abort();
  else {
    try {
      unsubscribe = bridge.onRevoked(() => {
        revokedBridges.add(bridge);
        controller.abort();
      });
      if (typeof unsubscribe !== "function") controller.abort();
    } catch {
      controller.abort();
    }
  }

  return {
    ...bindProductSessionIpc({ hostSignal: controller.signal, invoke: (operation, args) => bridge.invoke(operation, args) }),
    dispose() {
      controller.abort();
      const release = unsubscribe;
      unsubscribe = undefined;
      try {
        if (typeof release === "function") release();
      } catch {
        // The binding is already aborted even if preload cleanup fails.
      }
    },
  };
}
