import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

class Rect {
  constructor(public left: number, public top: number, public width: number, public height: number) {}
  get right() { return this.left + this.width; }
  get bottom() { return this.top + this.height; }
}
class Observer { observe() {} disconnect() {} }
const globals = {
  IS_REACT_ACT_ENVIRONMENT: true,
  window: Object.assign(new EventTarget(), { localStorage: { getItem: () => null, setItem() {} } }),
  document: Object.assign(new EventTarget(), { body: {}, documentElement: { lang: "en", setAttribute() {} }, querySelectorAll: () => [] }),
  DOMRect: Rect, ResizeObserver: Observer, MutationObserver: Observer,
};
const saved = Object.keys(globals).map(key => [key, Reflect.get(globalThis, key)] as const);
Object.assign(globalThis, globals);
afterAll(() => {
  for (const [key, value] of saved) {
    if (value === undefined) Reflect.deleteProperty(globalThis, key);
    else Reflect.set(globalThis, key, value);
  }
});

const calls: any[][] = [];
let waitForOpen: Promise<void> | undefined;
let boundSessions: string[] = [];
let card: { revision: string; starterTitle?: string; starterUnchanged?: boolean; remixOf?: string } | undefined;
const desktop = { ...await import("../src/app/lib/desktop") };
mock.module("../src/react-app/shell/jugglegameCover", () => ({ juggleGameCover: () => undefined }));
mock.module("../src/app/lib/desktop", () => ({
  ...desktop,
  async juggleGameOpen(id: string, lease: string) {
    calls.push(["workspace", lease, id]);
    await waitForOpen;
    return { gameWorkspaceId: id, projects: [] };
  },
  async juggleGameAction(lease: string, action: any) {
    calls.push([action.kind, lease, action]);
    if (card && (action.kind === "open" || action.kind === "files")) return { project: { id: action.id, ...card } };
    if (action.kind === "files") return { project: { id: action.id, revision: "rev2", sessionIds: boundSessions } };
    if (action.kind === "bind") boundSessions.push(action.sessionId);
    if (action.kind === "export") return { canceled: true };
    if (action.kind === "validate") return { issues: [{ message: "missing asset" }] };
    return { project: { id: action.id, title: action.id, revision: "rev1" } };
  },
  async juggleGameLayout(lease: string, bounds: unknown) { calls.push(["layout", lease, bounds]); },
  async juggleGameClose(lease: string) { calls.push(["close", lease]); },
}));
afterAll(() => { mock.module("../src/app/lib/desktop", () => desktop); });
const { PendingGameBinding, SessionGamePanel, sessionGameProjectId } = await import("../src/react-app/domains/session/chat/session-game-panel");
const { t, setLocale } = await import("../src/i18n");
const { listenForGameInitialization, queueGameBinding, usePendingGameBindings } = await import("../src/react-app/domains/session/chat/game-session-bindings");
beforeEach(() => {
  calls.length = 0; waitForOpen = undefined; boundSessions = [];
  card = undefined;
  usePendingGameBindings.setState([], true);
});

const panel = (id: string, sessionBusy = false) => <SessionGamePanel workspaceId={`workspace-${id}`} projectId={id} sessionBusy={sessionBusy} onClose={() => {}} />;
async function mount(id: string) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(panel(id), { createNodeMock: () => ({ getBoundingClientRect: () => new Rect(20, 60, 500, 600) }) });
  });
  return tree;
}
async function click(tree: ReactTestRenderer, label: string) {
  const button = tree.root.findAllByType("button").find(b => b.props["aria-label"] === label || b.children.includes(label));
  await act(async () => { button!.props.onClick(); });
}

test("only local game metadata with a project id enables the panel", () => {
  const game = { workspaceType: "local", projectType: "game", gameProjectId: "g" };
  expect(sessionGameProjectId(game)).toBe("g");
  expect(sessionGameProjectId({ ...game, workspaceType: "remote" })).toBeUndefined();
  expect(sessionGameProjectId({ ...game, projectType: undefined })).toBeUndefined();
  expect(sessionGameProjectId({ ...game, gameProjectId: " " })).toBeUndefined();
});

test("a new game session binds without opening a playable preview", async () => {
  queueGameBinding({ id: "workspace-alpha", workspaceType: "local", projectType: "game", gameProjectId: "alpha" }, "ses_new");
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<PendingGameBinding workspaceId="workspace-alpha" projectId="alpha" />); });
  expect(calls.map(([kind]) => kind)).toEqual(["workspace", "files", "bind", "close"]);
  expect(boundSessions).toEqual(["ses_new"]);
  expect(usePendingGameBindings.getState()).toEqual([]);
  await act(async () => tree.unmount());
});

