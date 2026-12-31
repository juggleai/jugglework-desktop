import { afterEach, describe, expect, test } from "bun:test";

import {
  APP_NAVIGATION_PINS_STORAGE_KEY,
  appNavigationPinsChangedEvent,
  parsePinnedAppNavigationItems,
  readDesktopPluginNavigationUnpins,
  readPinnedAppNavigationItems,
  setAppNavigationItemPinned,
  setDesktopPluginNavigationPinned,
} from "../src/react-app/shell/app-navigation-pins";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalCustomEvent = Object.getOwnPropertyDescriptor(globalThis, "CustomEvent");

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  if (originalCustomEvent) Object.defineProperty(globalThis, "CustomEvent", originalCustomEvent);
  else Reflect.deleteProperty(globalThis, "CustomEvent");
});

describe("app navigation pins", () => {
  test("accepts only known, unique pinnable destinations", () => {
    expect(parsePinnedAppNavigationItems('["workflows","tasks","workflows"]')).toEqual(["workflows", "tasks"]);
    expect(parsePinnedAppNavigationItems('["reviews","unknown","reviews"]')).toEqual(["reviews"]);
    expect(parsePinnedAppNavigationItems('["tasks","reviews","toon-factory","toon-factory"]')).toEqual(["tasks", "reviews", "toon-factory"]);
    expect(parsePinnedAppNavigationItems('["calendar","tasks","calendar"]')).toEqual(["calendar", "tasks"]);
    expect(parsePinnedAppNavigationItems('["calendar","meetings","meetings","unknown"]')).toEqual(["calendar", "meetings"]);
  });

  test("keeps legacy pin data and drops unknown or malformed values without losing valid pins", () => {
    expect(parsePinnedAppNavigationItems('["tasks","reviews"]')).toEqual(["tasks", "reviews"]);
    expect(parsePinnedAppNavigationItems('["calendar", 7, null, {"id":"calendar"}, "future-app"]')).toEqual(["calendar"]);
    expect(parsePinnedAppNavigationItems('{"calendar":true}')).toEqual([]);
    expect(parsePinnedAppNavigationItems('"calendar"')).toEqual([]);
    expect(parsePinnedAppNavigationItems('["cloud-docs","reviews","cloud-docs"]')).toEqual(["cloud-docs", "reviews"]);
    expect(parsePinnedAppNavigationItems("not json")).toEqual([]);
    expect(parsePinnedAppNavigationItems(null)).toEqual([]);
  });

  test("maps a pin saved under the pre-rename game workshop id", () => {
    expect(parsePinnedAppNavigationItems('["opengame","tasks"]')).toEqual(["jugglegame", "tasks"]);
    expect(parsePinnedAppNavigationItems('["jugglegame","opengame"]')).toEqual(["jugglegame"]);
  });

  test("persists pin changes and broadcasts them in the current window", () => {
    const storage = memoryStorage();
    const events: Array<{ type: string; detail?: unknown }> = [];
    Object.defineProperty(globalThis, "CustomEvent", {
      configurable: true,
      value: class<T> {
        type: string;
        detail: T | undefined;
        constructor(type: string, init?: { detail?: T }) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: storage,
        dispatchEvent: (event: { type: string; detail?: unknown }) => {
          events.push(event);
          return true;
        },
      },
    });

    expect(setAppNavigationItemPinned("tasks", true)).toEqual(["tasks"]);
    expect(setAppNavigationItemPinned("reviews", true)).toEqual(["tasks", "reviews"]);
    expect(readPinnedAppNavigationItems()).toEqual(["tasks", "reviews"]);
    expect(storage.getItem(APP_NAVIGATION_PINS_STORAGE_KEY)).toBe('["tasks","reviews"]');
    expect(events.at(-1)).toEqual({ type: appNavigationPinsChangedEvent, detail: ["tasks", "reviews"] });

    expect(setAppNavigationItemPinned("calendar", true)).toEqual(["tasks", "reviews", "calendar"]);
    expect(storage.getItem(APP_NAVIGATION_PINS_STORAGE_KEY)).toBe('["tasks","reviews","calendar"]');
    expect(setAppNavigationItemPinned("calendar", false)).toEqual(["tasks", "reviews"]);
    expect(events.at(-1)).toEqual({ type: appNavigationPinsChangedEvent, detail: ["tasks", "reviews"] });

    expect(setAppNavigationItemPinned("meetings", true)).toEqual(["tasks", "reviews", "meetings"]);
    expect(storage.getItem(APP_NAVIGATION_PINS_STORAGE_KEY)).toBe('["tasks","reviews","meetings"]');
    expect(setAppNavigationItemPinned("meetings", false)).toEqual(["tasks", "reviews"]);
    expect(events.at(-1)).toEqual({ type: appNavigationPinsChangedEvent, detail: ["tasks", "reviews"] });

    expect(setAppNavigationItemPinned("jugglegame", true)).toEqual(["tasks", "reviews", "jugglegame"]);
    setAppNavigationItemPinned("jugglemotion", true);
    expect(readPinnedAppNavigationItems()).toEqual(["tasks", "reviews", "jugglegame", "jugglemotion"]);
    expect(events.at(-1)?.detail).toEqual(["tasks", "reviews", "jugglegame", "jugglemotion"]);
    expect(setAppNavigationItemPinned("jugglemotion", false)).toEqual(["tasks", "reviews", "jugglegame"]);
    expect(setAppNavigationItemPinned("jugglegame", false)).toEqual(["tasks", "reviews"]);
    expect(setAppNavigationItemPinned("toon-factory", true)).toEqual(["tasks", "reviews", "toon-factory"]);
    expect(setAppNavigationItemPinned("toon-factory", false)).toEqual(["tasks", "reviews"]);
    expect(setAppNavigationItemPinned("reviews", false)).toEqual(["tasks"]);
    expect(setAppNavigationItemPinned("tasks", false)).toEqual([]);
    expect(readPinnedAppNavigationItems()).toEqual([]);
    expect(events.at(-1)).toEqual({ type: appNavigationPinsChangedEvent, detail: [] });
  });

  test("remembers explicit dev unpins separately from packaged navigation preferences", () => {
    const host = Object.assign(new EventTarget(), {
      __JUGGLEWORK_ELECTRON__: { desktopPluginDevelopment: true },
      localStorage: memoryStorage(),
    });
    Object.defineProperty(globalThis, "window", { configurable: true, value: host });
    let updates = 0;
    host.addEventListener(appNavigationPinsChangedEvent, () => { updates++; });

    setAppNavigationItemPinned("reviews", true);
    setDesktopPluginNavigationPinned("reviews", false);
    expect(readDesktopPluginNavigationUnpins()).toEqual(["reviews"]);
    expect(readPinnedAppNavigationItems()).toEqual(["reviews"]);
    host.__JUGGLEWORK_ELECTRON__.desktopPluginDevelopment = false;
    expect(readDesktopPluginNavigationUnpins()).toEqual([]);
    host.__JUGGLEWORK_ELECTRON__.desktopPluginDevelopment = true;
    expect(readDesktopPluginNavigationUnpins()).toEqual(["reviews"]);
    setDesktopPluginNavigationPinned("reviews", true);
    expect(readDesktopPluginNavigationUnpins()).toEqual([]);
    expect(updates).toBe(3);
  });
});
