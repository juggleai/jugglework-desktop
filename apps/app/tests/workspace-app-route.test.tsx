import { expect, mock, test } from "bun:test";
import React, { useState } from "react";
import TestRenderer, { act } from "react-test-renderer";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { readFileSync } from "node:fs";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

mock.module("../src/react-app/domains/meeting/meeting-reminders", () => ({ MeetingReminderHost: () => null }));
mock.module("../src/react-app/domains/meeting/meeting-page", () => ({ MeetingPage: () => null, MeetingDialog: () => null, MeetingPrejoin: () => null }));

mock.module("../src/react-app/domains/meeting/meeting-room", () => ({ MeetingRoomHost: () => null }));

let workspaceTarget: "local" | "remote" | null = null;
let mounts = 0;
let latestCloudDocsProps: Record<string, any> | null = null;
const openedDocs: unknown[] = [];
mock.module("../src/app/lib/cloud-doc-tabs", () => ({ openCloudDocTab: (...args: unknown[]) => openedDocs.push(args) }));
mock.module("../src/react-app/domains/cloud-docs/cloud-docs-page", () => ({ CloudDocsPage: (props: Record<string, any>) => { latestCloudDocsProps = props; return <div data-cloud-docs-tenant={props.tenantId} />; } }));
mock.module("../src/react-app/shell/session-route", () => ({
  SessionRoute: (props: { surfaceVisible: boolean; embedded?: boolean; routeWorkspaceId: string; routeSessionId: string | null; onSessionTargetChange?: (workspaceId: string, sessionId: string) => void }) => {
    const [instance] = useState(() => ++mounts);
    const [draft, setDraft] = useState("");
    return (
      <div data-session-instance={instance} data-surface-visible={props.surfaceVisible} data-embedded={props.embedded} data-workspace-id={props.routeWorkspaceId} data-session-id={props.routeSessionId}>
        {props.embedded ? <button data-follow-session onClick={() => props.onSessionTargetChange?.("automation-ws", "forked-session")}>Follow session</button> : null}
        <input value={draft} onChange={(event) => setDraft(event.target.value)} />
        <div data-session-list-preview={workspaceTarget ? "true" : undefined}>
          <button>Open session</button>
        </div>
      </div>
    );
  },
}));
mock.module("../src/react-app/shell/settings-route", () => ({ SettingsRoute: () => null }));
mock.module("../src/react-app/shell/apps-page", () => ({ AppsPage: () => null }));
mock.module("../src/react-app/shell/chat-page", () => ({ ChatPage: () => null }));
mock.module("../src/react-app/shell/juggleGamePage", () => ({
  JuggleGamePage: (props: { workspaceId: string }) => <div data-game-workspace-id={props.workspaceId} />,
}));
mock.module("../src/react-app/shell/toonFactoryPage", () => ({
  ToonFactoryPage: (props: { workspaceId: string }) => <div data-toon-factory-workspace-id={props.workspaceId} />,
}));
mock.module("../src/react-app/domains/automations/automation-page", () => ({
  AutomationPage: (props: { onOpenSession: (workspaceId: string, sessionId: string) => void }) => (
    <button data-open-automation-session onClick={() => props.onOpenSession("automation-ws", "automation-session")}>Open automation</button>
  ),
}));
mock.module("../src/react-app/domains/tasks/task-page", () => ({
  TaskPage: () => <div data-testid="mock-task-page" />,
}));
// Stub the Calendar page's providers instead of the page module itself: Bun module mocks are
// process-wide, and calendar tests in the same run load the real CalendarPage.
mock.module("../src/react-app/domains/settings/cloud/cloud-session-provider", () => ({
  useCloudSession: () => ({ isSignedIn: false, baseUrl: "", activeOrganization: null, client: {} }),
}));
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({
  useDesktopConfig: () => ({ loading: false, config: {} }),
  useDesktopRestriction: () => false,
}));
mock.module("../src/react-app/shell/app-navigation-rail", () => ({
  APP_NAVIGATION_RAIL_WIDTH: 48,
  AppNavigationRail: ({ onOpenHome }: { onOpenHome: () => void }) => <button data-home onClick={onOpenHome} />,
}));
mock.module("../src/react-app/shell/workspace-shell-actions", () => ({
  WorkspaceShellActionsProvider: ({ children }: { children: React.ReactNode }) => children,
  useWorkspaceShellActions: () => ({}),
}));
mock.module("../src/react-app/shell/app-navigation-sidebar-preview", () => ({
  AppNavigationSidebarPreviewProvider: ({ children }: { children: React.ReactNode }) => children,
  useAppNavigationSidebarPreview: () => ({ workspaceTarget }),
}));
mock.module("../src/react-app/shell/session-memory", () => ({
  readActiveWorkspaceId: () => "workspace-1",
  readLastSessionFor: () => "session-1",
}));

