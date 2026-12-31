import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { StrictMode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ModelSelectMenu } from "@/components/model-select-menu";
import { Button } from "@/components/ui/button";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { ReactSessionComposer } from "@/react-app/domains/session/surface/composer/composer";
import { MessageList } from "@/components/chat/message-list";
import { t } from "@/i18n";
import type { MainWindowSessionIpc } from "@/react-app/domains/session/sync/main-window-session-ipc";
import { MAIN_WINDOW_SESSION_WORKSPACE_ID as workspaceId } from "@/react-app/domains/session/sync/product-session-ipc";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { ProductWorkspaceShell } from "@/react-app/shell/product-workspace-shell";
import { selectOriginalWindowShell } from "@/react-app/shell/original-window-shell";
import { BootStateProvider } from "@/react-app/shell/boot-state";
import { SignedInSessionWorkspace } from "@/react-app/shell/signed-in-session-workspace";
import * as den from "@/app/lib/den";
import * as auth from "@/react-app/domains/cloud/den-auth-provider";
import { workspaceSessionRoute as sessionPath } from "@/react-app/shell/workspace-routes";

const first = { id: "ses_shell_first", title: "Existing session" };
const second = { id: "ses_shell_second", title: "Created session" };
const ok = (body: unknown, status = 200) => ({ status, body });
const runId = "00000000-0000-4000-8000-000000000001";
const legacyCall = () => { throw new Error("Unexpected legacy host call"); };
let oldWindow: PropertyDescriptor | undefined;
let oldDocument: PropertyDescriptor | undefined;
let oldAct: PropertyDescriptor | undefined;
let oldFrame: PropertyDescriptor | undefined;
let oldCancel: PropertyDescriptor | undefined;
let oldElement: PropertyDescriptor | undefined;
let view: ReactTestRenderer | undefined;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let candidateWindow: Window;

beforeEach(() => {
  jest.useFakeTimers();
  oldAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  oldElement = Object.getOwnPropertyDescriptor(globalThis, "Element");
  oldFrame = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  oldCancel = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");
  Reflect.set(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16));
  Reflect.set(globalThis, "cancelAnimationFrame", clearTimeout);
  class TestElement {}
  Object.defineProperty(globalThis, "Element", { configurable: true, value: TestElement });
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => legacyCall());
  candidateWindow = Object.assign(new EventTarget(), {
    fetch: globalThis.fetch, setInterval, clearInterval, setTimeout, clearTimeout,
    location: { origin: "http://fixture.invalid" },
    Element: TestElement,
    matchMedia: () => new EventTarget(), innerWidth: 1280,
    localStorage: { getItem: () => null, setItem() {} },
    __JUGGLEWORK_ELECTRON__: new Proxy({}, { get: legacyCall }),
  }) as unknown as Window;
  Object.defineProperty(globalThis, "window", { configurable: true, value: candidateWindow });
  Object.defineProperty(globalThis, "document", { configurable: true, value: Object.assign(new EventTarget(), { cookie: "", documentElement: {}, body: { style: { removeProperty() {} } } }) });
});

afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  getReactQueryClient().clear();
  const requests = fetchSpy.mock.calls.length;
  fetchSpy.mockRestore();
  jest.useRealTimers();
  for (const [key, previous] of [["window", oldWindow], ["document", oldDocument], ["Element", oldElement], ["requestAnimationFrame", oldFrame], ["cancelAnimationFrame", oldCancel], ["IS_REACT_ACT_ENVIRONMENT", oldAct]] as const) {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else Reflect.deleteProperty(globalThis, key);
  }
  expect(requests).toBe(0);
});

