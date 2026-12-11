const { contextBridge, ipcRenderer } = require("electron");

if (process.isMainFrame) {
  const invoke = (action) => ipcRenderer.invoke("jugglework:isolated-session-read", action);
  contextBridge.exposeInMainWorld("__JUGGLEWORK_ISOLATED_SESSION_READ__", {
    target: () => invoke("target"),
    capability: () => invoke("capability"),
    snapshot: () => invoke("snapshot"),
    ready: () => invoke("ready"),
    failed: () => invoke("failed"),
  });
}
