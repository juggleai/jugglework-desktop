const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("__JUGGLEWORK_ELECTRON__", {
  invokeDesktop(command, ...args) {
    if (command !== "juggleworkServerInfo" || args.length !== 0) throw new Error("Only fixture server info is available");
    return ipcRenderer.invoke("fixture:session-read-server-info");
  },
});
