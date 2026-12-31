import "../../electron/preload.mjs";
import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("offline", {
  sample: () => ipcRenderer.invoke("p1:sample"),
  decode: samples => ipcRenderer.invoke("p1:decode", samples),
  ended: id => ipcRenderer.send("p1:ended", id),
});
