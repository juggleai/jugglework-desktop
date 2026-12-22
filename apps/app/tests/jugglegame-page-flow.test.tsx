/**
 * The workshop's flow, rendered: empty shelf, start a game, land on the project, cancel a draft.
 * The heavy neighbours (rail, chat, covers) are stubbed so the assertions are about this page.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { MemoryRouter } from "react-router-dom";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const originals = {
  window: (globalThis as any).window,
  document: (globalThis as any).document,
  localStorage: (globalThis as any).localStorage,
  sessionStorage: (globalThis as any).sessionStorage,
  ResizeObserver: (globalThis as any).ResizeObserver,
  MutationObserver: (globalThis as any).MutationObserver,
  getComputedStyle: (globalThis as any).getComputedStyle,
};
const storage = new Map<string, string>();
const memory = () => ({
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
});
(globalThis as any).localStorage = memory();
(globalThis as any).sessionStorage = memory();
const hostWindow = new EventTarget() as any;
Object.assign(hostWindow, { innerWidth: 1440, innerHeight: 900, __JUGGLEWORK_ELECTRON__: {} });
const hostDocument = new EventTarget() as any;
Object.assign(hostDocument, {
  body: { querySelectorAll: () => [] },
  documentElement: { lang: "en", style: {}, setAttribute() {} },
  hidden: false,
  querySelectorAll: () => [],
});
(globalThis as any).window = hostWindow;
(globalThis as any).document = hostDocument;
(globalThis as any).getComputedStyle = () => ({ display: "block", visibility: "visible", getPropertyValue: () => "" });
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
(globalThis as any).MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };

afterAll(() => {
  for (const [key, value] of Object.entries(originals)) {
    if (value === undefined) Reflect.deleteProperty(globalThis as any, key);
    else (globalThis as any)[key === "window" ? "window" : key] = value;
  }
});

const templates = [
  { id: "arcade-2d", title: "2D Arcade Starter", description: "A blank 2D kit", orientation: "portrait" as const, kind: "kit" as const, logic: true, license: "MIT" },
  { id: "tidebreaker", title: "Tidebreaker", description: "Steer through checkpoints", orientation: "landscape" as const, kind: "template" as const, logic: false, license: "MIT" },
];

const project = {
  id: "departure",
  title: "Departure",
  status: "draft" as const,
  revision: "abcdef1234567890",
  speed: 1,
  brief: "a 30-second dodger",
  sessionId: "session-1",
  checks: { validate: { ok: false, errors: 2, warnings: 1, stale: false } },
};

const opened: { workspaceId: string; lease: string }[] = [];
const actions: { lease: string; action: any }[] = [];
let nextResult: (action: any) => any = () => ({});
let initialProjects: any[] = [];
let workshopEnabled = true;

const realDesktop = await import("../src/app/lib/desktop");
mock.module("../src/app/lib/desktop", () => ({
  ...realDesktop,
  juggleGameOpen: async (workspaceId: string, lease: string) => {
    opened.push({ workspaceId, lease });
    return { projects: initialProjects, workspaceRoot: "/workspace", gameWorkspaceId: workspaceId };
  },
  juggleGameAction: async (lease: string, action: any) => {
    actions.push({ lease, action });
    if (action.kind === "remote-catalog") return { templates };
    if (action.kind === "open") return { project: initialProjects.find(item => item.id === action.id), projects: initialProjects };
    if (action.kind === "files") return { listing: [{ name: "index.html", bytes: 40 }, { name: "logic.js", bytes: 12 }] };
    if (action.kind === "file") return { name: action.path, bytes: 12, binary: false, text: `// ${action.path}\n` };
    return nextResult(action);
  },
  juggleGameLayout: async () => ({ ok: true }),
  juggleGameClose: async () => ({ ok: true }),
}));
mock.module("../src/react-app/shell/useJuggleGameEnabled", () => ({ useJuggleGameEnabled: () => workshopEnabled }));
mock.module("../src/react-app/shell/jugglegameCodeView", () => ({
  JuggleGameCodeView: (props: { filename: string; value: string }) =>
    <div data-testid="stub-code" data-filename={props.filename}>{props.value}</div>,
}));
mock.module("../src/react-app/shell/juggleGameConversation", () => ({
  JuggleGameConversation: (props: { sessionId?: string; project?: { id?: string } }) =>
    <div data-testid="stub-chat" data-session={props.sessionId ?? ""} data-project={props.project?.id ?? ""} />,
}));
mock.module("../src/react-app/shell/app-navigation-rail", () => ({
  APP_NAVIGATION_RAIL_WIDTH: 48,
  AppNavigationRail: () => <nav data-testid="stub-rail" />,
}));
mock.module("../src/react-app/shell/app-secondary-sidebar-top-controls", () => ({ AppSecondarySidebarTopControls: () => null }));

const { JuggleGamePage } = await import("../src/react-app/shell/juggleGamePage");
const { WorkspaceShellActionsProvider } = await import("../src/react-app/shell/workspace-shell-actions");
const { JuggleWorkServerProvider } = await import("../src/react-app/domains/connections/jugglework-server-provider");
const { AppNavigationSidebarPreviewProvider } = await import("../src/react-app/shell/app-navigation-sidebar-preview");
const serverSnapshot = { juggleworkServerBaseUrl: "", juggleworkServerAuth: {} };
const serverFixture = { subscribe: () => () => {}, getSnapshot: () => serverSnapshot } as React.ComponentProps<typeof JuggleWorkServerProvider>["store"];

const renderPage = async (): Promise<ReactTestRenderer> => {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <MemoryRouter>
        <JuggleWorkServerProvider store={serverFixture}>
          <WorkspaceShellActionsProvider>
            <AppNavigationSidebarPreviewProvider>
              <JuggleGamePage workspaceId="ws-1" />
            </AppNavigationSidebarPreviewProvider>
          </WorkspaceShellActionsProvider>
        </JuggleWorkServerProvider>
      </MemoryRouter>,
    );
    await Promise.resolve();
  });
  return renderer;
};

const textOf = (renderer: ReactTestRenderer) => JSON.stringify(renderer.toJSON() ?? "");
const byTestId = (renderer: ReactTestRenderer, id: string) => renderer.root.findAll(node => node.props["data-testid"] === id);
/** Flattens a button's rendered children so a label can be matched without stringifying elements. */
const labelOf = (children: unknown): string => {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(labelOf).join("");
  if (children && typeof children === "object" && "props" in (children as any)) return labelOf((children as any).props?.children);
  return "";
};
const byText = (renderer: ReactTestRenderer, text: string) =>
  renderer.root.findAll(node => node.type === "button").find(node => labelOf(node.props.children).includes(text));
