import { randomUUID } from "node:crypto";
import { cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Test-only: reproduce an existing workspace from the last release before opening it.
export async function legacyProject(root, remixOf) {
  const id = randomUUID();
  const dir = path.join(root, "JuggleGame", "games", id);
  await cp(new URL(`./templates/${remixOf}/`, import.meta.url), dir, { recursive: true });
  const file = path.join(dir, "game.json");
  const card = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...card, id, title: `Legacy ${remixOf}`, titleCustomized: true, remixOf, source: "mine", status: "draft" }));
  return { kind: "open", id };
}
