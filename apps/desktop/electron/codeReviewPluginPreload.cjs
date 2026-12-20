const { contextBridge, ipcRenderer } = require("electron");

// This preload is only for the isolated, verified full-workbench renderer.
contextBridge.exposeInMainWorld("juggleworkCodeReview", Object.freeze({
  version: 1,
  request: input => ipcRenderer.invoke("jugglework:code-review-workbench:v1", JSON.stringify(input)),
}));
