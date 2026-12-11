import { v2MainWindowBind, v2MainWindowRevoked, v2MainWindowSession } from "./v2-main-window-channels.mjs";

export function exposeV2MainWindowBridge({ ipcRenderer, contextBridge }) {
  if (ipcRenderer.sendSync(v2MainWindowBind) !== true) return;

  let revoked = false;
  const listeners = new Set();
  const notify = (callback) => { try { callback(); } catch { /* A consumer cannot block revocation. */ } };
  ipcRenderer.once(v2MainWindowRevoked, () => {
    revoked = true;
    const pending = [...listeners];
    listeners.clear();
    for (const callback of pending) notify(callback);
  });
  contextBridge.exposeInMainWorld("__JUGGLEWORK_V2_MAIN_WINDOW__", {
    async invoke(operation, args) {
      if (revoked) throw new Error("v2 main-window IPC lease revoked");
      const result = await ipcRenderer.invoke(v2MainWindowSession, operation, args);
      if (revoked) throw new Error("v2 main-window IPC lease revoked");
      return result;
    },
    onRevoked(callback) {
      if (typeof callback !== "function") throw new TypeError("Expected a revocation callback");
      if (revoked) {
        notify(callback);
        return () => {};
      }
      const subscription = () => callback();
      listeners.add(subscription);
      return () => { listeners.delete(subscription); };
    },
  });
}
