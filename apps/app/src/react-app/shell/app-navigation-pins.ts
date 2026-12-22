import { LEGACY_IDENTIFIERS } from "@/app/legacy-names";
import { isDesktopPluginView, readDesktopPluginBridge, type DesktopPluginView } from "./desktop-plugin-catalog";

export const APP_NAVIGATION_PINS_STORAGE_KEY = "jugglework.navigation.pinnedItems";
export const APP_NAVIGATION_DEV_UNPINS_STORAGE_KEY = "jugglework.navigation.desktopPluginUnpins";
export const appNavigationPinsChangedEvent = "jugglework-navigation-pins-changed";

export type PinnableAppNavigationItem = "cloud-docs" | "tasks" | "workflows" | "calendar" | "meetings" | "reviews" | "toon-factory" | "jugglegame" | "jugglemotion";

const PINNABLE_ITEMS = new Set<PinnableAppNavigationItem>(["cloud-docs", "tasks", "workflows", "calendar", "meetings", "reviews", "toon-factory", "jugglegame", "jugglemotion"]);

/** Pinned values persisted before the game workshop was renamed. */
const LEGACY_PINNABLE_ITEMS: Record<string, PinnableAppNavigationItem> = { [LEGACY_IDENTIFIERS.navigationPin]: "jugglegame" };

function migratePinnedItem(item: unknown): unknown {
  return typeof item === "string" && LEGACY_PINNABLE_ITEMS[item] ? LEGACY_PINNABLE_ITEMS[item] : item;
}

export function parsePinnedAppNavigationItems(raw: string | null | undefined): PinnableAppNavigationItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.map(migratePinnedItem).filter(
      (item): item is PinnableAppNavigationItem => (
        typeof item === "string" && PINNABLE_ITEMS.has(item as PinnableAppNavigationItem)
      ),
    )));
  } catch {
    return [];
  }
}

export function readPinnedAppNavigationItems(): PinnableAppNavigationItem[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(APP_NAVIGATION_PINS_STORAGE_KEY);
  const items = parsePinnedAppNavigationItems(raw);
  if (raw) {
    try {
      if (JSON.stringify(JSON.parse(raw)) !== JSON.stringify(items)) {
        window.localStorage.setItem(APP_NAVIGATION_PINS_STORAGE_KEY, JSON.stringify(items));
      }
    } catch {
      // Malformed storage is already normalized to an empty list by the parser.
    }
  }
  return items;
}

export function setAppNavigationItemPinned(
  item: PinnableAppNavigationItem,
  pinned: boolean,
): PinnableAppNavigationItem[] {
  if (typeof window === "undefined") return pinned ? [item] : [];
  const current = readPinnedAppNavigationItems();
  const next = pinned
    ? Array.from(new Set([...current, item]))
    : current.filter((candidate) => candidate !== item);
  window.localStorage.setItem(APP_NAVIGATION_PINS_STORAGE_KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent<PinnableAppNavigationItem[]>(
    appNavigationPinsChangedEvent,
    { detail: next },
  ));
  return next;
}

export function readDesktopPluginNavigationUnpins(): DesktopPluginView[] {
  if (typeof window === "undefined" || readDesktopPluginBridge()?.desktopPluginDevelopment !== true) return [];
  return parsePinnedAppNavigationItems(window.localStorage.getItem(APP_NAVIGATION_DEV_UNPINS_STORAGE_KEY)).filter(isDesktopPluginView);
}

export function setDesktopPluginNavigationPinned(view: DesktopPluginView, pinned: boolean) {
  if (readDesktopPluginBridge()?.desktopPluginDevelopment !== true) return;
  const unpins = new Set(readDesktopPluginNavigationUnpins());
  if (pinned) unpins.delete(view);
  else unpins.add(view);
  window.localStorage.setItem(APP_NAVIGATION_DEV_UNPINS_STORAGE_KEY, JSON.stringify([...unpins]));
  window.dispatchEvent(new CustomEvent(appNavigationPinsChangedEvent));
}