const { WorkspaceAppRoute } = await import("../src/react-app/shell/workspace-app-route");
const { useDesktopPluginCatalog } = await import("../src/react-app/shell/desktop-plugin-catalog");

for (const [id, path, surface] of [
  ["code-review", "reviews/review-1", { "data-testid": "workspace-reviews-surface" }],
  ["toon-factory", "toon-factory", { "data-toon-factory-workspace-id": "workspace-1" }],
  ["jugglegame", "jugglegame", { "data-game-workspace-id": "workspace-1" }],
  ["jugglemotion", "jugglemotion", { "data-testid": "jugglemotion-surface" }],
] as const) {
  test(`packaged ${id} deep link waits for the catalog and closes after uninstall`, async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    let installedVersion: string | null = "1.0.0";
    let verifiedInstalled = id === "jugglemotion";
    const initialRead = Promise.withResolvers<void>();
    const bridge = {
      desktopPluginCatalog: async () => {
        await initialRead.promise;
        return { configured: true, entries: [{ id, name: id, version: "2.0.0", installedVersion, verifiedInstalled }] };
      },
    };
    Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(new EventTarget(), { __JUGGLEWORK_ELECTRON__: bridge }) });
    const target = `/workspace/workspace-1/${path}`;
    let pathname = "";
    let refresh: (() => Promise<void>) | undefined;
    let navigate: ReturnType<typeof useNavigate>;
    function Navigation() {
      pathname = useLocation().pathname;
      navigate = useNavigate();
      refresh = useDesktopPluginCatalog(bridge).refresh;
      return <WorkspaceAppRoute />;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => { renderer = TestRenderer.create(<MemoryRouter initialEntries={[target]}><Navigation /></MemoryRouter>); });
      expect(pathname).toBe(target);
      expect(renderer.root.findAllByProps(surface)).toHaveLength(0);
      const session = renderer.root.findByType("input");
      await act(async () => { initialRead.resolve(); });
      expect(pathname).toBe(target);
      expect(renderer.root.findAllByProps(surface)).toHaveLength(1);
      if (id === "code-review") {
        expect(renderer.root.findAllByProps({ "data-testid": "downloaded-review-workbench" })).toHaveLength(1);
        expect(renderer.root.findByProps({ role: "alert" }).props.children).toContain("does not support the downloaded Code Review");
      }
      // A leftover version record is not proof for Video Workshop.
      if (id === "jugglemotion") verifiedInstalled = false;
      else installedVersion = null;
      await act(async () => { await refresh!(); });
      expect(pathname).toBe("/workspace/workspace-1/session/session-1");
      expect(renderer.root.findAllByProps(surface)).toHaveLength(0);
      expect(renderer.root.findByType("input")).toBe(session);
      await act(async () => { navigate!(target); });
      expect(pathname).toBe("/workspace/workspace-1/session/session-1");
      expect(renderer.root.findAllByProps(surface)).toHaveLength(0);
    } finally {
      if (renderer) await act(async () => { renderer.unmount(); });
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
}

