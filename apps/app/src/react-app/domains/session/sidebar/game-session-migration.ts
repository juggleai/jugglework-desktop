import type { WorkspaceSessionGroup } from "../../../../app/types";
import { useSessionManagementStore } from "./session-management-store";
import { normalizeSidebarGroupOrder, useSidebarSectionsStore } from "./sidebar-sections-store";

type Workspace = WorkspaceSessionGroup["workspace"] & { projectType?: "game"; gameProjectId?: string };
export const isLocalGame = (workspace: Workspace) => workspace.workspaceType === "local" && workspace.projectType === "game";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function ids(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && !!id))] : [];
}

function definitions(value: unknown) {
  const seen = new Set<string>();
  return Array.isArray(value) ? value.flatMap(item => {
    const { id, label } = record(item);
    if (!id || typeof id !== "string" || typeof label !== "string" || seen.has(id)) return [];
    seen.add(id);
    return [{ id, label }];
  }) : [];
}

// The suffix is the old hidden library workspace, NOT the project's workspace.
// Only project-keyed records or sessions actually returned by the sidebar match.
export function readGameLibraries(storage: Pick<Storage, "length" | "key" | "getItem">) {
  const libraries = new Set<string>();
  for (let i = 0; i < storage.length; i++) {
    const match = storage.key(i)?.match(/^jugglegame:(?:management|history|sections):v1:(.+)$/);
    if (match) libraries.add(match[1]);
  }
  return Array.from(libraries, (library) => {
    function read(key: string) {
      try { return record(JSON.parse(storage.getItem(key) ?? "{}")); } catch { return {}; }
    }
    const management = read(`jugglegame:management:v1:${library}`);
    const sections = read(`jugglegame:sections:v1:${library}`);
    const state = record(management.state ?? management);
    return {
      history: read(`jugglegame:history:v1:${library}`),
      deleted: new Set(ids(read(`jugglegame:list:${library}`).deleted)),
      pins: Array.isArray(state.pinnedIds) ? new Set(ids(state.pinnedIds)) : null,
      groups: record(state.groupsByWorkspace),
      order: record(state.orderByWorkspace),
      sections: record(sections.state ?? sections),
    };
  });
}

type Libraries = ReturnType<typeof readGameLibraries>;

function importSections(source: Record<string, unknown>, fresh: Set<string>, store: typeof useSidebarSectionsStore) {
  const current = store.getState();
  const assignments = { ...current.assignments };
  const used = new Set<string>();
  for (const [id, section] of Object.entries(record(source.assignments))) {
    if (fresh.has(id) && typeof section === "string" && !assignments[id]) used.add(section);
  }
  const known = new Set(current.importedGameSectionIds);
  const added = definitions(source.sections).filter(({ id }) => used.has(id) && !known.has(id)
    && !current.sections.some((section) => section.id === id));
  const sections = [...current.sections, ...added];
  const available = new Set(sections.map(({ id }) => id));
  let changed = false;
  for (const [id, section] of Object.entries(record(source.assignments))) {
    if (fresh.has(id) && typeof section === "string" && available.has(section) && !assignments[id]) {
      assignments[id] = section;
      changed = true;
    }
  }
  const manualOrder = { ...current.manualOrder };
  for (const [list, order] of Object.entries(record(source.manualOrder))) {
    if (list !== "recent" && !available.has(list)) continue;
    const existing = manualOrder[list] ?? [];
    const extra = ids(order).filter(id => fresh.has(id) && !existing.includes(id) && (assignments[id] ?? "recent") === list);
    if (extra.length) {
      manualOrder[list] = [...existing, ...extra];
      changed = true;
    }
  }
  if (!changed) return;
  const collapsed = ids(source.collapsedSectionIds);
  store.setState({
    sections, assignments, manualOrder,
    importedGameSectionIds: [...known, ...added.map(s => s.id)],
    collapsedSectionIds: [...current.collapsedSectionIds, ...added.map(s => s.id).filter(id => collapsed.includes(id))],
    groupOrder: normalizeSidebarGroupOrder(current.groupOrder, [...available]),
  });
}

