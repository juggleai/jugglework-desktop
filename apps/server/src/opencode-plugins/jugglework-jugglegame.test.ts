import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { JuggleWorkJuggleGame } from "./jugglework-jugglegame.js";

const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url));
const SERVICE = resolve(PLUGIN_ROOT, "../../../../modules/juggleGame/service.mjs");
const SESSION = "ses_bridge_0001";

type Project = { id: string; title: string; revision: string };
type Tool = {
  description: string;
  args: Record<string, unknown>;
  execute: (args: unknown, context?: unknown) => Promise<string>;
};

/** Runs one request through the service the way the plugin does, for setup only. */
function ask(root: string, input: Record<string, unknown>): Promise<any> {
  const child = spawn(process.execPath, [SERVICE, root], { stdio: ["pipe", "pipe", "inherit"] });
  return new Promise((resolvePromise, rejectPromise) => {
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      const message = JSON.parse(buffer.split("\n")[0]);
      child.stdin.end();
      if (message.error) rejectPromise(Object.assign(new Error(message.error), { code: message.code }));
      else resolvePromise(message.result);
    });
    child.on("error", rejectPromise);
    child.stdin.write(JSON.stringify({ id: 1, input }) + "\n");
  });
}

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

/** Creates a starter project and binds it to a conversation, as the workshop does. */
async function seeded(root: string, sessionId = SESSION): Promise<Project> {
  const created = await ask(root, { kind: "create", brief: "做一个接苹果的小游戏" });
  const project = created.project as Project;
  // Binding writes the card, so the revision to use afterwards is the one it returns.
  const bound = await ask(root, { kind: "bind", id: project.id, revision: project.revision, sessionId });
  return bound.project as Project;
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

  test("list, read, write, validate and meta round-trip through the stdio bridge", async () => {
    const root = await workspace();
    try {
      const project = await seeded(root);
      const exposed = await tools();
      const context = { directory: root, sessionID: SESSION };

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

      // A well-formed id that does not exist is still a refusal, not a read.
      const missing = JSON.parse(await exposed.jugglegame_get_game.execute({ id: "00000000-0000-4000-8000-000000000000" }, context));
      expect(missing.ok).toBe(false);
      expect(missing.code).toBe("GAME_PROJECT_MISMATCH");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a call without session identity is refused before anything is read", async () => {
    const root = await workspace();
    try {
      const project = await seeded(root);
      const exposed = await tools();

      for (const [name, args] of [
        ["jugglegame_get_game", { id: project.id }],
        ["jugglegame_read_file", { id: project.id, path: "index.html" }],
        ["jugglegame_write_files", { id: project.id, expectedRevision: project.revision, files: [{ name: "a.js", content: "x" }] }],
        ["jugglegame_validate", { id: project.id }],
      ] as const) {
        const result = JSON.parse(await exposed[name].execute(args, { directory: root }));
        expect(result.ok, name).toBe(false);
        expect(result.code, name).toBe("GAME_SESSION_UNAVAILABLE");
      }

      // Discovery still works: listing is not bound to a project.
      const listed = JSON.parse(await exposed.jugglegame_list_games.execute({}, { directory: root }));
      expect(listed.ok).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("another conversation's project and an unbound conversation are both refused", async () => {
    const root = await workspace();
    try {
      const project = await seeded(root, "ses_owner_0001");
      const exposed = await tools();

      const foreign = JSON.parse(await exposed.jugglegame_get_game.execute({ id: project.id }, { directory: root, sessionID: "ses_other_0002" }));
      expect(foreign.ok).toBe(false);
      expect(foreign.code).toBe("GAME_PROJECT_NOT_BOUND");

      const mismatch = JSON.parse(await exposed.jugglegame_get_game.execute({ id: project.id }, { directory: root, sessionID: SESSION }));
      // SESSION owns nothing here: the project belongs to ses_owner_0001, so nothing is read.
      expect(mismatch.ok).toBe(false);
      expect(mismatch.code).toBe("GAME_PROJECT_NOT_BOUND");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a project id from another workspace is refused without touching a file", async () => {
    const mine = await workspace();
    const theirs = await workspace();
    try {
      const foreignProject = await seeded(theirs);
      // This workspace has its own workshop and its own conversation, which owns another project.
      await seeded(mine, "ses_local_0001");
      const exposed = await tools();
      const card = join(theirs, "JuggleGame", "games", foreignProject.id, "game.json");
      const before = await stat(card);

      const result = JSON.parse(await exposed.jugglegame_get_game.execute({ id: foreignProject.id }, { directory: mine, sessionID: "ses_local_0001" }));
      expect(result.ok).toBe(false);
      expect(result.code).toBe("GAME_PROJECT_MISMATCH");

      const after = await stat(card);
      expect(after.mtimeMs).toBe(before.mtimeMs);
    } finally {
      await rm(mine, { recursive: true, force: true });
      await rm(theirs, { recursive: true, force: true });
    }
  });

  test("two concurrent writes on one revision produce one winner and one conflict", async () => {
    const root = await workspace();
    try {
      const project = await seeded(root);
      const exposed = await tools();
      const context = { directory: root, sessionID: SESSION };

      const write = (name: string) => exposed.jugglegame_write_files.execute({
        id: project.id, expectedRevision: project.revision,
        files: [{ name, content: "export const value = 1;\n" }],
      }, context).then(body => JSON.parse(body));

      const [left, right] = await Promise.all([write("src/left.js"), write("src/right.js")]);
      const results = [left, right];
      expect(results.filter(result => result.ok)).toHaveLength(1);
      const loser = results.find(result => !result.ok);
      expect(loser?.code).toBe("GAME_REVISION_CONFLICT");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("hostile writes are refused before the project changes", async () => {
    const root = await workspace();
    try {
      const project = await seeded(root);
      const exposed = await tools();
      const context = { directory: root, sessionID: SESSION };
      const card = join(root, "JuggleGame", "games", project.id, "game.json");
      const before = await stat(card);

      const attempts: Array<[string, Record<string, unknown>]> = [
        ["metadata is edited through the workshop, not by writing it", {
          files: [{ name: "game.json", content: "{}" }],
        }],
        ["design notes are metadata", {
          files: [{ name: "design/plan.md", content: "# plan" }],
        }],
        ["a path may not climb out of the project", {
          files: [{ name: "../escape.js", content: "x" }],
        }],
        ["an absolute path is not project-relative", {
          files: [{ name: "/escape.js", content: "x" }],
        }],
        ["200 paths is the ceiling, not a suggestion", {
          files: Array.from({ length: 201 }, (_, index) => ({ name: `bulk/${index}.js`, content: "x" })),
        }],
        ["a batch may not exceed 8 MiB", {
          files: [
            { name: "assets/one.bin", content: "a".repeat(5 * 1024 * 1024) },
            { name: "assets/two.bin", content: "a".repeat(5 * 1024 * 1024) },
          ],
        }],
      ];

      for (const [label, args] of attempts) {
        const result = JSON.parse(await exposed.jugglegame_write_files.execute({
          id: project.id, expectedRevision: project.revision, ...args,
        }, context));
        expect(result.ok, label).toBe(false);
        expect(result.code, label).toBe("GAME_FILE_REJECTED");
      }

      // Nothing above reached the disk: the card and the revision are untouched.
      const after = await stat(card);
      expect(after.mtimeMs).toBe(before.mtimeMs);
      const reread = JSON.parse(await exposed.jugglegame_get_game.execute({ id: project.id }, context));
      expect(reread.game.revision).toBe(project.revision);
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
