const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("fixtureUrl", ipcRenderer.sendSync("fixture-url"));
contextBridge.exposeInMainWorld("__JUGGLEWORK_ELECTRON__", {
  desktopPluginDevelopment: true,
  desktopPluginCatalog: () => ipcRenderer.invoke("fixture-catalog"),
  workshopModule: (id, version, name) => ipcRenderer.invoke("jugglework:desktop-plugin:workshop-module", id, version, name),
  workshopGameAssets: (id, version, input) => ipcRenderer.invoke("jugglework:workshop:game-assets", id, version, input),
  // App preference initialization requests menu visibility once per renderer.
  invokeDesktop: (command, url, init) => command === "__setApplicationMenuVisible"
    ? Promise.resolve() : ipcRenderer.invoke("fixture-fetch", command, url, init),
});