const startDraft = async (renderer: ReactTestRenderer, templateId: string) => {
  await act(async () => { byText(renderer, "New game")!.props.onClick(); });
  await act(async () => { byTestId(renderer, `jugglegame-card-${templateId}`)[0]!.props.onClick(); });
};
const resumeProject = async (renderer: ReactTestRenderer) => {
  await act(async () => { byText(renderer, project.title)!.props.onClick(); });
};

beforeEach(() => {
  actions.length = 0;
  opened.length = 0;
  nextResult = () => ({});
  initialProjects = [];
  workshopEnabled = true;
  storage.clear();
});

test("a disabled workshop says why instead of showing an empty shelf", async () => {
  workshopEnabled = false;
  const renderer = await renderPage();
  expect(textOf(renderer)).toContain("Game Workshop is disabled. Check the built-in extension settings.");
  expect(byTestId(renderer, "jugglegame-template-cards").length).toBe(0);
  expect(opened).toHaveLength(0);
});

test("an empty workshop lands on the introduction and opens the shelf from the catalog", async () => {
  const renderer = await renderPage();
  expect(byTestId(renderer, "jugglegame-intro")).toHaveLength(1);
  await act(async () => { byTestId(renderer, "jugglegame-catalog")[0]!.props.onClick(); });
  expect(byTestId(renderer, "jugglegame-template-cards").length).toBe(1);
  expect(byTestId(renderer, "jugglegame-card-tidebreaker").length).toBe(1);
  expect(byTestId(renderer, "jugglegame-create").length).toBe(0);
  expect(byTestId(renderer, "jugglegame-chat").length).toBe(0);
  // Opening the workspace and asking for the templates is all that happened.
  expect(opened).toHaveLength(1);
  expect(actions.map(entry => entry.action)).toEqual([{ kind: "remote-catalog", cacheOnly: true }, { kind: "remote-catalog" }]);
});

