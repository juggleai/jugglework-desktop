import { expect, test } from "bun:test";
import { bundledTemplates, createFromTemplate, gameCatalog, gameGenre, gameGenreLabel, mergeTemplates } from "../src/react-app/shell/jugglegameCatalog";
import { remoteCovers, requestCatalog } from "../src/react-app/shell/jugglegameRemote";

const cloud = { ...bundledTemplates[0], id: "cloud", genre: "tower-defense", version: "v2", coverSha256: "hash" };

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
  expect(calls).toEqual([["current", { kind: "remote-catalog" }]]);
  expect(results).toEqual([[]]);
});

test("empty catalogs and colliding remote ids preserve offline starters", () => {
  expect(mergeTemplates([], [])).toEqual(bundledTemplates);
  const local = { ...bundledTemplates[0], title: "Local" };
  const library = mergeTemplates([local], [{ ...cloud, id: local.id }, cloud, cloud]);
  expect(library).toEqual([local, ...bundledTemplates.slice(1), cloud]);
  expect(createFromTemplate(library, { kind: "remix", templateId: local.id, title: "Copy" }).version).toBeUndefined();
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
