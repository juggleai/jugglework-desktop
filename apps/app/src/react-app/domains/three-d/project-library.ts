import { useMemo, useSyncExternalStore } from "react";

export type ProjectCard = { id: string; title: string; opened: number; description?: string };
type Library = { projects: ProjectCard[]; sessions: Record<string, string> };
const key = (workspace: string) => `juggle3d:library:v1:${JSON.stringify(workspace)}`;
const changed = "juggle3d-library-changed";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const titleLimit = 64;
export const promptLimit = 1024;
const validName = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 &&
  value.length <= titleLimit && !/[\x00-\x1f\x7f]/.test(value);

function read(workspace: string) {
  try { return localStorage.getItem(key(workspace)); } catch { return undefined; }
}

function decode(raw: string | null | undefined): Library | null {
  if (raw === null) return { projects: [], sessions: {} };
  if (!raw || raw.length > 1024 * 1024) return null;
  try {
    const { projects, sessions } = JSON.parse(raw);
    if (!Array.isArray(projects) || !sessions || typeof sessions !== "object" || Array.isArray(sessions)) return null;
    const ids = new Set<string>();
    for (const p of projects) {
      if (typeof p?.id !== "string" || !uuid.test(p.id) || ids.has(p.id) || !validName(p.title) ||
        (p.description !== undefined && typeof p.description !== "string") ||
        !Number.isSafeInteger(p.opened) || p.opened < 0 || p.opened > 8640000000000000) return null;
      ids.add(p.id);
    }
    if (!Object.values(sessions).every(id => typeof id === "string" && ids.has(id))) return null;
    return { projects, sessions };
  } catch { return null; }
}

// Match the inputs' UTF-16 limits without splitting a surrogate pair.
function truncate(value: string, limit: number) {
  return value.slice(0, limit).replace(/[\ud800-\udbff]$/, "");
}

export function projectPrompt(scope?: string) {
  if (!scope) return;
  let pair: unknown;
  try { pair = JSON.parse(scope); } catch { return; }
  if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string") return;
  const [workspace, id] = pair;
  const description = decode(read(workspace))?.projects.find(p => p.id === id)?.description;
  return description ? truncate(description, promptLimit) : undefined;
}

function chatTitle(library: Library, description: string) {
  const base = description.replace(/[\x00-\x1f\x7f\s]+/g, " ").trim();
  if (!base) throw new Error("name");
  const taken = new Set(library.projects.map(p => p.title.toLowerCase()));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : ` (${n})`;
    const title = truncate(base, titleLimit - suffix.length).trimEnd() + suffix;
    if (!taken.has(title.toLowerCase())) return title;
  }
}

function projectTitle(library: Library, value: string, except?: string) {
  const title = value.trim();
  if (!validName(title)) throw new Error("name");
  if (library.projects.some(p => p.id !== except && p.title.toLowerCase() === title.toLowerCase())) throw new Error("duplicate");
  return title;
}

function write(workspace: string, library: Library) {
  const raw = JSON.stringify(library);
  if (raw.length > 1024 * 1024) throw new Error("storage");
  localStorage.setItem(key(workspace), raw);
  window.dispatchEvent(new Event(changed));
}

export function renameProject(workspace: string, id: string, value: string) {
  const library = decode(read(workspace));
  if (!workspace || !library) throw new Error("storage");
  const card = library.projects.find(p => p.id === id);
  if (!card) throw new Error("missing");
  const title = projectTitle(library, value, id);
  if (card.title === title) return;
  card.title = title;
  write(workspace, library);
}

export function updateProjectPrompt(workspace: string, session: string, id: string, prompt: string) {
  const library = decode(read(workspace));
  const card = library?.projects.find(p => p.id === id);
  if (!library || !card || library.sessions[session] !== id || !prompt.trim() || prompt.length > promptLimit) throw Error("invalid_prompt");
  card.description = prompt.trim();
  write(workspace, library);
}

// Only a confirmed action establishes a session binding. Write both the card and
// binding in one operation so a quota failure never unlocks an empty project.
export function selectProject(workspace: string, session: string, choice: { title: string } | { id: string } | { description: string }) {
  const library = decode(read(workspace));
  if (!workspace || !session || !library) throw new Error("storage");
  let card: ProjectCard;
  if ("description" in choice) {
    const description = choice.description.trim();
    const title = chatTitle(library, description);
    card = { id: crypto.randomUUID(), title, opened: Date.now(), description };
  } else if ("title" in choice) {
    const title = projectTitle(library, choice.title);
    card = { id: crypto.randomUUID(), title, opened: Date.now() };
  } else {
    const saved = library.projects.find(p => p.id === choice.id);
    if (!saved) throw new Error("missing");
    card = { ...saved, opened: Date.now() };
  }
  write(workspace, { projects: [card, ...library.projects.filter(p => p.id !== card.id)],
    sessions: { ...library.sessions, [session]: card.id } });
  return card;
}

export function subscribe(notify: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(changed, notify);
  window.addEventListener("storage", notify);
  return () => { window.removeEventListener(changed, notify); window.removeEventListener("storage", notify); };
}

export function snapshot(workspace: string) { return read(workspace); }
export function projects(raw: string | null | undefined) { return decode(raw); }

export function useProjectLibrary(workspace?: string | null, session?: string | null) {
  const raw = useSyncExternalStore(subscribe, () => workspace && session ? read(workspace) : null, () => null);
  const library = useMemo(() => decode(raw), [raw]);
  const current = session && workspace ? library?.projects.find(p => p.id === library.sessions[session]) : undefined;
  return { library, current, scope: current ? JSON.stringify([workspace, current.id]) : undefined };
}
