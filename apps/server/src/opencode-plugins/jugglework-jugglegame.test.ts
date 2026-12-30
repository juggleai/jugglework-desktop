import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { JuggleWorkJuggleGame } from "./jugglework-jugglegame.js";

const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url));
const SERVICE = resolve(PLUGIN_ROOT, "../../../../modules/juggleGame/service.mjs");
const SESSION = "ses_bridge_0001";

const fixtureEnv = {
  JUGGLEWORK_GAME_RUNTIME: "bundled",
  JUGGLEWORK_JUGGLEGAME_SERVICE: SERVICE,
  JUGGLEWORK_NODE_RUNTIME: process.execPath,
  JUGGLEWORK_UI_CONTROL_DISCOVERY: undefined,
};
const previousEnv = new Map<string, string | undefined>();

beforeEach(() => {
  // This suite seeds the bundled service; tests exercising the downloaded
  // runtime or desktop channel explicitly provide their own local bridge.
  for (const [key, value] of Object.entries(fixtureEnv)) {
    previousEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

afterEach(() => {
  for (const [key, value] of previousEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnv.clear();
});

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

async function tools(factoryContext?: unknown): Promise<Record<string, Tool>> {
  const plugin = await JuggleWorkJuggleGame(factoryContext);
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
  test("development tool calls follow installation changes without reloading the plugin", async () => {
    const root = await workspace();
    const previous = process.env.JUGGLEWORK_GAME_RUNTIME;
    const oldDiscovery = process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
    const discovery = join(root, "discovery.json");
    let installed = false;
    const calls: any[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      if (request.headers.get("authorization") !== "Bearer fixture" || new URL(request.url).pathname !== "/jugglegame/request") {
        return new Response(null, { status: 401 });
      }
      calls.push(await request.json());
      return Response.json(installed ? { ok: true, result: { projects: [{ id: "downloaded" }] } }
        : { ok: false, code: "GAME_PLUGIN_NOT_INSTALLED" });
    } });
    try {
      await seeded(root);
      process.env.JUGGLEWORK_GAME_RUNTIME = "downloaded";
      process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = discovery;
      const game = await tools({ directory: root, sessionId: SESSION }); // Also sets a valid bundled path.
      const list = game.jugglegame_list_games;
      expect(JSON.parse(await list.execute({})).code).toBe("GAME_BRIDGE_UNAVAILABLE");
      await writeFile(discovery, JSON.stringify({ baseUrl: server.url.origin, token: "fixture" }));
      expect(JSON.parse(await list.execute({})).code).toBe("GAME_PLUGIN_NOT_INSTALLED");
      installed = true;
      expect(JSON.parse(await list.execute({})).games[0].id).toBe("downloaded");
      await game.jugglegame_get_game.execute({ id: "arcade-2d" });
      expect(calls.at(-1)).toEqual({ root: await realpath(root), action: "service",
        input: { operation: { kind: "open", id: "arcade-2d" }, sessionId: SESSION } });
      installed = false;
      expect(JSON.parse(await list.execute({})).code).toBe("GAME_PLUGIN_NOT_INSTALLED");
    } finally {
      await server.stop(true);
      if (previous === undefined) delete process.env.JUGGLEWORK_GAME_RUNTIME;
      else process.env.JUGGLEWORK_GAME_RUNTIME = previous;
      if (oldDiscovery === undefined) delete process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
      else process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = oldDiscovery;
      await rm(root, { recursive: true, force: true });
    }
  });
  test("exposes exactly the authoring tools and nothing that ships or publishes", async () => {
    const exposed = Object.keys(await tools()).sort();
    expect(exposed).toEqual([
      "jugglegame_capture_cover",
      "jugglegame_export",
      "jugglegame_get_game",
      "jugglegame_initialize",
      "jugglegame_list_games",
      "jugglegame_playtest",
      "jugglegame_read_file",
      "jugglegame_search_templates",
      "jugglegame_set_status",
      "jugglegame_simulate",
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

  test("list, read, write, validate and meta use the non-Git session directory", async () => {
    const root = await workspace();
    try {
      const project = await seeded(root);
      const exposed = await tools({ directory: root, worktree: "/" });
      const context = { sessionID: SESSION };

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

      const unrelated = JSON.parse(await exposed.jugglegame_list_games.execute({}, { directory: empty, worktree: "/" }));
      expect(unrelated.code).toBe("GAME_WORKSPACE_UNAVAILABLE");
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});

describe("jugglegame_initialize", () => {
  const brief = "做一个接苹果的小游戏";

  test("only advertises explicit authoring and accepts no identity arguments", async () => {
    const tool = (await tools()).jugglegame_initialize;
    expect(Object.keys(tool.args)).toEqual(["brief", "templateId", "version"]);
    expect(tool.description).toContain("explicitly asks to create or edit a game");
    expect(tool.description).toContain("Never call for questions, advice, plugin selection alone, or ordinary chat");
  });

  test("bounds search and starter inputs before contacting the desktop", async () => {
    const { jugglegame_initialize: init, jugglegame_search_templates: search } = await tools();
    expect(Object.keys(search.args)).toEqual(["query", "limit"]);
    for (const args of [{ query: " " }, { query: "x".repeat(201) }, { limit: 0 }, { limit: 21 }, { limit: 1.5 }]) {
      await expect(search.execute({ query: brief, ...args })).rejects.toThrow();
    }
    for (const args of [{ templateId: "../bad" }, { templateId: "a".repeat(129) }, { version: "1".repeat(65) }]) {
      await expect(init.execute({ brief, ...args })).rejects.toThrow();
    }
    for (const templateId of [undefined, "blank"]) {
      expect(JSON.parse(await init.execute({ brief, templateId, version: "1.0" })).code).toBe("GAME_INVALID_TEMPLATE");
    }
  });

  test.each(["jugglegame_initialize", "jugglegame_search_templates"])("%s refuses missing runtime identity, global roots and non-directories", async name => {
    const tool = (await tools())[name];
    const args = { brief, query: brief, root: PLUGIN_ROOT, directory: PLUGIN_ROOT, sessionId: SESSION };
    for (const context of [{}, { worktree: "/" }, { directory: resolve("/") }, { directory: SERVICE }]) {
      const answer = JSON.parse(await tool.execute(args, { ...context, sessionID: SESSION }));
      expect(answer.code).toBe("GAME_WORKSPACE_UNAVAILABLE");
    }
    for (const sessionID of [" ", "../forged-session", "s".repeat(129)]) {
      const missing = JSON.parse(await tool.execute(args, { directory: PLUGIN_ROOT, sessionID }));
      expect(missing.code).toBe("GAME_SESSION_UNAVAILABLE");
    }
  });

  test("uses authenticated desktop initialization in a fresh workspace and preserves reuse and refusal", async () => {
    const root = await workspace();
    const previous = process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
    const seen: unknown[] = [];
    const game = { id: "game-1", revision: "rev-1", workspaceId: "ws-1" };
    const builtin = { id: "catch", title: "接苹果", description: "移动篮子", genre: "动作", orientation: "portrait" };
    const cloud = { ...builtin, id: "fruit", version: "2.1.0" };
    const starter = { starterTitle: builtin.title, templateId: builtin.id, fallbackReason: "Cloud unavailable" };
    let refuse = false;
    const server = createServer((request, response) => {
      let raw = "";
      request.on("data", chunk => { raw += chunk; });
      request.on("end", () => {
        const body = JSON.parse(raw);
        seen.push({ auth: request.headers.authorization, path: request.url, body });
        const result = body.action === "search-templates"
          ? { templates: [{ ...cloud, files: ["private"] }, builtin, builtin] }
          : { ...game, created: seen.length === 1, ...(seen.length === 1 ? starter : {}) };
        response.end(JSON.stringify(refuse
          ? { ok: false, code: "GAME_UNKNOWN_ACTION", error: "Unsupported" }
          : { ok: true, result: { ...result, privateData: "omit" } }));
      });
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing loopback port");
      const discovery = join(root, "ui-control.json");
      await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${address.port}`, token: "test-token" }));
      process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = discovery;
      const { jugglegame_initialize: tool, jugglegame_search_templates: search } = await tools({ directory: root, worktree: "/" });
      const context = { context: { sessionID: SESSION } };
      const forged = { root: PLUGIN_ROOT, sessionId: "forged", workspaceId: "other" };
      const call = async (options = {}) => JSON.parse(await tool.execute(
        { brief, ...options, ...forged }, context,
      ));
      expect(await call()).toEqual({ ok: true, ...game, created: true, ...starter });
      expect(seen).toEqual([{
        auth: "Bearer test-token", path: "/jugglegame/request",
        body: { root: await realpath(root), action: "initialize", input: { sessionId: SESSION, brief } },
      }]);
      const searchArgs = { query: ` ${brief} `, limit: 2, ...forged };
      expect(JSON.parse(await search.execute(searchArgs, context))).toEqual({ ok: true, templates: [cloud, builtin] });
      expect(seen.at(-1)).toEqual({
        auth: "Bearer test-token", path: "/jugglegame/request",
        body: { root: await realpath(root), action: "search-templates", input: { query: brief, limit: 2, sessionId: SESSION } },
      });
      for (const options of [{ templateId: cloud.id, version: cloud.version }, { templateId: builtin.id }, { templateId: "blank" }]) {
        expect(await call(options)).toEqual({ ok: true, ...game, created: false });
        expect(seen.at(-1)).toMatchObject({ body: { action: "initialize", input: { sessionId: SESSION, brief, ...options } } });
      }
      refuse = true;
      expect(JSON.parse(await search.execute(searchArgs, context)).code).toBe("GAME_UNKNOWN_ACTION");
      expect(await call()).toMatchObject({ ok: false, code: "GAME_UNKNOWN_ACTION" });
      expect(await stat(join(root, "JuggleGame")).catch(() => null)).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
      else process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = previous;
      await new Promise<void>(done => server.close(() => done()));
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("observation tools", () => {
  test("refuse without a desktop bridge instead of pretending to observe", async () => {
    const root = await workspace();
    const project = await seeded(root);
    delete process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
    const { jugglegame_playtest } = await tools();
    const answer = JSON.parse(await jugglegame_playtest.execute({ id: project.id }, { worktree: root, sessionId: SESSION }));
    expect(answer.ok).toBe(false);
    expect(answer.code).toBe("GAME_BRIDGE_UNAVAILABLE");
    await rm(root, { recursive: true, force: true });
  });

  test("forward to the desktop channel with the workspace path and the bound project", async () => {
    const root = await workspace();
    const project = await seeded(root);
    const seen: Array<{ auth: string; body: any }> = [];
    const server = createServer((request, response) => {
      let raw = "";
      request.on("data", chunk => { raw += chunk; });
      request.on("end", () => {
        seen.push({ auth: String(request.headers.authorization ?? ""), body: JSON.parse(raw) });
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({
          ok: true,
          result: {
            ok: true, revision: project.revision, recorded: true, ms: 900, tick: 4, over: true, winners: ["p1"],
            screenshots: [{ label: "start", size: { width: 1280, height: 720 }, data: "AAAA" }],
            timeline: Array.from({ length: 24 }, (_, index) => ({ tick: index + 1 })),
            png: "BIG-BASE64",
          },
        }));
      });
    });
    await new Promise<void>(resolvePromise => server.listen(0, "127.0.0.1", () => resolvePromise()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const discovery = join(root, "ui-control.json");
    await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${port}`, token: "secret-token" }));
    process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = discovery;
    try {
      const { jugglegame_playtest, jugglegame_simulate, jugglegame_capture_cover } = await tools();
      const played = JSON.parse(await jugglegame_playtest.execute(
        { id: project.id, actions: [{ type: "wait", ms: 100 }] },
        { directory: root, worktree: "/", sessionId: SESSION },
      ));
      expect(seen[0].auth).toBe("Bearer secret-token");
      expect(seen[0].body).toMatchObject({ root: await realpath(root), action: "playtest", input: { projectId: project.id } });
      expect(seen[0].body.input.actions).toEqual([{ type: "wait", ms: 100 }]);
      // Pixels stay in the workshop: a tool result carries labels and paths only.
      expect(played.screenshots).toEqual([{ label: "start", size: { width: 1280, height: 720 } }]);
      expect(played.png).toBeUndefined();
      expect(played.data).toBeUndefined();
      expect(played.timeline.length).toBe(20);
      expect(played.timelineTruncated).toBe(true);
      expect(played.over).toBe(true);
      expect(played.winners).toEqual(["p1"]);

      await jugglegame_simulate.execute({ id: project.id, scripts: "reference" }, { worktree: root, sessionId: SESSION });
      expect(seen[1].body.action).toBe("simulate");
      await jugglegame_capture_cover.execute({ id: project.id, orientation: "portrait" }, { worktree: root, sessionId: SESSION });
      expect(seen[2].body.action).toBe("cover");
      expect(seen[2].body.input.orientation).toBe("portrait");
    } finally {
      delete process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
      await new Promise<void>(resolvePromise => server.close(() => resolvePromise()));
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a project that is not bound never reaches the desktop channel", async () => {
    const root = await workspace();
    await seeded(root);
    const other = await seeded(root, "ses_other_0002");
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(String(request.url));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true, result: {} }));
    });
    await new Promise<void>(resolvePromise => server.listen(0, "127.0.0.1", () => resolvePromise()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const discovery = join(root, "ui-control.json");
    await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${port}`, token: "t" }));
    process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = discovery;
    try {
      const { jugglegame_simulate } = await tools();
      const answer = JSON.parse(await jugglegame_simulate.execute({ id: other.id }, { worktree: root, sessionId: SESSION }));
      expect(answer.code).toBe("GAME_PROJECT_MISMATCH");
      expect(seen).toEqual([]);
    } finally {
      delete process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
      await new Promise<void>(resolvePromise => server.close(() => resolvePromise()));
      await rm(root, { recursive: true, force: true });
    }
  });

  test("export asks the desktop to write into the workspace and reports the summary", async () => {
    const root = await workspace();
    const project = await seeded(root);
    const seen: Array<{ body: any }> = [];
    const server = createServer((request, response) => {
      let raw = "";
      request.on("data", chunk => { raw += chunk; });
      request.on("end", () => {
        seen.push({ body: JSON.parse(raw) });
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({
          ok: true,
          result: {
            exported: true, artifact: "runtime", format: "playable", revision: project.revision,
            path: join(root, "JuggleGame", "exports", project.id, "abc.html"), files: 3, bytes: 1024,
            revisionChanged: false, issues: [{ level: "warning", code: "GAME_COVER_MISSING", message: "no cover" }],
          },
        }));
      });
    });
    await new Promise<void>(resolvePromise => server.listen(0, "127.0.0.1", () => resolvePromise()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const discovery = join(root, "ui-control.json");
    await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${port}`, token: "t" }));
    process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = discovery;
    try {
      const { jugglegame_export } = await tools();
      const answer = JSON.parse(await jugglegame_export.execute(
        { id: project.id, format: "playable" },
        { worktree: root, sessionId: SESSION },
      ));
      // The agent never picks a path: the workspace owns where its exports land.
      expect(seen[0].body.action).toBe("export");
      expect(seen[0].body.input).toMatchObject({ projectId: project.id, save: "workspace", format: "playable" });
      expect(seen[0].body.input.path).toBeUndefined();
      expect(answer.ok).toBe(true);
      expect(answer.format).toBe("playable");
      expect(answer.bytes).toBe(1024);
      expect(answer.files).toBe(3);
      expect(answer.issues[0].code).toBe("GAME_COVER_MISSING");
    } finally {
      delete process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
      await new Promise<void>(resolvePromise => server.close(() => resolvePromise()));
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a desktop refusal keeps its GAME_ code", async () => {
    const root = await workspace();
    const project = await seeded(root);
    const server = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ ok: false, code: "GAME_LOGIC_UNAVAILABLE", error: "该工程没有 logic.js" }));
      });
    });
    await new Promise<void>(resolvePromise => server.listen(0, "127.0.0.1", () => resolvePromise()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const discovery = join(root, "ui-control.json");
    await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${port}`, token: "t" }));
    process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = discovery;
    try {
      const { jugglegame_simulate } = await tools();
      const answer = JSON.parse(await jugglegame_simulate.execute({ id: project.id }, { worktree: root, sessionId: SESSION }));
      expect(answer.ok).toBe(false);
      expect(answer.code).toBe("GAME_LOGIC_UNAVAILABLE");
      expect(answer.message).toContain("logic.js");
    } finally {
      delete process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY;
      await new Promise<void>(resolvePromise => server.close(() => resolvePromise()));
      await rm(root, { recursive: true, force: true });
    }
  });
});
