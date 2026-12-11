const { contextBridge, ipcRenderer } = require("electron");

if (process.isMainFrame) {
  const read = action => ipcRenderer.invoke("jugglework:isolated-session-read", action);
  contextBridge.exposeInMainWorld("__JUGGLEWORK_ISOLATED_SESSION_READ__", {
    target: () => read("target"), capability: () => read("capability"), snapshot: () => read("snapshot"),
    ready: () => read("ready"), failed: () => read("failed"),
  });
  contextBridge.exposeInMainWorld("__JUGGLEWORK_ISOLATED_SESSION_INPUT__", {
    send: text => ipcRenderer.invoke("jugglework:isolated-session-input", text),
  });
}