test("视频工坊挂载到可见区域，主页按钮返回原会话而非最近会话", async () => {
  const restoreWindow = installCatalogFixture();
  let navigate!: ReturnType<typeof useNavigate>;
  let path = "";
  function Navigation() {
    navigate = useNavigate();
    path = useLocation().pathname;
    return <WorkspaceAppRoute />;
  }
  const original = "/workspace/workspace-1/session/draft-session";
  const host = {};
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<MemoryRouter initialEntries={[original]}><Navigation /></MemoryRouter>, {
      createNodeMock: () => host,
    });
  });
  try {
    const instance = renderer.root.findByProps({ "data-surface-visible": true }).props["data-session-instance"];
    await act(async () => navigate("/workspace/workspace-1/jugglemotion"));
    const surface = renderer.root.findByProps({ "data-testid": "jugglemotion-surface" });
    expect(renderer.root.findByProps({ motionHost: host }).props.surfaceVisible).toBe(false);
    expect(renderer.root.findByProps({ "data-testid": "retained-session-surface" }).props.className).toBe("hidden");
    await act(async () => surface.findByProps({ "data-home": true }).props.onClick());
    expect(path).toBe(original);
    expect(renderer.root.findAllByProps({ "data-testid": "jugglemotion-surface" })).toHaveLength(0);
    expect(renderer.root.findByProps({ "data-surface-visible": true }).props["data-session-instance"]).toBe(instance);
  } finally {
    await act(async () => renderer.unmount());
    restoreWindow();
  }
});

test("retains the session and draft while only the list is revealed over every dedicated app", async () => {
  const restoreWindow = installCatalogFixture();
  mounts = 0;
  let navigate: ReturnType<typeof useNavigate>;
  function Navigation() {
    navigate = useNavigate();
    return <WorkspaceAppRoute />;
  }
  const tree = () => (
    <MemoryRouter initialEntries={["/workspace/workspace-1/session/session-1"]}>
      <Navigation />
    </MemoryRouter>
  );
  let renderer: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(tree()); });
  try {
    await act(async () => { renderer!.root.findByType("input").props.onChange({ target: { value: "unsent draft" } }); });
    const instance = renderer!.root.findByProps({ "data-surface-visible": true }).props["data-session-instance"];
    const productName = renderer!.root.findByProps({ "data-workspace-product-name": true });
    expect(productName.props.children).toBe("JuggleWork");
    for (const path of [
      "/workspace/workspace-1/settings/preferences",
      "/workspace/workspace-1/apps",
      "/workspace/workspace-1/chat",
      "/automations",
      "/tasks",
      "/calendar",
      "/workspace/workspace-1/reviews",
      "/workspace/workspace%201/toon-factory",
      "/workspace/workspace%201/jugglegame",
      "/workspace/workspace%201/jugglemotion",
    ]) {
      await act(async () => { navigate!(path); });
      expect(renderer!.root.findByProps({ "data-workspace-product-name": true })).toBe(productName);
      const wrapper = () => renderer!.root.findByProps({ "data-testid": "retained-session-surface" });
      expect(wrapper().props.className).toBe("hidden");
      if (path.endsWith("/jugglegame")) expect(renderer!.root.findByProps({ "data-game-workspace-id": "workspace 1" })).toBeDefined();
      if (path.endsWith("/toon-factory")) {
        expect(renderer!.root.findByProps({ "data-toon-factory-workspace-id": "workspace 1" })).toBeDefined();
      }
      expect(wrapper().props["aria-hidden"]).toBe(true);
      for (const target of ["local", "remote"] as const) {
        workspaceTarget = target;
        await act(async () => { renderer!.update(tree()); });
        expect(wrapper().props.className).toContain("invisible absolute inset-0 z-50");
        expect(wrapper().props.className).toContain("[&_[data-session-list-preview=true]]:visible");
        expect(wrapper().props.className).toContain("[&_[data-session-list-preview=true]]:pointer-events-auto");
        expect(wrapper().props.className).toContain("[&_[data-session-preview-title-hover-guard]]:visible");
        expect(wrapper().props["aria-hidden"]).toBeUndefined();
        expect(renderer!.root.findByProps({ "data-surface-visible": false }).props["data-session-instance"]).toBe(instance);
        expect(renderer!.root.findByType("input").props.value).toBe("unsent draft");
        expect(renderer!.root.findByProps({ "data-session-list-preview": "true" }).findByType("button")).toBeDefined();
      }
      workspaceTarget = null;
      await act(async () => { renderer!.update(tree()); });
      expect(wrapper().props.className).toBe("hidden");
    }
    await act(async () => { navigate!("/workspace/workspace-1/session/session-1"); });
    expect(renderer!.root.findByProps({ "data-testid": "retained-session-surface" }).props.className).toBe("h-full min-h-0");
    expect(renderer!.root.findByProps({ "data-surface-visible": true }).props["data-session-instance"]).toBe(instance);
    expect(renderer!.root.findByType("input").props.value).toBe("unsent draft");
    expect(mounts).toBe(1);
  } finally {
    workspaceTarget = null;
    await act(async () => { renderer!.unmount(); });
    restoreWindow();
  }
});

