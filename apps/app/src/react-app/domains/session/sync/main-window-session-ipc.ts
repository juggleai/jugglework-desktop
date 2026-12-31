import { bindProductSessionIpc } from "./product-session-ipc";
import { dualMainWindowBridge, type MainWindowSessionIpc } from "@/app/lib/main-window-bridge";
export { readMainWindowSessionIpc, type MainWindowSessionIpc } from "@/app/lib/main-window-bridge";

// Standalone revocation is terminal. A dual preload can be explicitly activated
// again after Den revalidation; the old binding still aborts permanently.
const revokedBridges = new WeakSet<MainWindowSessionIpc>();

export function connectMainWindowSessionIpc(bridge: MainWindowSessionIpc) {
  const controller = new AbortController();
  let unsubscribe: (() => void) | undefined;
  if (revokedBridges.has(bridge)) controller.abort();
  else {
    try {
      unsubscribe = bridge.onRevoked(() => {
        if (dualMainWindowBridge() !== bridge) revokedBridges.add(bridge);
        controller.abort();
      });
      if (typeof unsubscribe !== "function") controller.abort();
    } catch {
      controller.abort();
    }
  }

  const ipc = bindProductSessionIpc({ hostSignal: controller.signal, invoke: (operation, args) => bridge.invoke(operation, args) });
  return {
    ...ipc, cloudAction: bridge.activate ? ipc.cloudAction : undefined,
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