export function migrateGameSessions(
  { workspace, sessions }: WorkspaceSessionGroup,
  libraries: Libraries,
  management = useSessionManagementStore,
  sections = useSidebarSectionsStore,
) {
  if (!isLocalGame(workspace)) return;
  const project = (workspace as Workspace).gameProjectId || workspace.id;
  const key = workspace.id;
  const current = management.getState();
  const previous = current.gameImports?.[key];
  const processed = new Set(previous?.sessions);
  const archived = { ...previous?.archived };
  const pins = new Set(current.pinnedIds);
  let groups = current.groupsByWorkspace[key];
  let order = current.orderByWorkspace[key];
  let changed = false;
  for (const session of sessions) {
    if (archived[session.id] && (session.time?.archived ?? 0) > 0) {
      // Once the server has archived this chat it owns subsequent restores.
      delete archived[session.id];
      changed = true;
    }
  }
  for (const source of libraries) {
    const legacy = record(source.groups[project]);
    if (!groups && Array.isArray(legacy.groups)) {
      const definitionsList = definitions(legacy.groups);
      const valid = new Set(definitionsList.map(g => g.id));
      const assignments: Record<string, string> = {};
      for (const [id, group] of Object.entries(record(legacy.assignments))) {
        if (!source.deleted.has(id) && typeof group === "string" && valid.has(group)) assignments[id] = group;
      }
      groups = { groups: definitionsList, assignments,
        collapsedGroupIds: ids(legacy.collapsedGroupIds).filter(id => valid.has(id) || id === "__jugglework_ungrouped") };
      changed = true;
    }
    if (!order && Array.isArray(source.order[project])) {
      order = ids(source.order[project]).filter(id => !source.deleted.has(id));
      changed = true;
    }
    const fresh = new Set<string>();
    const sectionAssignments = record(source.sections.assignments);
    const recent = new Set(ids(record(source.sections.manualOrder).recent));
    for (const { id, time } of sessions) {
      if (processed.has(id) || source.deleted.has(id)) continue;
      const history = record(source.history[id]);
      const pinned = source.pins?.has(id) ?? history.group === "pinned";
      if (!pinned && !history.group && !sectionAssignments[id] && !recent.has(id)) continue;
      if (pinned) pins.add(id);
      if (history.group === "archived" && !time?.archived && !current.pinnedIds.includes(id)) {
        archived[id] = typeof history.time === "number" && history.time > 0 ? history.time : 1;
      }
      processed.add(id);
      fresh.add(id);
      changed = true;
    }
    if (fresh.size) importSections(source.sections, fresh, sections);
  }
  if (!changed) return;
  management.setState({
    pinnedIds: [...pins],
    groupsByWorkspace: groups ? { ...current.groupsByWorkspace, [key]: groups } : current.groupsByWorkspace,
    orderByWorkspace: order ? { ...current.orderByWorkspace, [key]: order } : current.orderByWorkspace,
    gameImports: { ...current.gameImports, [key]: { sessions: [...processed], archived } },
  });
}

export function restoreGameArchive(sessionId: string, management = useSessionManagementStore) {
  const { gameImports } = management.getState();
  for (const [key, entry] of Object.entries(gameImports ?? {})) {
    if (!entry.archived[sessionId]) continue;
    const { [sessionId]: _, ...archived } = entry.archived;
    management.setState({ gameImports: { ...gameImports, [key]: { ...entry, archived } } });
    return true;
  }
  return false;
}

export function withGameArchives(group: WorkspaceSessionGroup, archived?: Record<string, number>): WorkspaceSessionGroup {
  if (!archived || !isLocalGame(group.workspace) || !Object.keys(archived).length) return group;
  return { ...group, sessions: group.sessions.map(session => {
    const timestamp = archived[session.id];
    if (!timestamp || session.time?.archived) return session;
    return { ...session, time: { ...session.time, archived: timestamp } };
  }) };
}
