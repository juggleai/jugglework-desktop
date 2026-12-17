import path from "node:path";
import { fileURLToPath } from "node:url";

export function macosMainWindowVibrancy(dark) {
  return dark ? "under-window" : "sidebar";
}

export function macosMainWindowAppearance(dark) {
  return {
    backgroundColor: "#00000001",
    titleBarStyle: "hiddenInset",
    vibrancy: macosMainWindowVibrancy(dark),
    visualEffectState: "active",
  };
}

export function mainWindowIndexPath(app, resourcesPath = process.resourcesPath) {
  return app.isPackaged ? path.join(resourcesPath, "app-dist", "index.html")
    : fileURLToPath(new URL("../../app/dist/index.html", import.meta.url));
}

// Both hosts use the original window, including its regular ESM preload. The
// acceptance host narrows its web preferences and never installs legacy owners.
export function createMainBrowserWindow(BrowserWindow,
  /** @type {{title: string, appearance: object, icon?: Electron.NativeImage, webPreferences?: Electron.WebPreferences}} */
  { title, appearance, icon, webPreferences }) {
  return new BrowserWindow({
    width: 1180,
    height: 820,
    // Keep the responsive shell usable at the narrowest supported layout.
    minWidth: 480,
    minHeight: 600,
    title,
    show: false,
    ...(process.platform === "win32" ? { skipTaskbar: true } : {}),
    ...appearance,
    ...(icon && !icon.isEmpty() ? { icon } : {}),
    webPreferences: {
      // The renderer owns session dispatch + event streams; keep it running
      // while hidden/minimized so background tasks are not interrupted.
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
      preload: fileURLToPath(new URL("./preload.mjs", import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // Electron's regular ESM preload requires this.
      plugins: true, // Chromium PDF viewer for artifact panels.
      ...webPreferences,
    },
  });
}
