import type { JuggleGameAction, JuggleGameTemplate } from "@jugglework/types/desktop-ipc";
import manifest from "../../../../../modules/juggleGame/templates/manifest.json";
import { t, type Language } from "../../i18n";

// Browsing bundled metadata does not require a writable workspace lease.
export const bundledTemplates: JuggleGameTemplate[] = manifest.templates.map(item => ({
  id: item.id, title: item.title, description: item.description, license: item.license,
  orientation: item.orientation === "landscape" ? "landscape" : "portrait",
  kind: item.kind === "kit" ? "kit" : "template", logic: item.logic === true,
}));

// A duplicate must not turn an offline starter into a download or change an open draft.
export function mergeTemplates(local: JuggleGameTemplate[], remote: JuggleGameTemplate[]) {
  const byId = new Map(bundledTemplates.map(item => [item.id, item]));
  for (const item of local) byId.set(item.id, item);
  for (const item of remote) {
    if (item.version && !byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()];
}

type CreateWorkspace = Extract<JuggleGameAction, { kind: "create-workspace" }>;
export function createFromTemplate(templates: JuggleGameTemplate[], draft: CreateWorkspace["draft"]): CreateWorkspace {
  const template = templates.find(item => item.id === draft.templateId);
  return { kind: "create-workspace", draft, version: template?.version };
}

export type CatalogCategory = string;

const genreKeys = {
  arcade: "jugglegame.genre.arcade", board: "jugglegame.genre.board",
  brick_breaker: "jugglegame.genre.brick_breaker", casual: "jugglegame.genre.casual",
  platformer: "jugglegame.genre.platformer", puzzle: "jugglegame.genre.puzzle",
  racing: "jugglegame.genre.racing", roguelike: "jugglegame.genre.roguelike",
  shooter: "jugglegame.genre.shooter", simulation: "jugglegame.genre.simulation",
  sports: "jugglegame.genre.sports", story: "jugglegame.genre.story",
  strategy: "jugglegame.genre.strategy", "tower-defense": "jugglegame.genre.tower_defense",
  other: "jugglegame.genre.other",
} as const;

function knownGenre(key: string): key is keyof typeof genreKeys {
  return Object.hasOwn(genreKeys, key);
}

export function gameGenreLabel(key: string, language: Language) {
  return t(key === "all" ? "extensions.filter_all" : genreKeys[knownGenre(key) ? key : "other"], language);
}

const genreByTemplate = new Map([
  ["arcade-2d", "arcade"],
  ["arkanoid-blocks", "brick_breaker"],
  ["tidebreaker", "racing"],
  ["tilt-temple", "puzzle"],
]);

export function gameGenre(template: JuggleGameTemplate) {
  const genre = template.genre?.trim().toLowerCase();
  if (genre === "brick-breaker") return "brick_breaker";
  return genre && knownGenre(genre) ? genre : genreByTemplate.get(template.id) ?? "other";
}

export function gameCatalog(templates: JuggleGameTemplate[], query: string, category: CatalogCategory, sort: string) {
  const needle = query.trim().toLowerCase();
  const totals = new Map([["all", 0]]);
  const items = templates.filter(item => {
    const genre = gameGenre(item);
    if (!totals.has(genre)) totals.set(genre, 0);
    if (!`${item.title} ${item.description} ${item.id} ${genre}`.toLowerCase().includes(needle)) return false;
    totals.set("all", totals.get("all")! + 1);
    totals.set(genre, totals.get(genre)! + 1);
    return category === "all" || category === genre;
  });
  if (sort === "title") items.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  return { items, counts: Array.from(totals, ([key, count]) => ({ key, count })) };
}
