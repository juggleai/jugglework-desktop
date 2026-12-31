import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const project = {
  title: "夜航\n设计节", subtitle: "Night", detail: "", layout: "center", width: 1024, height: 1536,
  accent: "#ffaf63", background: "#132343", image: "", logo: "", positions: { logo: { x: 20, y: 30 } }, titleSize: 90,
};
const input = { sessionId: "ses_a", expectedRevision: 0, project, thumbnail: "data:image/jpeg;base64,/9j/2Q==" };
const id = crypto.randomUUID();
const detail = `/${id}?sessionId=ses_a`;
const list = "?sessionId=ses_a";

async function setup(history: unknown[] = []) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "designs-"));
  const path = join(root, "workspace");
  await mkdir(path);
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const id = new URL(request.url).pathname.split("/").pop();
    if (id === "message") return Response.json(history);
    if (id === "ses_missing") return new Response(null, { status: 404 });
    return Response.json({ id, directory: id === "ses_other" ? root : path });
  } });
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "owt_test_token", hostToken: "owt_host_token", configPath: join(root, "config.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: ["*"], authorizedRoots: [path],
    workspaces: [{ id: "ws", name: "Workspace", path, preset: "starter", workspaceType: "local", baseUrl: `http://127.0.0.1:${engine.port}` }],
    readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  const server = await startServer(config);
  const base = `http://127.0.0.1:${server.port}/workspace/ws/designs`;
  function request(suffix: string, body?: object) {
    return fetch(base + suffix, { method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" } });
  }
  const designs = join(path, "Designs");
  const folder = join(designs, id);
  return { request, base, config, root, designs, folder, poster: join(folder, "poster.json"), async [Symbol.asyncDispose]() {
    await server.stop();
    engine.stop(true);
    await rm(root, { recursive: true, force: true });
  } };
}

test("native design: only a live matching tool and one synthetic parent target can create once", async () => {
  const history: unknown[] = [];
  await using app = await setup(history);
  const sessionID = input.sessionId;
  const changes = { title: "夜航", visualPrompt: "Blue sea" };
  const body = { sessionId: sessionID, messageId: "assistant", callId: "c1", changes };
  const target = { id, mode: "create", revision: 0, index: 0 };
  const header = (data: object) => `[jugglework:design:v1]\n${JSON.stringify(data)}\n请生成海报`;
  const part = { sessionID, messageID: "user", type: "text", synthetic: true, text: header(target) };
  const user = { info: { sessionID, id: "user", role: "user" }, parts: [part] };
  const tool = { sessionID, messageID: "assistant", type: "tool", tool: "jugglework_design_apply", callID: "c1",
    state: { status: "running", input: { changes } } };
  const assistant = { info: { sessionID, id: "assistant", role: "assistant", parentID: "user" }, parts: [tool] };
  history.push(user, assistant);
  const apply = (patch = {}) => app.request("/apply", { ...body, ...patch });
  for (const patch of [{ id }, { changes: { ...changes, path: "../x" } }, { changes: {} }]) expect((await apply(patch)).status).toBe(400);
  for (const patch of [{ messageId: "other" }, { callId: "c2" }, { changes: { title: "替换" } }]) expect((await apply(patch)).status).toBe(403);
  for (const patch of [{ synthetic: false }, { ignored: true }, { text: header({ ...target, index: 1 }) },
    { text: header({ ...target, id: "../x" }) }, { text: header({ ...target, mode: "revise" }) }]) {
    user.parts = [{ ...part, ...patch }];
    expect((await apply()).status).toBe(403);
  }
  user.parts = [part, part];
  expect((await apply()).status).toBe(403);
  user.parts = [part];
  history.splice(1, 0, { info: { sessionID, id: "new", role: "user" }, parts: [] });
  expect((await apply()).status).toBe(403);
  history.splice(1, 1);
  const results = await Promise.all([apply(), apply()]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await results.find(r => r.ok)!.json()).toMatchObject({ turnId: "user", sessionId: sessionID, index: 0, summary: { id, revision: 1 } });
  expect(await (await app.request(detail)).json()).toMatchObject({ project: changes });

  const second = { ...project, image: "@0", logo: "@0" };
  const first = { ...project, image: input.thumbnail, logo: input.thumbnail, extraPages: [second, second], brandName: "夜航" };
  expect((await app.request(`/${id}`, { ...input, project: first, expectedRevision: 1 })).status).toBe(200);
  const revise = { ...target, mode: "revise", revision: 2 };
  part.text = header({ ...revise, index: 3 });
  expect((await apply()).status).toBe(400);
  part.text = header({ ...revise, index: 1 });
  const edit = { ...changes, positions: { title: { x: 12, y: 23 } } };
  tool.state.input.changes = edit;
  expect((await apply({ changes: edit })).status).toBe(200);
  expect((await apply({ changes: edit })).status).toBe(409);
  expect(await (await app.request(detail)).json()).toMatchObject({ summary: { revision: 3, thumbnail: input.thumbnail },
    project: { ...first, visualPrompt: edit.visualPrompt, extraPages: [{ ...second, title: edit.title,
      positions: { ...second.positions, ...edit.positions } }, second] } });
  const newId=crypto.randomUUID();
  part.text=header({...revise,revision:3,index:1,newId});
  const another={action:'create',changes:{title:'另一份作品'}};
  Object.assign(tool.state.input,another);
  expect((await apply({...another,action:'revise'})).status).toBe(403);
  const fresh=await apply(another);
  expect(fresh.status).toBe(200);
  expect(await fresh.json()).toMatchObject({mode:'create',index:0,summary:{id:newId,revision:1}});
  expect((await apply(another)).status).toBe(409);
  expect(await (await app.request(detail)).json()).toMatchObject({summary:{id,revision:3}});
});

test("designs: flat pages preserve direct same-field references and project metadata", async () => {
  await using app = await setup();
  const first = { ...project, image: input.thumbnail };
  const second = { ...project, image: "@0", logo: input.thumbnail };
  const third = { ...project, image: "@0", logo: "@1" };
  const save = (patch: object) => app.request(`/${id}`, { ...input, project: { ...first, ...patch } });
  for (const patch of [{ image: "@0" }, { templateName: "a".repeat(81) }, { brandName: "b".repeat(81) },
    { extraPages: Array(100).fill(second) }, { extraPages: [{ ...second, extraPages: [] }] },
    { extraPages: [third] }, { extraPages: [{ ...second, image: "@2" }, first] },
    { extraPages: [second, { ...third, image: "@1" }] }, { extraPages: [{ ...second, logo: "@0" }] }]) {
    expect((await save(patch)).status).toBe(400);
  }
  const fields = { templateName: "展览", brandName: "夜航", extraPages: [second, ...Array(98).fill(third)] };
  expect((await save(fields)).status).toBe(200);
  expect(await (await app.request(detail)).json()).toMatchObject({ project: { ...first, ...fields } });
});

test("designs: atomic create/update and same-revision race", async () => {
  await using app = await setup();
  const { request } = app;
  expect(await (await request(list)).json()).toEqual({ items: [] });
  const saved = await request(`/${id}`, input);
  expect(saved.status).toBe(200);
  const { summary } = await saved.json() as { summary: object };
  expect(summary).toEqual({ id, title: project.title, revision: 1, thumbnail: input.thumbnail, updatedAt: expect.any(Number) });
  expect(await (await request(detail)).json()).toEqual({ summary, project });
  expect(await (await request(list)).json()).toEqual({ items: [summary] });
  const results = await Promise.all(["one", "two"].map(title => request(`/${id}`, {
    ...input, expectedRevision: 1, project: { ...project, title },
  })));
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const winner = await results.find(r => r.ok)!.json() as { summary: { title: string; revision: number } };
  expect(winner.summary.revision).toBe(2);
  expect((await request(`/${id}`, input)).status).toBe(409);
  expect(JSON.parse(await readFile(app.poster, "utf8"))).toMatchObject({ ...winner, project: { ...project, title: winner.summary.title } });
  expect(await readdir(app.folder)).toEqual(["poster.json"]);
});

test("designs: authentication, workspace membership and session isolation", async () => {
  await using app = await setup();
  const { request, config } = app;
  expect((await fetch(app.base + list)).status).toBe(401);
  expect((await request("")).status).toBe(400);
  expect((await request("?sessionId=ses_other")).status).toBe(404);
  expect((await request(`/${id}`, { ...input, sessionId: "ses_missing" })).status).toBe(404);
  expect((await request(`/${id}`, input)).status).toBe(200);
  expect(await (await request("?sessionId=ses_b")).json()).toEqual({ items: [] });
  expect((await request(`/${id}?sessionId=ses_b`)).status).toBe(404);
  expect((await request(`/${id}`, { ...input, sessionId: "ses_b", expectedRevision: 1 })).status).toBe(404);
  config.readOnly = true;
  expect((await request(`/${id}`, input)).status).toBe(403);
  config.workspaces[0].workspaceType = "remote";
  expect((await request(list)).status).toBe(400);
});

test("designs: reject traversal, invalid data and links at every path level", async () => {
  await using app = await setup();
  const { request, root, designs, folder, poster } = app;
  expect((await request("/..%2Fescape", input)).status).toBe(400);
  for (const patch of [{ expectedRevision: -1 }, { thumbnail: "data:image/png;base64,AAAA" },
    { project: { ...project, image: "file:///private" } }, { project: { ...project, positions: { title: {} } } }]) {
    expect((await request(`/${id}`, { ...input, ...patch })).status).toBe(400);
  }
  const outside = join(root, "outside");
  await mkdir(outside);
  for (const dir of [designs, folder]) {
    await symlink(outside, dir, "dir");
    expect((await request(`/${id}`, input)).status).toBe(403);
    expect(await readdir(outside)).toEqual([]);
    await rm(dir);
    await mkdir(dir);
  }
  const target = join(outside, "file");
  await writeFile(target, "original");
  await symlink(target, poster);
  expect((await request(detail)).status).toBe(403);
  expect((await request(`/${id}`, input)).status).toBe(403);
  expect(await readFile(target, "utf8")).toBe("original");
});

test("designs: two 8 MiB originals round trip; listing uses only the summary", async () => {
  await using app = await setup();
  const data = Buffer.alloc(8 * 1024 * 1024, 75).toString("base64");
  const image = `data:image/png;base64,${data}`;
  const logo = `data:image/webp;base64,${data}`;
  const saved = await app.request(`/${id}`, { ...input, project: { ...project, image, logo } });
  expect(saved.status).toBe(200);
  const result = await (await app.request(detail)).json() as { project: typeof project };
  expect(result.project.image === image && result.project.logo === logo).toBe(true);
  const response = await app.request(list);
  const text = await response.text();
  expect(text.length).toBeLessThan(1024);
  expect(JSON.parse(text).items[0].id).toBe(id);
  const oversized = image.slice(0, -1) + "A";
  expect((await app.request(`/${id}`, { ...input, expectedRevision: 1, project: { ...project, image: oversized } })).status).toBe(400);
}, 15000);
