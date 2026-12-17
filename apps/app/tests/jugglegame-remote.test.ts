import { expect, test } from "bun:test";
import { createFromTemplate, gameCatalog, gameGenre, gameGenreLabel, markCached } from "../src/react-app/shell/jugglegameCatalog";
import { readCatalogCount, remoteCovers, requestCatalog, saveCatalogCount } from "../src/react-app/shell/jugglegameRemote";

test("sidebar count survives reopening and rejects corrupt storage", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let value: string | null = null;
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: () => value, setItem: (_: string, next: string) => { value = next; },
    } });
    expect(readCatalogCount()).toBeUndefined();
    saveCatalogCount(421);
    expect(readCatalogCount()).toBe(421);
    saveCatalogCount(422);
    expect(readCatalogCount()).toBe(422);
    value = "-1";
    expect(readCatalogCount()).toBeUndefined();
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

const cloud = { title: "Cloud", description: "", kind: "template", orientation: "portrait", logic: false, license: "MIT", id: "cloud", genre: "tower-defense", version: "v2", coverSha256: "hash" } as const;

test("a failed or disposed request cannot replace the current lease's catalog", async () => {
  const results: unknown[] = [], calls: unknown[] = [];
  const publish = (items: unknown) => results.push(items);
  const dispose = requestCatalog("old", async () => ({ templates: [cloud] }), publish);
  dispose();
  requestCatalog("offline", async () => { throw new Error("offline"); }, publish);
  requestCatalog("current", async (lease, action) => {
    calls.push([lease, action]);
    return { templates: [] };
  }, publish);
  await Bun.sleep(0);
  expect(calls).toEqual([["current", { kind: "remote-catalog", cacheOnly: true }], ["current", { kind: "remote-catalog" }]]);
  expect(results).toEqual([[]]);
});

test("show cached cards before refresh and retain them on network failure", async () => {
  for (const offline of [false, true]) {
    const updates: unknown[] = [];
    const fresh = { ...cloud, version: "v3" };
    requestCatalog("active", async (_, action) => {
      if (action.kind === "remote-catalog" && action.cacheOnly) return { templates: [cloud] };
      updates.push("refresh");
      if (offline) throw Error("offline");
      return { templates: [fresh] };
    }, items => updates.push(items));
    await Bun.sleep(0);
    expect(updates).toEqual(offline ? [[cloud], "refresh"] : [[cloud], "refresh", [fresh]]);
  }
});

test("a completed download only marks the exact template version", () => {
  const next = { ...cloud, version: "v3" };
  const library = markCached([cloud, next], cloud.id, cloud.version);
  expect(library).toEqual([{ ...cloud, cached: true }, next]);
  expect(createFromTemplate(library, { kind: "remix", templateId: cloud.id, title: "Copy" }).version).toBe("v2");
});

test("new genres become filters and counts follow search without losing empty tabs", () => {
  const templates = [cloud, { ...cloud, id: "second", genre: "brick-breaker", title: "Another" }];
  expect(gameGenre({ ...cloud, id: "tidebreaker" })).toBe("tower-defense");
  expect(gameCatalog(templates, "", "tower-defense", "default").items).toEqual([cloud]);
  expect(gameCatalog(templates, "tower", "all", "default").counts).toEqual([
    { key: "all", count: 1 }, { key: "tower-defense", count: 1 }, { key: "brick_breaker", count: 0 },
  ]);
});

test("all shipped genres and unknown genres use the selected language", () => {
  for (const key of ["all", "arcade", "board", "brick_breaker", "casual", "platformer", "puzzle", "racing", "roguelike", "shooter", "simulation", "sports", "story", "strategy", "tower-defense", "other"]) {
    expect(gameGenreLabel(key, "zh")).toMatch(/\p{Script=Han}/u);
    expect(gameGenreLabel(key, "en")).toMatch(/^[A-Za-z]+(?: [A-Za-z]+)*$/);
  }
  expect(gameGenre({ ...cloud, genre: "future-genre" })).toBe("other");
  expect(gameGenreLabel("future-genre", "zh")).toBe("其他");
});

test("brief and direct copy both pin the displayed version outside the draft", () => {
  for (const draft of [{ kind: "create", brief: "race", templateId: cloud.id }, { kind: "remix", title: "Copy", templateId: cloud.id }] as const) {
    expect(createFromTemplate([cloud], draft)).toEqual({ kind: "create-workspace", version: "v2", draft });
  }
});

test("covers only load on intersection, share pending requests and ignore disposed consumers and failures", async () => {
  const previous = globalThis.IntersectionObserver;
  let intersect!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
  class Observer {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe() {}
    unobserve() {}
  }
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
  try {
    const calls: unknown[] = [], urls: string[] = [];
    const card = {} as Element, thumbnail = {} as Element;
    const observe = remoteCovers("lease", async (lease, action) => {
      calls.push([lease, action]);
      if (calls.length > 1) throw new Error("offline");
      return { coverUrl: "data:image/webp;base64,YQ==" };
    });
    const stop = observe(card, cloud, url => urls.push(url));
    observe(thumbnail, cloud, url => urls.push(url));
    intersect([{ target: card, isIntersecting: false }]);
    expect(calls).toEqual([]);
    intersect([card, thumbnail].map(target => ({ target, isIntersecting: true })));
    stop?.();
    await Bun.sleep(0);
    expect(calls).toEqual([["lease", { kind: "remote-cover", templateId: "cloud", version: "v2" }]]);
    expect(urls).toEqual(["data:image/webp;base64,YQ=="]);
    observe(card, cloud, url => urls.push(url));
    intersect([{ target: card, isIntersecting: true }]);
    await Bun.sleep(0);
    expect(calls).toHaveLength(2);
    expect(urls).toHaveLength(1);
  } finally {
    if (previous) globalThis.IntersectionObserver = previous;
    else Reflect.deleteProperty(globalThis, "IntersectionObserver");
  }
});
