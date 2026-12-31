import { useEffect, useSyncExternalStore } from "react";

import type { DesktopPluginCatalog } from "@/app/lib/desktop";
import { useDesktopRestriction } from "../domains/cloud/desktop-config-provider";

export const VIDEO_WORKSHOP_PLUGIN_ID = "jugglemotion";

const pluginIds = {
  reviews: "code-review",
  "toon-factory": "toon-factory",
  jugglegame: "jugglegame",
  jugglemotion: VIDEO_WORKSHOP_PLUGIN_ID,
} as const;

export function isVerifiedVideoWorkshop(entry: DesktopPluginCatalog["entries"][number]) {
  return entry.id === VIDEO_WORKSHOP_PLUGIN_ID && entry.verifiedInstalled === true;
}

export function isInstalledDesktopPlugin(entry: DesktopPluginCatalog["entries"][number]) {
  if (entry.id === "juggledesign") return entry.verifiedInstalled === true && !!entry.version && entry.installedVersion === entry.version;
  if (entry.id === "hyperframes") return entry.verifiedInstalled === true && Boolean(entry.installedVersion);
  return entry.id === VIDEO_WORKSHOP_PLUGIN_ID ? isVerifiedVideoWorkshop(entry) : Boolean(entry.installedVersion);
}

export function desktopPluginDetailId(id: string) {
  return `desktop-package:${id}`;
}

export type DesktopPluginView = keyof typeof pluginIds;

export function isDesktopPluginView(view: string): view is DesktopPluginView {
  return Object.hasOwn(pluginIds, view);
}

type CatalogSnapshot = { catalog: DesktopPluginCatalog | null; status: "initial" | "ready" | "failed" };
type CatalogBridge = { desktopPluginCatalog(): Promise<DesktopPluginCatalog> };
const initial: CatalogSnapshot = { catalog: null, status: "initial" };
const readInitial = () => initial;
const noopSubscribe = () => () => {};

export function readDesktopPluginBridge() {
  return typeof window === "undefined" ? undefined : window.__JUGGLEWORK_ELECTRON__;
}

function createCatalogStore(bridge: CatalogBridge) {
  let snapshot = initial;
  let pending: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: CatalogSnapshot) => {
    snapshot = next;
    listeners.forEach(listener => listener());
  };

  function refresh() {
    // A post-mutation refresh supersedes any read that started before the mutation.
    const request = Promise.resolve().then(() => bridge.desktopPluginCatalog()).then(catalog => {
      if (pending === request) publish({ catalog, status: "ready" });
    }, () => {
      if (pending === request) publish({ ...snapshot, status: "failed" });
    }).finally(() => {
      if (pending === request) pending = undefined;
    });
    pending = request;
    return request;
  }

  return {
    refresh,
    ensureLoaded: () => {
      if (snapshot.status !== "ready" && !snapshot.catalog && !pending) void refresh();
    },
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const stores = new WeakMap<CatalogBridge, ReturnType<typeof createCatalogStore>>();

function getStore(bridge: CatalogBridge) {
  let store = stores.get(bridge);
  if (!store) {
    store = createCatalogStore(bridge);
    stores.set(bridge, store);
  }
  return store;
}

export function useDesktopPluginCatalog(bridge: ReturnType<typeof readDesktopPluginBridge>) {
  const store = typeof bridge?.desktopPluginCatalog === "function" ? getStore(bridge as CatalogBridge) : undefined;
  const snapshot = useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getSnapshot ?? readInitial, readInitial);
  useEffect(() => { store?.ensureLoaded(); }, [store]);
  return { ...snapshot, refresh: store?.refresh };
}

export function useDesktopPluginAvailability(enabled = true) {
  const bridge = enabled ? readDesktopPluginBridge() : undefined;
  const development = bridge?.desktopPluginDevelopment === true;
  const { catalog, status, refresh } = useDesktopPluginCatalog(bridge);
  const restricted = useDesktopRestriction("allowBuiltInExtensions");
  return {
    development,
    reviewVersion: status === "ready" ? catalog?.entries.find(entry => entry.id === pluginIds.reviews)?.installedVersion : undefined,
    pending: refresh !== undefined && status === "initial",
    allows: (view: DesktopPluginView | "web-clone" | "hyperframes" | "juggledesign") => (
      status === "ready" && (view === "juggledesign"
        ? !restricted && catalog?.entries.some(entry =>
          entry.id === view && isInstalledDesktopPlugin(entry) && entry.enabled !== false) === true
        : view === "jugglemotion"
        ? !restricted && catalog?.entries.some(isVerifiedVideoWorkshop) === true
        : view === "hyperframes" ? !restricted && catalog?.entries.some(entry =>
          (isVerifiedVideoWorkshop(entry) && entry.includesHyperFrames === true) ||
          (entry.id === "hyperframes" && isInstalledDesktopPlugin(entry))) === true
        : view === "web-clone" ? !restricted && catalog?.entries.some(entry => entry.id === view && isInstalledDesktopPlugin(entry)) === true
        : catalog?.configured === true && catalog.entries.some(entry =>
          entry.id === pluginIds[view] && Boolean(entry.installedVersion)))
    ),
  };
}
