const { contextBridge, ipcRenderer } = require("electron");

// Narrow bridge for the annotation canvas and toolbar pages only.
contextBridge.exposeInMainWorld("__JUGGLEWORK_ANNOTATION__", {
  init: () => ipcRenderer.invoke("jugglework:annotation:init"),
  onState(callback) {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("jugglework:annotation:state", listener);
    return () => ipcRenderer.removeListener("jugglework:annotation:state", listener);
  },
  onAction(callback) {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("jugglework:annotation:action", listener);
    return () => ipcRenderer.removeListener("jugglework:annotation:action", listener);
  },
  command: (command) => ipcRenderer.send("jugglework:annotation:command", command),
  history: (history) => ipcRenderer.send("jugglework:annotation:history", history),
  scene: (scene) => ipcRenderer.send("jugglework:annotation:scene", scene),
  // Collaborative mode: the main window sends the authoritative scene; the
  // canvas ACKs each revision once drawn and reports finished local operations.
  onCollabScene(callback) {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("jugglework:annotation:collab-scene", listener);
    return () => ipcRenderer.removeListener("jugglework:annotation:collab-scene", listener);
  },
  collabAck: (revision) => ipcRenderer.send("jugglework:annotation:collab-ack", { revision }),
  // The canvas is now listening for scenes; the main process sends the one still waiting.
  collabReady: () => ipcRenderer.send("jugglework:annotation:collab-ready"),
  collabOp: (op) => ipcRenderer.send("jugglework:annotation:collab-op", op),
});
