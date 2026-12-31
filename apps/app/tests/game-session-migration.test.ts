import { afterEach, beforeEach, expect, test } from "bun:test";
import type { WorkspaceSessionGroup } from "../src/app/types";
import { isLocalGame, migrateGameSessions, readGameLibraries, restoreGameArchive, withGameArchives } from "../src/react-app/domains/session/sidebar/game-session-migration";
import { createSessionManagementStore } from "../src/react-app/domains/session/sidebar/session-management-store";
import { createSidebarSectionsStore } from "../src/react-app/domains/session/sidebar/sidebar-sections-store";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
});
afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

const workspace = { id: "local", workspaceType: "local", projectType: "game", gameProjectId: "project", name: "Game", preset: "", path: "/game" } as const;
function group(...ids: string[]): WorkspaceSessionGroup {
  return { workspace, status: "ready", sessions: ids.map(id => ({ id, title: id, time: { updated: 9 } })) };
}

function fixture() {
  const data = new Map([
    ["jugglegame:history:v1:broken", "{"],
    ["jugglegame:history:v1:home", JSON.stringify({ a: { group: "archived", time: 42 }, b: { group: "pinned" } })],
    ["jugglegame:history:v1:older", JSON.stringify({ legacy: { group: "pinned" } })],
    ["jugglegame:list:home", JSON.stringify({ deleted: ["deleted"] })],
    ["jugglegame:management:v1:home", JSON.stringify({ version: 0, state: {
      pinnedIds: ["c", "foreign", "deleted"], orderByWorkspace: { project: ["c", "b", "deleted"] },
      groupsByWorkspace: { project: { groups: [null, { id: "g", label: "Group" }], assignments: { b: "g", c: "unknown" }, collapsedGroupIds: ["g"] } },
    } })],
    ["jugglegame:sections:v1:home", JSON.stringify({ version: 1, state: {
      sections: [{ id: "s", label: "Section" }], assignments: { b: "s", foreign: "s", late: "s" },
      collapsedSectionIds: ["s"], manualOrder: { s: ["foreign", "b"] },
    } })],
  ]);
  const libraries = readGameLibraries({ length: data.size, key: i => [...data.keys()][i] ?? null, getItem: key => data.get(key) ?? null });
  const management = createSessionManagementStore("test-management");
  const sections = createSidebarSectionsStore("test-sections");
  return { management, sections, run: (input: WorkspaceSessionGroup) => migrateGameSessions(input, libraries, management, sections) };
}

test("remaps project keys before sessions load and filters library-wide preferences by session", () => {
  const { management, sections, run } = fixture();
  run(group());
  expect(management.getState().groupsByWorkspace.local).toEqual({
    groups: [{ id: "g", label: "Group" }], assignments: { b: "g" }, collapsedGroupIds: ["g"],
  });
  expect(management.getState().orderByWorkspace).toEqual({ local: ["c", "b"] });
  run(group("a", "b", "deleted"));
  expect(management.getState().pinnedIds).toEqual([]);
  expect(sections.getState().assignments).toEqual({ b: "s" });
  expect(sections.getState().manualOrder).toEqual({ s: ["b"] });
  expect(sections.getState().collapsedSectionIds).toEqual(["s"]);
  run(group("c", "legacy"));
  expect(management.getState().pinnedIds).toEqual(["c", "legacy"]);
});

test("repeated reads preserve user edits, removed sections and restored chats", () => {
  const { management, sections, run } = fixture();
  const input = group("a", "b", "c");
  run(input);
  const state = management.getState();
  expect(withGameArchives(input, state.gameImports?.local.archived).sessions[0].time).toEqual({ updated: 9, archived: 42 });
  expect(input.sessions[0].time?.archived).toBeUndefined();
  state.togglePin("c");
  state.removeGroup("local", "g");
  state.reorderSessions("local", []);
  sections.getState().removeSection("s");
  expect(restoreGameArchive("a", management)).toBe(true);
  run(group("a", "b", "c", "late"));
  const edited = management.getState();
  run(input);
  expect(management.getState()).toBe(edited);
  expect(edited.pinnedIds).toEqual([]);
  expect(edited.groupsByWorkspace.local.groups).toEqual([]);
  expect(edited.orderByWorkspace.local).toEqual([]);
  expect(edited.gameImports?.local.archived).toEqual({});
  expect(sections.getState().sections).toEqual([]);
});

test("migration markers and archive overrides survive store rehydration", () => {
  const first = fixture();
  first.run(group("a", "b", "c"));
  first.management.getState().togglePin("c");
  first.sections.getState().assignSession("b", null);
  const next = fixture();
  next.run(group("a", "b", "c"));
  expect(next.management.getState().pinnedIds).toEqual([]);
  expect(next.sections.getState().assignments).toEqual({});
  expect(restoreGameArchive("a", next.management)).toBe(true);
  const last = fixture();
  last.run(group("a"));
  expect(last.management.getState().gameImports?.local.archived).toEqual({});
});

test("existing local settings and real server archives take precedence", () => {
  const { management, sections, run } = fixture();
  management.getState().reorderSessions("local", ["b"]);
  management.getState().createGroup("local", "New");
  const section = sections.getState().createSection("New");
  sections.getState().assignSession("b", section);
  const input = group("a", "b");
  input.sessions[0].time = { archived: 88 };
  run(input);
  expect(management.getState().orderByWorkspace.local).toEqual(["b"]);
  expect(management.getState().groupsByWorkspace.local.groups.map(g => g.label)).toEqual(["New"]);
  expect(sections.getState().assignments.b).toBe(section);
  expect(restoreGameArchive("a", management)).toBe(false);
  run(group("a"));
  expect(management.getState().gameImports?.local.archived).toEqual({});
});

test("remote and ordinary local workspaces are excluded", () => {
  const { management, run } = fixture();
  const before = management.getState();
  expect(isLocalGame(workspace)).toBe(true);
  for (const other of [{ ...workspace, workspaceType: "remote" as const }, { ...workspace, projectType: undefined }]) {
    expect(isLocalGame(other)).toBe(false);
    run({ ...group("c"), workspace: other });
  }
  expect(management.getState()).toBe(before);
});