test("initialization updates the matching workspace and opens preview without rebinding the initiating session", async () => {
  type Workspace = { id: string; workspaceType: string; projectType?: string; gameProjectId?: string };
  let items: Workspace[] = [{ id: "workspace-alpha", workspaceType: "local" }, { id: "other", workspaceType: "local" }];
  let notify: ((event: import("@jugglework/types/desktop-ipc").JuggleGameInitialized) => void) | undefined;
  Object.assign(window, { __JUGGLEWORK_ELECTRON__: { onGameInitialized(callback: typeof notify) {
    notify = callback;
    return () => { notify = undefined; };
  } } });
  const stop = listenForGameInitialization<Workspace>(apply => { items = apply(items); });
  const event = { workspaceId: "workspace-alpha", gameProjectId: "alpha", sessionId: "ses_first" };
  notify!(event);
  notify!(event);
  expect(items[1]?.projectType).toBeUndefined();
  expect(sessionGameProjectId(items[0])).toBe("alpha");
  const tree = await mount(sessionGameProjectId(items[0])!);
  expect(calls.map(call => call[0])).toEqual(["workspace", "open", "layout"]);
  stop!();
  expect(notify).toBeUndefined();
  Reflect.deleteProperty(window, "__JUGGLEWORK_ELECTRON__");
  await act(async () => tree.unmount());
});

test("new chats use the existing preview lease and latest revision, skipping duplicates and previously bound sessions", async () => {
  const tree = await mount("alpha");
  const game = { id: "workspace-alpha", workspaceType: "local", projectType: "game", gameProjectId: "alpha" };
  boundSessions = ["ses_old"];
  await act(async () => {
    queueGameBinding({ ...game, workspaceType: "remote" }, "remote");
    queueGameBinding({ ...game, projectType: undefined }, "plain");
    queueGameBinding(game, "ses_old");
    queueGameBinding(game, "ses_new");
    queueGameBinding(game, "ses_new");
  });
  expect(calls.filter(([kind]) => kind === "workspace")).toHaveLength(1);
  expect(calls.filter(([kind]) => kind === "bind")).toEqual([["bind", calls[0][1],
    { kind: "bind", id: "alpha", revision: "rev2", sessionId: "ses_new" }]]);
  expect(usePendingGameBindings.getState()).toEqual([]);
  await act(async () => tree.unmount());
});

test("workspace and project are opened in order; refresh and unmount release their own lease", async () => {
  const tree = await mount("alpha");
  const lease = calls[0][1];
  expect(calls).toEqual([["workspace", lease, "workspace-alpha"], ["open", lease, { kind: "open", id: "alpha" }],
    ["layout", lease, { x: 20, y: 60, width: 500, height: 600 }]]);
  await click(tree, t("jugglegame.device_portrait"));
  expect(calls.at(-1)![2].height).toBeGreaterThan(calls.at(-1)![2].width);
  await click(tree, t("jugglegame.device_landscape"));
  expect(calls.at(-1)![2].height).toBeLessThan(calls.at(-1)![2].width);
  await click(tree, t("jugglegame.refresh"));
  const second = calls.at(-1)![1];
  expect(second).not.toBe(lease);
  expect(calls).toContainEqual(["close", lease]);
  await click(tree, t("jugglegame.validate"));
  expect(tree.root.findByProps({ role: "status" }).children).toContain("missing asset");
  await click(tree, t("jugglegame.export_playable"));
  expect(calls.at(-1)).toEqual(["export", second, { kind: "export", id: "alpha", revision: "rev1", format: "playable", confirmExternal: false }]);
  await act(async () => tree.unmount());
  expect(calls.slice(-2)).toEqual([["layout", second, null], ["close", second]]);
});

test("a completed turn refreshes a changed starter once on the existing lease and preserves play for unchanged turns", async () => {
  card = { revision: "r1", starterTitle: "飞行", starterUnchanged: true, remixOf: "flight" };
  setLocale("zh");
  const tree = await mount("alpha");
  try {
    expect(tree.root.findByType("p").children).toEqual(["初始模板：飞行"]);
    setLocale("en");
    await act(async () => tree.update(panel("alpha", true)));
    expect(tree.root.findByType("p").children).toEqual(["Initial template: 飞行"]);
    card = { revision: "r2" };
    await act(async () => tree.update(panel("alpha")));
    expect(tree.root.findAllByType("p")).toHaveLength(0);
    await act(async () => tree.update(panel("alpha", true)));
    await act(async () => tree.update(panel("alpha")));
    await act(async () => tree.update(panel("alpha")));
    expect(calls.map(([kind]) => kind)).toEqual(["workspace", "open", "layout", "files", "open", "files"]);
    expect(new Set(calls.map(([, lease]) => lease)).size).toBe(1);
  } finally {
    setLocale("en");
    await act(async () => tree.unmount());
  }
});

test("a turn ending during startup checks the card after open without acquiring a second lease", async () => {
  let resolve!: () => void;
  waitForOpen = new Promise<void>(done => { resolve = done; });
  card = { revision: "blank" };
  const tree = await mount("alpha");
  await act(async () => tree.update(panel("alpha", true)));
  await act(async () => tree.update(panel("alpha")));
  await act(async () => resolve());
  expect(calls.map(([kind]) => kind)).toEqual(["workspace", "open", "layout", "files"]);
  expect(tree.root.findAllByType("p")).toHaveLength(0);
  await act(async () => tree.unmount());
});

test("a delayed workspace open cannot replace the next project", async () => {
  let resolve!: () => void;
  waitForOpen = new Promise<void>(done => { resolve = done; });
  const tree = await mount("old");
  waitForOpen = undefined;
  await act(async () => tree.update(panel("new")));
  await act(async () => resolve());
  expect(calls[1]).toEqual(["close", calls[0][1]]);
  expect(calls.filter(([kind]) => kind === "open").map(call => call[2].id)).toEqual(["new"]);
  await act(async () => tree.unmount());
});
