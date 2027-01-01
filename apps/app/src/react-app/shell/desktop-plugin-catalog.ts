import { useEffect, useMemo, useSyncExternalStore } from "react";

import type { DesktopPluginCatalog } from "@/app/lib/desktop";
import { useDesktopRestriction } from "../domains/cloud/desktop-config-provider";
import { canUseLocalSample } from "./workshop-access";

export const VIDEO_WORKSHOP_PLUGIN_ID = "jugglemotion";

type CatalogEntry = DesktopPluginCatalog["entries"][number];

export function isWorkshopId(id: string) {
  return id === "juggle3d" || /^workshop-[a-z][a-z0-9-]{0,47}$/.test(id);
}

// Never let an invalid workshop fall through to the less restrictive preview package rules.
function isSupportedCatalogEntry(entry: CatalogEntry) {
  if (entry.workshop === true) return isWorkshopId(entry.id);
  if (entry.id === "juggle3d") return entry.workshop === undefined; // Older catalogs predate the flag.
  return !entry.id.startsWith("workshop-");
}

export function isVersionedWorkshop(id: string) {
  return id === "juggledesign" || isWorkshopId(id);
}

const pluginIds = {
  reviews: "code-review",
  "toon-factory": "toon-factory",
  jugglegame: "jugglegame",
  jugglemotion: VIDEO_WORKSHOP_PLUGIN_ID,
} as const;

export function isVerifiedVideoWorkshop(entry: CatalogEntry) {
  return entry.id === VIDEO_WORKSHOP_PLUGIN_ID && entry.verifiedInstalled === true;
}

export function isWorkshopVersion(version: string | null): version is string {
  return typeof version === "string" && /^2\.(0|[1-9]\d{0,19})\.(0|[1-9]\d{0,19})$/.test(version);
}

export function isInstalledDesktopPlugin(entry: CatalogEntry) {
  if (!isSupportedCatalogEntry(entry)) return false;
  // Catalog releases can advance independently of the verified local ABI 1 runtime.
  if (isWorkshopId(entry.id)) return entry.verifiedInstalled === true && isWorkshopVersion(entry.installedVersion);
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
      if (pending === request) publish({ catalog: { ...catalog, entries: catalog.entries.filter(isSupportedCatalogEntry) }, status: "ready" });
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

export function useDesktopPluginAvailability() {
  const bridge = readDesktopPluginBridge();
  const development = bridge?.desktopPluginDevelopment === true;
  const { catalog, status, refresh } = useDesktopPluginCatalog(bridge);
  const restricted = useDesktopRestriction("allowBuiltInExtensions");
  const workshops = useMemo(() => {
    if (status !== "ready" || restricted || !catalog) return [];
    return catalog.entries.flatMap(entry =>
      isWorkshopId(entry.id) && entry.enabled === true && entry.installedVersion && isInstalledDesktopPlugin(entry)
        ? [{ id: entry.id, name: entry.name, version: entry.installedVersion,
            ...(entry.capabilities?.length ? { capabilities: entry.capabilities } : {}) }] : []);
  }, [catalog, restricted, status]);
  return {
    development,
    workshops,
    localWorkshopSample: canUseLocalSample(import.meta.env?.DEV === true, development, workshops.length > 0,
      typeof window === "undefined" ? undefined : window.location),
    reviewVersion: status === "ready" ? catalog?.entries.find(entry => entry.id === pluginIds.reviews)?.installedVersion : undefined,
    pending: refresh !== undefined && status === "initial",
    allows: (view: string) => (
      status === "ready" && (isWorkshopId(view) ? workshops.some(workshop => workshop.id === view)
        : view === "juggledesign" ? !restricted && catalog?.entries.some(entry =>
          entry.id === view && isInstalledDesktopPlugin(entry) && entry.enabled !== false) === true
        : view === "jugglemotion"
        ? !restricted && catalog?.entries.some(isVerifiedVideoWorkshop) === true
        : view === "hyperframes" ? !restricted && catalog?.entries.some(entry =>
          (isVerifiedVideoWorkshop(entry) && entry.includesHyperFrames === true) ||
          (entry.id === "hyperframes" && isInstalledDesktopPlugin(entry))) === true
        : view === "web-clone" ? !restricted && catalog?.entries.some(entry => entry.id === view && isInstalledDesktopPlugin(entry)) === true
        : isDesktopPluginView(view) && catalog?.configured === true && catalog.entries.some(entry =>
          entry.id === pluginIds[view] && Boolean(entry.installedVersion)))
    ),
  };
}
