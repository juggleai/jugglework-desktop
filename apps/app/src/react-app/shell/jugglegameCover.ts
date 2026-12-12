/**
 * Template covers ship with the module, not with the project, so the path is fixed by the template
 * id. Kept apart from the sidebar so panels can show the same cover without pulling the list in.
 */
const covers = import.meta.glob("../../../../../modules/juggleGame/templates/*/cover.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

export const juggleGameCover = (id: string) => covers[`../../../../../modules/juggleGame/templates/${id}/cover.webp`];
