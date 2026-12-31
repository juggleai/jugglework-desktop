import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const input = {
  sessionId: "ses_user", model: { providerID: "mock", modelID: "mock/vision" }, brief: "音乐节海报",
  documentText: "地点：上海", reference: "data:image/jpeg;base64,/9j/2Q==", format: "portrait",
};
const plan = { title: "音乐节", subtitle: "", detail: "上海", layout: "center", accent: "#abcdef",
  background: "#123456", visualPrompt: "a stage at night", titleSize: 90 };

async function setup() {
  const path = await mkdtemp(join(await realpath(tmpdir()), "design-plan-"));
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const mock = { text: JSON.stringify(plan), id: "ses_plan" };
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const route = new URL(request.url).pathname;
    calls.push(`${request.method} ${route}`);
    if (request.method === "POST") bodies.push(await request.json());
    if (route === "/session") return Response.json({ id: mock.id, directory: path });
    if (route === "/session/ses_plan/message") return Response.json({ info: {}, parts: [{ type: "text", text: mock.text }] });
    if (request.method === "DELETE") return Response.json(true);
    return Response.json({ id: route.split("/").pop(), directory: route.endsWith("ses_user") ? path : tmpdir() });
  } });
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "owt_test_token", hostToken: "owt_host_token", configPath: join(path, "config.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: ["*"], authorizedRoots: [path],
    workspaces: [{ id: "ws", name: "Workspace", path, preset: "starter", workspaceType: "local", baseUrl: `http://127.0.0.1:${engine.port}` }],
    readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  const server = await startServer(config);
  function post(patch: object = {}, token = config.token, endpoint = "plan") {
    // Rejected oversized requests can leave an unread body on a pooled test connection.
    return fetch(`http://127.0.0.1:${server.port}/workspace/ws/designs/${endpoint}`, { method: "POST", keepalive: false,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(endpoint === "plan" ? { ...input, ...patch } : patch) });
  }
  return { post, config, calls, bodies, mock, async [Symbol.asyncDispose]() {
    await server.stop();
    engine.stop(true);
    await rm(path, { recursive: true, force: true });
  } };
}

test("design revise: text-only isolated prompt, bounded coordinates and target-specific patches", async () => {
  await using app = await setup();
  const { visualPrompt, ...copy } = plan;
  const page = { ...copy, width: 800, height: 900, positions: { logo: { x: 50, y: 20 } } };
  const note = { target: "title", text: "放大并移动", x: 100, y: 200 };
  const revise = (patch = {}) => app.post({ sessionId: input.sessionId, model: input.model, page,
    instruction: "", notes: [note], ...patch }, undefined, "revise");
  for (const patch of [{ page: { ...page, image: input.reference } }, { notes: [{ ...note, x: -1 }] },
    { notes: [{ ...note, y: 901 }] }, { notes: [] }]) expect((await revise(patch)).status).toBe(400);
  expect((await revise({ sessionId: "ses_other" })).status).toBe(404);
  expect(app.bodies).toHaveLength(0);
  const title = { x: 0, y: 900 };
  app.mock.text = JSON.stringify({ titleSize: 120, positions: { title } });
  expect(await (await revise()).json()).toEqual({ changes: { titleSize: 120, positions: { ...page.positions, title } } });
  expect(app.bodies[0]).toMatchObject({ permission: [{ permission: "*", pattern: "*", action: "deny" }] });
  expect((app.bodies[1] as { parts: unknown[] }).parts).toEqual([{ type: "text", text: expect.stringContaining(note.text) }]);
  for (const extra of [{ width: 10 }, { logo: "" }, { subtitle: "oops" }, { layout: "left" },
    { positions: { title: { x: 801, y: 5 } } }, { positions: { detail: title } }]) {
    app.mock.text = JSON.stringify({ titleSize: 120, ...extra });
    expect((await revise()).status).toBe(502);
    expect(app.calls.at(-1)).toBe("DELETE /session/ses_plan");
  }
  app.mock.text = JSON.stringify({ layout: "left" });
  expect((await revise({ notes: [], instruction: "左对齐" })).status).toBe(200);
});

test("design plan: isolated multimodal prompt and cleanup", async () => {
  await using app = await setup();
  const response = await app.post();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ plan });
  expect(app.calls).toEqual(["GET /session/ses_user", "POST /session", "POST /session/ses_plan/message", "DELETE /session/ses_plan"]);
  expect(app.bodies[0]).toMatchObject({ permission: [{ permission: "*", pattern: "*", action: "deny" }] });
  expect(app.bodies[1]).toMatchObject({ model: input.model, tools: { "*": false }, parts: [
    { type: "text", text: expect.stringContaining(input.documentText) }, { type: "file", mime: "image/jpeg", url: input.reference },
  ] });
  expect((await app.post({ reference: "", brief: "", format: "square" })).status).toBe(200);
  expect((app.bodies[3] as { parts: unknown[] }).parts).toHaveLength(1);
});

test("design plan: reject invalid input and unauthorized sessions before creation", async () => {
  await using app = await setup();
  expect((await app.post({}, "wrong")).status).toBe(401);
  for (const patch of [{ tools: {} }, { model: { ...input.model, extra: true } }, { format: "wide" },
    { reference: "file:///private" }, { reference: "data:image/jpeg;base64,AAAA" }, { reference: input.reference + "!" },
    { reference: "data:image/jpeg;base64," + "A".repeat(2 ** 21) }, { documentText: "a".repeat(100001) },
    { brief: " ", documentText: "", reference: "" }]) expect((await app.post(patch)).status).toBe(400);
  expect((await app.post({ brief: "a".repeat(3 * 1024 * 1024) })).status).toBe(413);
  expect((await app.post({ sessionId: "ses_other" })).status).toBe(404);
  app.config.readOnly = true;
  expect((await app.post()).status).toBe(403);
  expect(app.bodies).toHaveLength(0);
});

test("design plan: reject malformed output, clean up and protect user session", async () => {
  await using app = await setup();
  for (const text of ["private upstream error", ...[{ titleSize: 999 }, { layout: "right" }, { accent: "red" },
    { visualPrompt: "" }, { extra: true }].map(patch => JSON.stringify({ ...plan, ...patch }))]) {
    app.mock.text = text;
    const response = await app.post();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(text);
    expect(app.calls.at(-1)).toBe("DELETE /session/ses_plan");
  }
  app.mock.id = input.sessionId;
  expect((await app.post()).status).toBe(502);
  expect(app.calls.at(-1)).toBe("POST /session");
});