test("picking a card opens the draft in the panel with that template", async () => {
  const renderer = await renderPage();
  await startDraft(renderer, "arcade-2d");
  expect(byTestId(renderer, "jugglegame-create").length).toBe(1);
  expect(byTestId(renderer, "jugglegame-create-template")[0]!.props.children).toBe("2D Arcade Starter");
  expect(byTestId(renderer, "jugglegame-chat").length).toBe(1);
});

test("a brief creates from the chosen template and the panel turns into the project view", async () => {
  nextResult = action => (action.kind === "create-workspace" ? { project, projects: [project] } : {});
  const renderer = await renderPage();
  await startDraft(renderer, "tidebreaker");
  const brief = renderer.root.findAll(node => node.type === "textarea")[0]!;
  await act(async () => { brief.props.onChange({ target: { value: "a 30-second dodger" } }); });
  await act(async () => { byTestId(renderer, "jugglegame-create")[0]!.props.onSubmit({ preventDefault() {} }); await Promise.resolve(); });
  const create = actions.find(entry => entry.action.kind === "create-workspace");
  expect(create?.action.draft).toEqual({ kind: "create", brief: "a 30-second dodger", templateId: "tidebreaker" });
  // Now on the project: canvas, status bar and the check panel instead of the form.
  expect(byTestId(renderer, "jugglegame-statusbar").length).toBe(1);
  expect(byTestId(renderer, "jugglegame-checks-panel").length).toBe(1);
  expect(byTestId(renderer, "jugglegame-create").length).toBe(0);
  expect(byTestId(renderer, "stub-chat")[0]!.props["data-session"]).toBe("session-1");
});

test("an empty brief copies the template as it is", async () => {
  nextResult = action => (action.kind === "create-workspace" ? { project, projects: [project] } : {});
  const renderer = await renderPage();
  await startDraft(renderer, "tidebreaker");
  await act(async () => { byText(renderer, "Copy a template instead")!.props.onClick(); await Promise.resolve(); });
  expect(actions.find(entry => entry.action.kind === "create-workspace")?.action.draft).toEqual({ kind: "remix", title: "Tidebreaker", templateId: "tidebreaker" });
});

test("cancelling leaves the shelf and runs nothing", async () => {
  const renderer = await renderPage();
  await startDraft(renderer, "tidebreaker");
  const brief = renderer.root.findAll(node => node.type === "textarea")[0]!;
  await act(async () => { brief.props.onChange({ target: { value: "something" } }); });
  await act(async () => { byText(renderer, "Cancel")!.props.onClick(); });
  expect(byTestId(renderer, "jugglegame-create").length).toBe(0);
  expect(actions.filter(entry => entry.action.kind !== "remote-catalog")).toHaveLength(0);
  // And the shelf is back, with the draft's sentence gone.
  await startDraft(renderer, "tidebreaker");
  expect(renderer.root.findAll(node => node.type === "textarea")[0]!.props.value).toBe("");
});

