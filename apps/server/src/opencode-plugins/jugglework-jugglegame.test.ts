import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { JuggleWorkJuggleGame } from "./jugglework-jugglegame.js";

const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url));
const SERVICE = resolve(PLUGIN_ROOT, "../../../../modules/juggleGame/service.mjs");

type Project = { id: string; title: string; revision: string };

/** Creates a starter project the way the workshop does, over the same stdio transport. */
function seed(root: string, brief: string): Promise<Project> {
  const child = spawn(process.execPath, [SERVICE, root], { stdio: ["pipe", "pipe", "inherit"] });
  return new Promise((resolvePromise, rejectPromise) => {
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      buffer += chunk;
      const line = buffer.split("\n")[0];
      if (!buffer.includes("\n")) return;
      const message = JSON.parse(line);
      child.stdin.end();
      if (message.error) rejectPromise(new Error(message.error));
      else resolvePromise(message.result.project as Project);
    });
    child.on("error", rejectPromise);
    child.stdin.write(JSON.stringify({ id: 1, input: { kind: "create", brief } }) + "\n");
  });
}

type Tool = {
  description: string;
  args: Record<string, unknown>;
  execute: (args: unknown, context?: unknown) => Promise<string>;
};

/** A temporary workspace; the game root appears when the service first touches it. */
async function workspace() {
  return mkdtemp(join(tmpdir(), "jugglegame-plugin-"));
}

async function tools(): Promise<Record<string, Tool>> {
  process.env.JUGGLEWORK_JUGGLEGAME_SERVICE = SERVICE;
  process.env.JUGGLEWORK_NODE_RUNTIME = process.execPath;
  const plugin = await JuggleWorkJuggleGame();
  return plugin.tool as Record<string, Tool>;
}

describe("JuggleWork JuggleGame plugin", () => {
  test("exposes exactly the authoring tools and nothing that ships or publishes", async () => {
    const exposed = Object.keys(await tools()).sort();
    expect(exposed).toEqual([
      "jugglegame_get_game",
      "jugglegame_list_games",
      "jugglegame_read_file",
      "jugglegame_set_status",
      "jugglegame_update_meta",
      "jugglegame_validate",
      "jugglegame_write_files",
    ]);
    // A tool that cannot be called cannot be talked into publishing anything.
    for (const name of exposed) {
      expect(name).not.toMatch(/publish|upload|community|audit|release|store|submit/);
    }
  });

  test("every tool documents itself and declares its arguments", async () => {
    for (const [name, tool] of Object.entries(await tools())) {
      expect(tool.description.length, name).toBeGreaterThan(40);
      expect(tool.args, name).toBeTypeOf("object");
      expect(tool.execute, name).toBeTypeOf("function");
    }
  });

  test("list, create, read, write and validate round-trip through the stdio bridge", async () => {
    const root = await workspace();
    try {
      const store = await seed(root, "做一个接苹果的小游戏");
      const project = store;
      const exposed = await tools();
      const context = { directory: root };

      const listed = JSON.parse(await exposed.jugglegame_list_games.execute({}, context));
      expect(listed.ok).toBe(true);
      expect(listed.games).toHaveLength(1);
      expect(listed.games[0].id).toBe(project.id);
      expect(listed.games[0].revision).toBe(project.revision);

      const read = JSON.parse(await exposed.jugglegame_read_file.execute({ id: project.id, path: "index.html" }, context));
      expect(read.ok).toBe(true);
      expect(read.binary).toBe(false);
      expect(read.text).toContain("<html");

      const written = JSON.parse(await exposed.jugglegame_write_files.execute({
        id: project.id,
        expectedRevision: project.revision,
        files: [{ name: "src/extra.js", content: "export const extra = 1;\n" }],
      }, context));
      expect(written.ok).toBe(true);
      expect(written.game.revision).not.toBe(project.revision);

      const stale = JSON.parse(await exposed.jugglegame_write_files.execute({
        id: project.id,
        expectedRevision: project.revision,
        files: [{ name: "src/other.js", content: "export const other = 2;\n" }],
      }, context));
      expect(stale.ok).toBe(false);
      expect(stale.code).toBe("GAME_REVISION_CONFLICT");

      const validated = JSON.parse(await exposed.jugglegame_validate.execute({ id: project.id }, context));
      expect(validated.revision).toBe(written.game.revision);
      expect(Array.isArray(validated.issues)).toBe(true);

      const metadata = JSON.parse(await exposed.jugglegame_update_meta.execute({
        id: project.id, expectedRevision: written.game.revision, title: "接苹果",
      }, context));
      expect(metadata.ok).toBe(true);
      expect(metadata.game.title).toBe("接苹果");

      const missing = JSON.parse(await exposed.jugglegame_get_game.execute({ id: "00000000-0000-4000-8000-000000000000" }, context));
      expect(missing.ok).toBe(false);
      expect(missing.code).toBe("GAME_NOT_FOUND");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("an unresolved or unrelated workspace is refused before any read", async () => {
    const exposed = await tools();
    const empty = await mkdtemp(join(tmpdir(), "jugglegame-plugin-empty-"));
    try {
      const noContext = JSON.parse(await exposed.jugglegame_list_games.execute({}, {}));
      expect(noContext.code).toBe("GAME_WORKSPACE_UNAVAILABLE");

      const unrelated = JSON.parse(await exposed.jugglegame_list_games.execute({}, { directory: empty }));
      expect(unrelated.code).toBe("GAME_WORKSPACE_UNAVAILABLE");
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});
