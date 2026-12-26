import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const { BaseWindow, WebContentsView, session } = createRequire(import.meta.url)("electron");
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Hosts a verified, in-memory static UI. Preview guests receive no preload or IPC. */
export function createDesktopPluginHost() {
  const instances = new Map();

  function close(id) { instances.get(id)?.dispose(); }
  function closeAll() { for (const instance of instances.values()) instance.dispose(); }

  async function open({ id, title, owner, assets, assertCurrent, show = true, guestBridge, embeddedBounds, embeddedRadius = 0 }) {
    assertCurrent();
    close(id);
    const nonce = randomUUID();
    const origin = `https://${nonce}.desktop-plugin.invalid`;
    // Standalone ephemeral partition; the host does not use the app's cookies or storage.
    const isolated = session.fromPartition(`desktop-plugin-${nonce}`, { cache: false });
    let live = true;
    const resource = (url, method) => {
      if (!live || method !== "GET" || !url.startsWith(`${origin}/`)) return undefined;
      return assets.get(url.slice(origin.length));
    };
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.setDisplayMediaRequestHandler((_request, reply) => reply({}));
    isolated.on("will-download", event => event.preventDefault());
    isolated.webRequest.onBeforeRequest((details, reply) => reply({ cancel: !resource(details.url, details.method) }));
    isolated.protocol.handle("https", request => {
      const asset = resource(request.url, request.method);
      return asset ? new Response(asset.body, { headers: {
        "Content-Type": asset.contentType, "Content-Security-Policy": policy,
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      } }) : new Response(null, { status: 404 });
    });

    const embedded = embeddedBounds !== undefined;
    const window = embedded ? owner : new BaseWindow({ title, parent: owner, width: 960, height: 660, minWidth: 480, minHeight: 400,
      show: false, autoHideMenuBar: true });
    const view = new WebContentsView({ webPreferences: { ...(guestBridge ? { preload: guestBridge.preload } : {}), session: isolated, sandbox: true, contextIsolation: true,
      nodeIntegration: false, webviewTag: false, devTools: false, disableDialogs: true, spellcheck: false } });
    const contents = view.webContents;
    const ownerContents = owner.webContents;
    let closeBridge;
    const dispose = () => {
      if (!live) return;
      live = false;
      closeBridge?.();
      instances.delete(id);
      assets.clear();
      ownerContents.removeListener("did-start-navigation", ownerNavigation);
      ownerContents.removeListener("did-navigate-in-page", ownerInPage);
      ownerContents.removeListener("render-process-gone", dispose);
      ownerContents.removeListener("destroyed", dispose);
      window.removeListener("closed", dispose);
      window.removeListener("resize", resize);
      if (!window.isDestroyed()) window.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close();
      if (!embedded && !window.isDestroyed()) window.destroy();
      isolated.protocol.unhandle("https");
      void isolated.clearStorageData().catch(() => {});
    };
    const ownerNavigation = (details, _url, _inPlace, isMainFrame) => {
      if (details.isMainFrame ?? isMainFrame) dispose();
    };
    const ownerInPage = (details, _url, isMainFrame) => { if (details.isMainFrame ?? isMainFrame) dispose(); };
    let requestedBounds = embeddedBounds;
    const resize = () => {
      const { width, height } = window.getContentBounds();
      if (!embedded) return view.setBounds({ x: 0, y: 0, width, height });
      const valid = requestedBounds && ["x", "y", "width", "height"].every(key =>
        Number.isSafeInteger(requestedBounds[key]) && requestedBounds[key] >= 0);
      if (!valid) throw new Error("DESKTOP_PLUGIN_INVALID_BOUNDS");
      const x = Math.min(requestedBounds.x, width);
      const y = Math.min(requestedBounds.y, height);
      const bounds = { x, y, width: Math.min(requestedBounds.width, width - x), height: Math.min(requestedBounds.height, height - y) };
      view.setBounds(bounds);
      if (embeddedRadius) view.setBorderRadius(Math.min(embeddedRadius, Math.floor(Math.min(bounds.width, bounds.height) / 2)));
      view.setVisible(show && bounds.width > 0 && bounds.height > 0);
    };
    const instance = { window, contents, dispose, ...(embedded ? { setBounds(bounds) {
      if (!live) return;
      assertCurrent();
      const previous = requestedBounds;
      requestedBounds = bounds;
      try { resize(); } catch (error) { requestedBounds = previous; throw error; }
    } } : {}) };
    instances.set(id, instance);
    try {
      const entryUrl = `${origin}/index.html`;
      if (guestBridge) closeBridge = guestBridge.bind({ contents, entryUrl });
      ownerContents.on("did-start-navigation", ownerNavigation);
      ownerContents.on("did-navigate-in-page", ownerInPage);
      ownerContents.once("render-process-gone", dispose);
      ownerContents.once("destroyed", dispose);
      window.once("closed", dispose);
      contents.once("render-process-gone", dispose);
      contents.once("destroyed", dispose);
      contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      for (const event of ["will-navigate", "will-frame-navigate", "will-redirect", "will-attach-webview"]) {
        contents.on(event, navigation => navigation.preventDefault());
      }
      window.contentView.addChildView(view);
      window.on("resize", resize);
      resize();
      await contents.loadURL(entryUrl);
      assertCurrent();
      if (!live) throw new Error("DESKTOP_PLUGIN_CLOSED");
      if (show && !embedded) { window.show(); contents.focus(); }
      return instance;
    } catch (error) {
      dispose();
      throw error;
    }
  }

  return { open, close, closeAll };
}
