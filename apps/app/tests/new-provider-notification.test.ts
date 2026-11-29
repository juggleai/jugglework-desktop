import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { newProvidersEvent, type NewProvidersEventDetail } from "../src/app/lib/provider-events";
import {
  dispatchConnectedProviderChanges,
  type ConnectedProviderSnapshot,
} from "../src/react-app/infra/provider-list-query";

const model = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, ...extra }) as never;
const provider = (id: string, models: string[]): ConnectedProviderSnapshot[number] => ({
  id,
  name: id,
  source: "api",
  models: Object.fromEntries(models.map((name) => [name, model(name)])),
});

let events: NewProvidersEventDetail[] = [];
const listener = (event: Event) => events.push((event as CustomEvent<NewProvidersEventDetail>).detail);

beforeEach(() => {
  events = [];
  const target = new EventTarget();
  const storage = new Map<string, string>();
  Object.assign(globalThis, {
    window: Object.assign(target, {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
      },
      dispatchEvent: target.dispatchEvent.bind(target),
    }),
    CustomEvent: class extends Event {
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        super(type);
        this.detail = init?.detail;
      }
    },
  });
  window.addEventListener(newProvidersEvent, listener);
});

afterEach(() => {
  window.removeEventListener(newProvidersEvent, listener);
});

describe("new provider notification", () => {
  test("a provider the user already saw reappearing is not reported again", () => {
    const managed = [provider("lpr_a", ["m1", "m2"]), provider("lpr_b", ["m3"])];
    dispatchConnectedProviderChanges([], managed, new Set(["lpr_a", "lpr_b"]));
    expect(events).toHaveLength(0);
  });

  test("a provider never seen before is reported with its model count", () => {
    dispatchConnectedProviderChanges([], [provider("lpr_new", ["m1", "m2", "m3"])], new Set(["lpr_a"]));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ newProviderCount: 1, newModelCount: 3, source: "models_refresh" });
    expect(events[0]?.providers.map((entry) => entry.id)).toEqual(["lpr_new"]);
  });

  test("only the unseen providers are counted when some are already known", () => {
    dispatchConnectedProviderChanges(
      [],
      [provider("lpr_a", ["m1", "m2"]), provider("lpr_new", ["m3"])],
      new Set(["lpr_a"]),
    );
    expect(events[0]).toMatchObject({ newProviderCount: 1, newModelCount: 1 });
    expect(events[0]?.providers.map((entry) => entry.id)).toEqual(["lpr_new"]);
  });

  test("a new model under a seen provider is still reported", () => {
    const before = [provider("lpr_a", ["m1"])];
    const after = [provider("lpr_a", ["m1", "m2"])];
    dispatchConnectedProviderChanges(before, after, new Set(["lpr_a"]));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ newProviderCount: 0, newModelCount: 1 });
  });

  test("no previous snapshot means the first load and reports nothing", () => {
    dispatchConnectedProviderChanges(null, [provider("lpr_new", ["m1"])], new Set());
    expect(events).toHaveLength(0);
  });

  test("reads the seen set from localStorage when none is passed", () => {
    window.localStorage.setItem("jugglework.seenProviderIds", JSON.stringify(["lpr_a"]));
    dispatchConnectedProviderChanges([], [provider("lpr_a", ["m1"])]);
    expect(events).toHaveLength(0);
    dispatchConnectedProviderChanges([], [provider("lpr_b", ["m1"])]);
    expect(events).toHaveLength(1);
  });

  test("a corrupt seen set falls back to treating every provider as new", () => {
    window.localStorage.setItem("jugglework.seenProviderIds", "{not json");
    dispatchConnectedProviderChanges([], [provider("lpr_a", ["m1"])]);
    expect(events).toHaveLength(1);
  });
});