function installCatalogFixture() {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(new EventTarget(), {
    __JUGGLEWORK_ELECTRON__: { desktopPluginCatalog: async () => ({ configured: true,
      entries: ["code-review", "toon-factory", "jugglegame", "jugglemotion"].map(id => ({ id, name: id, version: "1.0.0", installedVersion: "1.0.0", verifiedInstalled: id === "jugglemotion" })),
    }) },
  }) });
  return () => original ? Object.defineProperty(globalThis, "window", original) : Reflect.deleteProperty(globalThis, "window");
}

test("hands GitHub setup to organization Connect settings", async () => {
  const restoreWindow = installCatalogFixture();
  let renderer: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <MemoryRouter initialEntries={["/workspace/workspace-1/reviews"]}>
        <WorkspaceAppRoute />
      </MemoryRouter>,
    );
  });
  try {
    const workbench = renderer!.root.findAll(node => typeof node.props.onOpenConnection === "function")[0]!;
    await act(async () => { workbench.props.onOpenConnection(); });
    expect(renderer!.root.findByProps({ "data-testid": "workspace-settings-surface" }).props.className).toContain("absolute inset-0");
  } finally {
    await act(async () => { renderer!.unmount(); });
    restoreWindow();
  }
});

test("opens automation sessions without leaving automations or mounting a second runtime", async () => {
  mounts = 0;
  let navigate: ReturnType<typeof useNavigate>;
  let pathname = "";
  function Navigation() {
    navigate = useNavigate();
    pathname = useLocation().pathname;
    return <WorkspaceAppRoute />;
  }
  let renderer: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<MemoryRouter initialEntries={["/workspace/workspace-1/session/session-1"]}><Navigation /></MemoryRouter>); });
  try {
    await act(async () => { navigate!("/automations"); });
    await act(async () => { renderer!.root.findByProps({ "data-open-automation-session": true }).props.onClick(); });
    const session = () => renderer!.root.findByProps({ "data-embedded": true });
    expect(pathname).toBe("/automations");
    expect(session().props["data-workspace-id"]).toBe("automation-ws");
    expect(session().props["data-session-id"]).toBe("automation-session");
    expect(session().props["data-surface-visible"]).toBe(true);
    await act(async () => { renderer!.root.findByProps({ "data-follow-session": true }).props.onClick(); });
    expect(pathname).toBe("/automations");
    expect(session().props["data-session-id"]).toBe("forked-session");
    await act(async () => { navigate!("/workspace/workspace-1/session/session-1"); });
    expect(renderer!.root.findByProps({ "data-session-id": "session-1" }).props["data-embedded"]).toBe(false);
    expect(mounts).toBe(1);
  } finally {
    await act(async () => { renderer!.unmount(); });
  }
});

