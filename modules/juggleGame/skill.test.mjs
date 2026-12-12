import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const moduleRoot = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(moduleRoot, "../../apps/desktop/resources/skills/public-skills/jugglegame-authoring");

// The same set the bridge registers; a skill may not name a tool that cannot run.
const registered = new Set([
  "jugglegame_list_games",
  "jugglegame_get_game",
  "jugglegame_read_file",
  "jugglegame_write_files",
  "jugglegame_update_meta",
  "jugglegame_validate",
  "jugglegame_playtest",
  "jugglegame_simulate",
  "jugglegame_capture_cover",
  "jugglegame_export",
  "jugglegame_set_status",
]);

test("the bundled authoring skill is named and described for this module", async () => {
  const source = await readFile(path.join(skillRoot, "SKILL.md"), "utf8");
  assert.match(source, /^---\nname: jugglegame-authoring\ndescription: .+\n---\n/);
});

test("the skill never leaks upstream names, internal paths or unregistered tools", async () => {
  const source = await readFile(path.join(skillRoot, "SKILL.md"), "utf8");
  for (const forbidden of ["openmotion", "OpenGame", "opengame", "OpenMotion", "openpaas"]) {
    assert.ok(!source.includes(forbidden), "skill mentions " + forbidden);
  }
  // A publishing or community tool must not even be suggested in prose.
  assert.doesNotMatch(source, /publish|upload|community|compliance/i);
  // No absolute paths: the skill ships in a package whose install path varies.
  assert.doesNotMatch(source, /[A-Za-z]:\\|\/Users\/|\/home\/|\.asar/);
  for (const [, name] of source.matchAll(/\b(jugglegame_[a-z_]+)\b/g)) {
    assert.ok(registered.has(name), "skill names an unregistered tool: " + name);
  }
});

test("the skill documents every tool it tells the agent to use", async () => {
  const source = await readFile(path.join(skillRoot, "SKILL.md"), "utf8");
  for (const name of registered) assert.ok(source.includes(name), "skill omits " + name);
});