test("resuming a project opens the canvas with its checks", async () => {
  initialProjects = [project];
  const renderer = await renderPage();
  await resumeProject(renderer);
  expect(actions.map(entry => entry.action.kind)).toEqual(["remote-catalog", "remote-catalog", "open"]);
  expect(actions.at(-1)!.action).toEqual({ kind: "open", id: "departure" });
  expect(byTestId(renderer, "jugglegame-statusbar").length).toBe(1);
  const panelToggle = renderer.root.find(node => node.type === "button" && node.props["aria-controls"] === "jugglegame-panel");
  await act(async () => { panelToggle.props.onClick(); });
  const panel = byTestId(renderer, "jugglegame-checks-panel")[0]!;
  expect(panel.type).toBe("details");
  // Validation is reported as what it found, not as the raw record.
  expect(textOf(renderer)).toContain("2 errors");
  expect(textOf(renderer)).toContain("Build chat linked to this revision");
  expect(byTestId(renderer, "stub-chat")[0]!.props["data-session"]).toBe("session-1");
});

test("with projects but nothing opened yet the shelf stays the landing view", async () => {
  initialProjects = [project];
  const renderer = await renderPage();
  expect(byTestId(renderer, "jugglegame-create").length).toBe(0);
  // A new game button starts the same draft the cards do.
  await act(async () => { byText(renderer, "New game")!.props.onClick(); });
  expect(byTestId(renderer, "jugglegame-create").length).toBe(1);
  expect(byTestId(renderer, "jugglegame-create-template")[0]!.props.children).toBe("2D Arcade Starter");
});

test("the status bar names the state and the revision people would quote", async () => {
  initialProjects = [project];
  const renderer = await renderPage();
  await resumeProject(renderer);
  const status = byTestId(renderer, "jugglegame-status")[0]!;
  expect(labelOf(status.props.children)).toBe("Draft · Revision abcdef1");
});

test("cancelling the save dialog writes nothing and says so", async () => {
  initialProjects = [project];
  nextResult = action => (action.kind === "export" ? { exported: false, canceled: true } : {});
  const renderer = await renderPage();
  await resumeProject(renderer);
  await act(async () => { byText(renderer, "Export package")!.props.onClick(); await Promise.resolve(); });
  expect(actions.find(entry => entry.action.kind === "export")?.action).toMatchObject({ kind: "export", id: "departure", revision: "abcdef1234567890" });
  expect(textOf(renderer)).toContain("Export cancelled. Nothing was written.");
  expect(byTestId(renderer, "jugglegame-export-summary").length).toBe(0);
});

test("an export that overtook a revision says so instead of pretending it matched", async () => {
  initialProjects = [project];
  nextResult = action => (action.kind === "export"
    ? { exported: true, artifact: "runtime", format: "zip", files: 12, bytes: 2048, path: "/exports/departure.zip", revision: "abcdef1234567890", revisionChanged: true }
    : {});
  const renderer = await renderPage();
  await resumeProject(renderer);
  await act(async () => { byText(renderer, "Export package")!.props.onClick(); await Promise.resolve(); });
  expect(textOf(renderer)).toContain("Exported 12 files (2.0 KB) at revision abcdef1: /exports/departure.zip");
  expect(textOf(renderer)).toContain("The project moved on during the export");
});

test("the files toggle opens the project's own files without running an action", async () => {
  initialProjects = [project];
  const renderer = await renderPage();
  await resumeProject(renderer);
  expect(byTestId(renderer, "jugglegame-files").length).toBe(0);
  await act(async () => { byTestId(renderer, "jugglegame-files-toggle")[0]!.props.onClick(); await Promise.resolve(); });
  expect(byTestId(renderer, "jugglegame-files").length).toBe(1);
  // The panel reads through the same lease, and it starts on the entry page.
  expect(actions.map(entry => entry.action.kind)).toEqual(["remote-catalog", "remote-catalog", "open", "files", "file"]);
  expect(actions.at(-1)!.action).toEqual({ kind: "file", id: "departure", path: "index.html" });
  expect(byTestId(renderer, "stub-code")[0]!.props.children).toBe("// index.html\n");
  // Reading files is not a project change, so the canvas is still reported and nothing is busy.
  expect(byTestId(renderer, "jugglegame-viewport").length).toBe(1);
});