test("moves a stable portal container into the automation host instead of duplicating SessionRoute", () => {
  const source = readFileSync(new URL("../src/react-app/shell/workspace-app-route.tsx", import.meta.url), "utf8");
  expect(source.match(/<SessionRoute\b/g)).toHaveLength(1);
  expect(source).toContain("createPortal(sessionSurface, sessionContainer)");
  expect(source).toContain("host.appendChild(sessionContainer)");
  expect(source).toContain("onSessionHostChange={setAutomationSessionHost}");
});


test("导航页交给 AI 将引用交给保留的会话并打开对应文档，不把原生实例写入标签", async () => {
  let navigate!: ReturnType<typeof useNavigate>;
  let pathname = '';
  const events: Event[] = [];
  const priorWindow = globalThis.window;
  (globalThis as any).window = { dispatchEvent: (event: Event) => { events.push(event); return true; }, addEventListener() {}, removeEventListener() {} };
  function Navigation() { navigate = useNavigate(); pathname = useLocation().pathname; return <WorkspaceAppRoute />; }
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { renderer = TestRenderer.create(<MemoryRouter initialEntries={["/workspace/workspace-1/session/session-1"]}><Navigation /></MemoryRouter>); });
    await act(async () => { navigate('/cloud-docs/org-a'); });
    const reference = { tenantId: 'org-a', workspaceId: 'native-ws', docId: 'doc-1', title: '方案', instanceId: 'native-instance', action: 'add', blockIds: ['b1'] };
    openedDocs.length = 0;
    await act(async () => { latestCloudDocsProps!.onAiReference(reference); });
    expect(pathname).toBe('/workspace/workspace-1/session/session-1');
    expect((events.at(-1) as CustomEvent).detail.sessionId).toBe('session-1');
    expect(openedDocs).toEqual([['session-1', {tenantId:'org-a',workspaceId:'native-ws',docId:'doc-1',title:'方案'}, ['b1']]]);
  } finally {
    if (renderer) await act(async () => { renderer.unmount(); });
    (globalThis as any).window = priorWindow;
  }
});

test("切换个人／组织后重置云文档路由和旧页面定位，隐藏页不保留旧租户", async () => {
  const priorWindow = globalThis.window;
  let tenantId = 'org-a';
  const host = Object.assign(new EventTarget(), {
    localStorage: { getItem: (key: string) => key === 'jugglework.den.activeOrgId' ? tenantId : key === 'jugglework.den.authToken' ? 'session-token' : null },
  });
  (globalThis as any).window = host;
  let navigate!: ReturnType<typeof useNavigate>;
  let url = '';
  function Navigation() {
    navigate = useNavigate();
    const location = useLocation();
    url = location.pathname + location.search;
    return <WorkspaceAppRoute />;
  }
  const changeOrganization = async (next: string) => {
    tenantId = next;
    await act(async () => { host.dispatchEvent(new CustomEvent('jugglework-den-session-updated', { detail: { status: 'authority_changed', reason: 'organization_switched' } })); });
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { renderer = TestRenderer.create(<MemoryRouter initialEntries={['/cloud-docs/org-a?pageId=old-page&workspaceId=old-workspace&commentId=old-comment']}><Navigation /></MemoryRouter>); });
    await changeOrganization('personal-user');
    expect(url).toBe('/cloud-docs/personal-user');
    expect(latestCloudDocsProps?.tenantId).toBe('personal-user');
    expect(latestCloudDocsProps?.targetSearch).toBe('');
    await changeOrganization('org-a');
    expect(url).toBe('/cloud-docs/org-a');
    await act(async () => { navigate('/workspace/workspace-1/settings/preferences'); });
    expect(renderer.root.findAllByProps({ 'data-cloud-docs-tenant': 'org-a' })).toHaveLength(1);
    await changeOrganization('org-b');
    expect(url).toBe('/workspace/workspace-1/settings/preferences');
    expect(renderer.root.findAllByProps({ 'data-cloud-docs-tenant': 'org-a' })).toHaveLength(0);
  } finally {
    if (renderer) await act(async () => { renderer.unmount(); });
    (globalThis as any).window = priorWindow;
  }
});
