const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("p0", {
  on: callback => ipcRenderer.on("p0:event", (_, msg) => callback(msg)),
  send: (kind, id, data) => ipcRenderer.send("p0:action", { kind, id, data }),
});