function preload(respond: MainWindowSessionIpc["invoke"]) {
  const calls: Array<[string, string[]]> = [];
  const listeners = new Set<() => void>();
  const bridge: MainWindowSessionIpc = {
    invoke(operation, args) { calls.push([operation, args]); return respond(operation, args); },
    onRevoked(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  candidateWindow.__JUGGLEWORK_V2_MAIN_WINDOW__ = bridge;
  return { bridge, calls, listeners, revoke: () => { for (const listener of listeners) listener(); } };
}

function snapshot(sessionId: string) {
  return ok({ item: { session: { id: sessionId }, status: { type: "idle" }, todos: [], messagePage: { hasOlder: false, olderCursor: null }, messages: [
    { info: { id: "msg_shell", role: "user", sessionID: sessionId, time: { created: 1 } }, parts: [
      { id: "part_shell", type: "text", sessionID: sessionId, messageID: "msg_shell", text: "Prior message" },
    ] },
    { info: { id: "msg_reply", role: "assistant", sessionID: sessionId, time: { created: 2, completed: 3 } }, parts: [
      { id: "part_reply", type: "text", sessionID: sessionId, messageID: "msg_reply", text: "![Remote image](https://fixture.invalid/image.png)" },
    ] },
  ] } });
}

const advance = () => act(async () => { jest.advanceTimersByTime(0); });
let pathname: string;
let navigate: ReturnType<typeof useNavigate>;
function Observer() {
  pathname = useLocation().pathname;
  navigate = useNavigate();
  return null;
}

async function mount(bridge: MainWindowSessionIpc, path = "/") {
  await act(async () => {
    view = create(<StrictMode><TooltipProvider><MemoryRouter initialEntries={[path]}>
      <Observer /><ProductWorkspaceShell bridge={bridge} />
    </MemoryRouter></TooltipProvider></StrictMode>);
  });
}

function row(title: string) {
  return view!.root.findAllByType(SidebarMenuButton).find(({ props }) =>
    props.children === title || (Array.isArray(props.children) && props.children.includes(title)) || props.children?.props?.children === title)!.props;
}

test("original window chooses before loading the legacy shell; an invalid marker never falls back", async () => {
  const { bridge } = preload(async () => legacyCall());
  let chosen: MainWindowSessionIpc | null | undefined;
  const initialize = jest.fn();
  const loadLegacy = jest.fn(async () => ({ createLegacyWindowShell: async () => "legacy" }));
  const loadProduct = async () => ({ createProductWorkspaceShell: (value: MainWindowSessionIpc | null) => { chosen = value; return "product"; } });
  expect(await selectOriginalWindowShell({ initialize, loadLegacy, loadProduct })).toBe("product");
  expect(chosen).toBe(bridge);
  expect(initialize).toHaveBeenLastCalledWith(true);
  candidateWindow.__JUGGLEWORK_V2_MAIN_WINDOW__ = undefined;
  expect(await selectOriginalWindowShell({ initialize, loadLegacy, loadProduct })).toBe("product");
  expect(chosen).toBeNull();
  expect(loadLegacy).not.toHaveBeenCalled();
  delete candidateWindow.__JUGGLEWORK_V2_MAIN_WINDOW__;
  expect(await selectOriginalWindowShell({ initialize, loadLegacy, loadProduct })).toBe("legacy");
  expect(initialize).toHaveBeenLastCalledWith(false);
});

test("ordinary Electron opens the signed-in home automatically and switches models in the same conversation", async () => {
  Reflect.set(candidateWindow, "__JUGGLEWORK_ELECTRON__", { invokeDesktop: legacyCall });
  const ipc = preload(async (op, args) => {
    if (op === "getSessionReadCapabilities") return ok({ mode: "product-snapshot" });
    if (op === "getSessionSnapshot") return snapshot(args[0]!);
    return ok({ items: [first] });
  });
  const initialize = jest.fn();
  expect(await selectOriginalWindowShell({ initialize, loadLegacy: async () => ({ createLegacyWindowShell: async () => "AppRoot" }), loadProduct: legacyCall })).toBe("AppRoot");
  expect(initialize).toHaveBeenCalledWith(false);
  const activate = jest.fn(async () => {});
  ipc.bridge.activate = activate;
  ipc.bridge.preferredModel = async () => ({ providerID: "row", modelID: "last" });
  const list = jest.fn(async () => [{ id: "row", providerId: "alias", name: "Provider",
    models: [{ id: "model", name: "Model" }, { id: "last", name: "Last" }] }]);
  const settings = spyOn(den, "readDenSettings").mockReturnValue({ activeOrgId: "org", baseUrl: "https://fixture.invalid", authToken: "fixture-token" } as den.DenSettings);
  const client = spyOn(den, "createDenClient").mockReturnValue({ listOrgLlmProviders: list } as unknown as ReturnType<typeof den.createDenClient>);
  const identity = spyOn(auth, "useDenAuth").mockReturnValue({ status: "signed_out" } as auth.DenAuthStore);
  const tree = (sessionId: string | null = null) => <BootStateProvider><TooltipProvider><MemoryRouter initialEntries={[sessionPath(workspaceId)]}>
    <Observer /><SignedInSessionWorkspace target={{ sessionId }} />
  </MemoryRouter></TooltipProvider></BootStateProvider>;
  try {
    await act(async () => { view = create(tree()); });
    expect(list).not.toHaveBeenCalled();
    identity.mockReturnValue({ status: "signed_in", activeOrganization: { id: "org" } } as auth.DenAuthStore);
    await act(async () => view!.update(tree()));
    expect(list).toHaveBeenCalledWith("org");
    expect(view!.root.findAllByType("select")).toHaveLength(0);
    expect(activate.mock.calls).toEqual([[{ organizationId: "org", providerRowId: "row", modelId: "last" }]]);
    expect(ipc.calls).toEqual([["listSessions", []]]);
    expect(JSON.stringify(view!.toJSON())).not.toContain("激活 V2");
    await act(async () => view!.update(tree(first.id)));
    await advance();
    const composer = () => view!.root.findByType(ReactSessionComposer).props;
    expect(composer().selectedModel.modelID).toBe("last");
    await act(async () => composer().onDraftChange("unsent"));
    activate.mockRejectedValueOnce(new Error("denied"));
    await act(async () => view!.root.findByType(ModelSelectMenu).props.onChange({ providerID: "row", modelID: "model" }));
    expect(composer().selectedModel.modelID).toBe("last");
    await act(async () => view!.root.findByType(ModelSelectMenu).props.onChange({ providerID: "row", modelID: "model" }));
    expect(composer().selectedModel.modelID).toBe("model");
    expect(composer().sessionId).toBe(first.id);
    expect(composer().draft).toBe("unsent");
    expect(ipc.calls.filter(([name]) => name === "createSession")).toHaveLength(0);
    expect(view!.root.findByType(MessageList).props.messages[0].parts[0].text).toBe("Prior message");
    await act(async () => navigate("/settings/preferences"));
    expect(pathname).toBe("/settings/preferences");
    await act(async () => ipc.revoke());
    expect(view!.root.findAllByType(SidebarMenuButton)).toHaveLength(0);
  } finally {
    identity.mockRestore(); client.mockRestore(); settings.mockRestore();
  }
});

test("the ordinary sidebar survives an empty catalog and retry skips unavailable and media-only models", async () => {
  Reflect.set(candidateWindow, "__JUGGLEWORK_ELECTRON__", { invokeDesktop: legacyCall });
  const ipc = preload(async () => ok({ items: [] }));
  const activate = jest.fn(async () => {});
  ipc.bridge.activate = activate;
  ipc.bridge.preferredModel = async () => ({ providerID: "old", modelID: "retired" });
  const list = jest.fn(async () => [
    { id: "old", enabled: false, models: [{ id: "retired" }] },
    { id: "row", name: "Provider", models: [
      { id: "image", config: { modalities: { output: ["image"] } } }, { id: "chat" },
    ] },
  ]).mockResolvedValueOnce([]);
  const settings = spyOn(den, "readDenSettings").mockReturnValue({ activeOrgId: "org", baseUrl: "https://fixture.invalid", authToken: "fixture-token" } as den.DenSettings);
  const client = spyOn(den, "createDenClient").mockReturnValue({ listOrgLlmProviders: list } as unknown as ReturnType<typeof den.createDenClient>);
  const identity = spyOn(auth, "useDenAuth").mockReturnValue({ status: "signed_in", activeOrganization: { id: "org" } } as auth.DenAuthStore);
  try {
    await act(async () => { view = create(<StrictMode><BootStateProvider><TooltipProvider><MemoryRouter initialEntries={[sessionPath(workspaceId)]}>
      <SignedInSessionWorkspace target={{ sessionId: null }} />
    </MemoryRouter></TooltipProvider></BootStateProvider></StrictMode>); });
    expect(activate).not.toHaveBeenCalled();
    expect(ipc.calls).toEqual([]);
    expect(view!.root.findAllByType(SidebarMenuButton).length).toBeGreaterThan(0);
    expect(JSON.stringify(view!.toJSON())).toContain("当前组织没有可用的对话模型");
    const retry = view!.root.findAllByType(Button).find(button => button.props.children === "重试");
    await act(async () => retry!.props.onClick());
    expect(activate.mock.calls).toEqual([[{ organizationId: "org", providerRowId: "row", modelId: "chat" }]]);
    expect(ipc.calls).toEqual([["listSessions", []]]);
    expect(JSON.stringify(view!.toJSON())).toContain(t("session.select_or_create_session"));
  } finally {
    identity.mockRestore(); client.mockRestore(); settings.mockRestore();
  }
});

test("original workspace lists, opens history, creates and sends through one IPC binding", async () => {
  let requestId = "";
  const ipc = preload(async (operation, args) => {
    switch (operation) {
      case "listSessions": return ok({ items: [first] });
      case "createSession": return ok({ item: second }, 201);
      case "getSessionReadCapabilities": return ok({ mode: "product-snapshot" });
      case "getSessionSnapshot": return snapshot(args[0]!);
      case "startSessionRun":
        requestId = args[1]!;
        return ok({ disposition: "started", run: { workspaceId, sessionId: second.id, runId, generation: 1,
          origin: "local-renderer", status: "starting", startCommandCorrelationId: requestId } }, 202);
      case "getSessionRun": return ok({ item: { workspaceId, sessionId: second.id, runId, requestId, generation: 1,
        state: "completed", messageId: `msg_${"a".repeat(64)}`, revision: 3, startedAt: 1, updatedAt: 2 } });
    }
  });
  await mount(ipc.bridge, "/workspace/rem_other/session/ses_foreign");
  expect(pathname).toBe(sessionPath(workspaceId));
  expect(ipc.calls).toEqual([["listSessions", []]]);
  await act(async () => row(first.title).onClick());
  await advance();
  expect(view!.root.findByType(MessageList).props.messages[0].parts).toEqual([{ type: "text", text: "Prior message" }]);
  expect(view!.root.findAllByType("img")).toHaveLength(0);
  await act(async () => { row(t("session.new_task")).onClick(); row(t("session.new_task")).onClick(); });
  await advance();
  expect(pathname).toBe(sessionPath(workspaceId, second.id));
  const composer = () => view!.root.findByType(ReactSessionComposer).props;
  expect(composer().textOnly).toBe(true);
  expect(composer().submissionDisabled).toBe(false);
  await act(async () => composer().onDraftChange("A verbatim draft\n"));
  await act(async () => composer().onSend());
  await advance();
  expect(composer().draft).toBe("");
  expect(ipc.calls).toEqual([
    ["listSessions", []], ["getSessionReadCapabilities", []], ["getSessionSnapshot", [first.id]],
    ["createSession", [t("session.new_task")]], ["getSessionSnapshot", [second.id]],
    ["startSessionRun", [second.id, expect.stringMatching(/^[a-f0-9-]{36}$/), "A verbatim draft\n"]],
    ["getSessionSnapshot", [second.id]], ["getSessionRun", [second.id, runId]],
  ]);
  await act(async () => ipc.revoke());
  expect(ipc.listeners.size).toBe(0);
  expect(view!.root.findAllByType(ReactSessionComposer)).toHaveLength(0);
  const count = ipc.calls.length;
  await act(async () => { jest.advanceTimersByTime(10_000); });
  expect(ipc.calls).toHaveLength(count);
});

test("a late create never steals navigation, and malformed creation requires an explicit list refresh", async () => {
  let finish!: (value: ReturnType<typeof ok>) => void;
  let nextCreate: Promise<ReturnType<typeof ok>> = new Promise(resolve => { finish = resolve; });
  const ipc = preload(async (operation, args) => {
    if (operation === "listSessions") return ok({ items: [first] });
    if (operation === "createSession") return nextCreate;
    if (operation === "getSessionReadCapabilities") return ok({ mode: "product-snapshot" });
    return snapshot(args[0]!);
  });
  await mount(ipc.bridge);
  await act(async () => row(t("session.new_task")).onClick());
  await act(async () => navigate(sessionPath(workspaceId, first.id)));
  await act(async () => finish(ok({ item: second }, 201)));
  expect(pathname).toBe(sessionPath(workspaceId, first.id));
  expect(row(second.title)).toBeDefined();
  nextCreate = Promise.resolve(ok({ item: { id: "../invalid", title: "Invalid" } }, 201));
  await act(async () => row(t("session.new_task")).onClick());
  expect(pathname).toBe(sessionPath(workspaceId, first.id));
  expect(row(t("session.new_task")).disabled).toBe(true);
  expect(ipc.calls.filter(([op]) => op === "createSession")).toHaveLength(2);
  await act(async () => view!.root.findAllByType(Button).find(({ props }) => props["aria-label"] === t("common.refresh"))!.props.onClick());
  expect(row(t("session.new_task")).disabled).toBe(false);
  expect(ipc.calls.filter(([op]) => op === "listSessions")).toHaveLength(2);
});

test("an invalid session list cannot authorize a direct route; refreshing uses IPC again", async () => {
  let items = [first, first];
  const ipc = preload(async (operation, args) => {
    if (operation === "listSessions") return ok({ items });
    if (operation === "getSessionReadCapabilities") return ok({ mode: "product-snapshot" });
    return snapshot(args[0]!);
  });
  await mount(ipc.bridge, sessionPath(workspaceId, first.id));
  await advance();
  expect(view!.root.findAllByType(ReactSessionComposer)).toHaveLength(0);
  expect(ipc.calls).toEqual([["listSessions", []]]);
  items = [first];
  await act(async () => view!.root.findAllByType(Button).find(({ props }) => props["aria-label"] === t("common.refresh"))!.props.onClick());
  await advance();
  expect(view!.root.findByType(ReactSessionComposer).props.sessionId).toBe(first.id);
  expect(ipc.calls.map(([op]) => op)).toEqual(["listSessions", "listSessions", "getSessionReadCapabilities", "getSessionSnapshot"]);
});
