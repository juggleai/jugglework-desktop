import type { JuggleGameProject } from "@jugglework/types/desktop-ipc";

export type GameGroup = "pinned" | "recent" | "archived";
export type GameHistory = Record<string, { group: GameGroup; time: number; title?: string }>;
export const gameFolderName = (project: JuggleGameProject) => project.workspacePath?.split(/[\\/]/).filter(Boolean).at(-1) || project.title;
export function gameSessions(project: JuggleGameProject) {
  return Array.from(new Set([...(project.sessionIds ?? []), ...(project.sessionId ? [project.sessionId] : [])]), sessionId => ({ ...project, sessionId }));
}
export const historyKey = (id: string) => `jugglegame:history:v1:${id}`;

export function readGameHistory(id: string): GameHistory {
  try {
    const data = JSON.parse(localStorage.getItem(historyKey(id)) || "{}");
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

export function gameGroups(projects: JuggleGameProject[], history: GameHistory) {
  const groups: Record<GameGroup, JuggleGameProject[]> = { pinned: [], recent: [], archived: [] };
  const seen = new Set<string>();
  for (const project of projects.flatMap(gameSessions)) {
    const id = project.sessionId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const group = history[id]?.group;
    groups[group === "archived" || group === "pinned" ? group : "recent"].push(project);
  }
  for (const rows of Object.values(groups)) {
    rows.sort((a, b) => (history[b.sessionId!]?.time ?? 0) - (history[a.sessionId!]?.time ?? 0));
  }
  return groups;
}
