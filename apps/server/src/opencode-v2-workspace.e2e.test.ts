import { expect, spyOn, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "./server.js";
import { TokenService } from "./tokens.js";
import { writeMcpWorkspaceToolPolicy } from "./mcp-workspace-tool-policy.js";
import { createSessionPendingOperationStore } from "./session-pending-operations.js";
import { createSessionRunJournal } from "./session-run-journal.js";
import { createSessionMutationCoordinator } from "./session-mutation-coordinator.js";
import type { SessionMessageReadModel, SessionMessagePageReadModel, SessionSnapshotReadModel } from "./session-read-model.js";
import type { V2WorkspaceOptions } from "./opencode-v2-workspace.js";
import type { ServerConfig } from "./types.js";

// A spawned wire peer, not an injected journal. It records methods/paths only.
// Invalid receipts model a write that the peer may or may not have committed.
const fixture = `#!/usr/bin/env bun
import { appendFileSync } from 'node:fs';
const items = new Map(), messages = new Map(), sessions = new Map(); let n = 0;
const row = (id, type, created, fields = {}) => ({id:'msg_'+id,type,time:{created},...fields});
const history = [row('idle','idle',6), row('answer','assistant',5,{agent:'build',model:{providerID:'fixture',id:'synthetic'},
  content:[{type:'text',text:'Answer'}]}), ...Array.from({length:33},(_,i)=>row('switch_'+i,'model-switched',4)),
  row('new','user',3,{text:'New'}), row('older','user',2,{text:'Older'}), row('tail','idle',1)];
const port = Number(process.argv.at(-1));
const s = Bun.serve({ hostname: '127.0.0.1', port, async fetch(r) {
  if (r.headers.get('authorization') !== 'Basic '+Buffer.from('opencode:'+process.env.OPENCODE_PASSWORD).toString('base64')) return new Response(null,{status:401});
  const url = new URL(r.url), p = url.pathname;
  appendFileSync('calls', r.method+' '+p+'\\n');
  if (p === '/api/info') return Response.json({version:'2.5.0',pid:process.pid});
  if (p === '/api/session' && r.method === 'POST') {
    const id = 'ses_'+(++n); sessions.set(id,(await r.json()).title); return Response.json({data:{id}});
  }
  if (p === '/api/session') {
    const location = {directory:process.cwd()};
    if (url.searchParams.get('order') === 'desc' || url.searchParams.has('cursor')) {
      const ids = [...sessions];
      const titles = [...sessions.values()];
      const cursor = url.searchParams.get('cursor');
      const rootRow = ([id, title]) => ({id,title,location:title === 'read-wrong-root' ? {directory:'/other'} : location,
        ...(title === 'read-child' ? {parentID:'ses_private'} : {}),
        time:{created:1,updated:2,...(title === 'read-archived' ? {archived:3} : {})}});
      const [data, next] = cursor === null ? [[{id:'ses_private'}, ...ids.slice(0, 2).map(rootRow)], 'root-page-2'] :
        cursor === 'root-page-2' ? [ids.slice(2).map(rootRow), undefined] : [[], undefined];
      if (cursor && titles.includes('read-list-duplicate')) data.push(rootRow(ids[0]));
      if (cursor && titles.includes('read-list-loop')) return Response.json({data,cursor:{next:cursor}});
      return Response.json({data,cursor:{next}});
    }
    return Response.json({data:[...Array.from({length:n},(_,i)=>({id:'ses_'+(i+1),location})),
      {id:'ses_child',parentID:'ses_1',location}, {id:'ses_private',location},
      {id:'ses_private_child',parentID:'ses_private',location}, {id:'ses_orphan',parentID:'ses_missing',location}],cursor:{}});
  }
  const [, , , sessionID, op, id] = p.split('/');
  if (sessionID === 'active') return Response.json({data:Object.fromEntries([...sessions]
    .filter(([,title])=>title !== 'read-empty').map(([id,title])=>[id,{type:title === 'read-invalid-status' ? 'unknown' : 'running'}]).concat([['ses_private',{type:'running'}]]))});
  const title = sessions.get(sessionID);
  if (!op && title) return Response.json({data:{id:sessionID,title,location:{directory:title === 'read-wrong-root' ? '/other' : process.cwd()},
    ...(title === 'read-child' ? {parentID:'ses_private'} : {}),time:{created:1,updated:2,...(title === 'read-archived' ? {archived:3} : {})}}});
  if (op === 'permission' || op === 'form') {
    const data = op === 'permission' ? {sessionID,id:'per_read',action:'read',resources:['mcp:fixture']} :
      {sessionID,id:'frm_pick',title:'Choose',fields:[{type:'string',key:'key',title:'Choose',options:[{label:'A',value:'A'}]}]};
    if (!id) return Response.json({data:sessionID === 'ses_child' ? [data] : []});
    if (sessionID !== 'ses_child' || (id !== data.id && id !== 'per_lost')) return new Response(null,{status:404});
    if (r.method === 'GET') return Response.json({data:{...data,id,state:{status:'pending'}}});
    const body = await r.json();
    if (id === 'per_lost') return Response.json({unexpected:'ambiguous receipt'});
    return new Response(null,{status:(op === 'permission' ? body.decision === 'once' : body.answer?.key === 'A') ? 204 : 400});
  }
  if (op === 'prompt') {
    const b = await r.json(), item = {sessionID,id:b.id,delivery:b.delivery,type:'user',payload:{text:b.text}};
    if (b.text === 'transcript') messages.set(b.id,{id:b.id,type:'user',text:b.text,time:{created:1}});
    else if (b.text !== 'absent') items.set(b.id,item);
    return Response.json(b.text === 'ack' ? {data:item} : {});
  }
  if (op === 'inbox' && r.method === 'GET') return Response.json({data:[...items.values()].filter(x=>x.sessionID===sessionID)});
  if (op === 'message' && !id && r.method === 'GET') {
    const cursor = url.searchParams.get('cursor'), order = url.searchParams.get('order');
    const offset = cursor === null ? 0 : Number(cursor.replace(/^wire:/,''));
    const limit = Number(url.searchParams.get('limit'));
    if ((cursor === null ? order !== 'desc' : order !== null || !/^wire:\\d+$/.test(cursor)) || !(limit >= 1 && limit <= 200))
      return new Response(null,{status:400});
    const source = title === 'read-cross-row' ? [{...history[1],sessionID:'ses_private'}] : title === 'read-repeat-row' ? [history[1],history[1]] :
      title === 'read-no-cursor' ? [history[1]] : title.startsWith('read-empty') ? [] :
      title === 'read-wide' ? Array.from({length:205},(_,i)=>row('wide_'+(204-i),'user',1,{text:'Equal timestamps'})) : history;
    const data = source.slice(offset,offset+limit);
    const next = title === 'read-empty-with-cursor' ? 'wire:1' : title === 'read-lookahead-loop' && offset === 2 ? cursor :
      data.length && title !== 'read-no-cursor' ? 'wire:'+(offset+data.length) : undefined;
    return Response.json({data,cursor:{next}});
  }
  if (op === 'message' && messages.has(id)) return Response.json({data:messages.get(id)});
  if (op === 'message') return Response.json({_tag:'MessageNotFoundError',sessionID,messageID:id,message:'absent'},{status:404});
  if (op === 'inbox' && r.method === 'DELETE') { items.delete(id); return new Response(null,{status:204}); }
  if (op === 'interrupt') return Response.json({interrupted:false});
  return new Response(null,{status:404});
}}); console.log('server listening on http://127.0.0.1:'+port);`;

async function withServer(bin: string | null | undefined, run: (f: {
  api: (method: string, path: string, body?: unknown, token?: string, signal?: AbortSignal) => Promise<Response>;
  config: ServerConfig; viewer: string; collaborator: string; calls(): Promise<string[]>; server: Awaited<ReturnType<typeof startServer>>;
}) => Promise<void>, candidateConfig: V2WorkspaceOptions["config"] = { enabled_providers: [] },
  beforeStart?: (config: ServerConfig) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "jw-command-e2e-"));
  const path = join(root, "workspace"), config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(), configPath: join(root,"server.json"),
    workspaces: [{ id: "fixture", path, workspaceType: "local", name: "Fixture", preset: "starter" }], authorizedRoots: [path],
    readOnly: false, approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
    tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty",
  };
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await mkdir(path);
    const tokens = new TokenService(config);
    const { token: viewer } = await tokens.create("viewer");
    const { token: collaborator } = await tokens.create("collaborator");
    if (bin === null) { bin = join(root, "fixture"); await writeFile(bin, fixture, { mode: 0o700 }); }
    await beforeStart?.(config);
    server = await startServer(config, {
      fileAssistantRoot: join(root,"files"),
      ...(bin !== undefined && {
        exclusiveV2Prepare: { workspaceId: "fixture", requiredPlugin: { pluginId: "fixture.prepare", tools: ["jugglework_prepare_im"] },
          async requestPrepare() { throw Error("Unexpected prepare"); } },
        workspaceCandidate: { workspaceId: "fixture", version: "2.5.0", bin, config: candidateConfig },
      }),
    });
    const url = `http://127.0.0.1:${server.port}`;
    await run({ config, viewer, collaborator, server, api: (method, p, body, token = config.token, signal) => fetch(url+p, { method, signal,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", connection: "close" }, body: JSON.stringify(body) }),
      calls: async () => (await readFile(join(path,"calls"),"utf8").catch(() => "")).trim().split("\n").filter(Boolean),
    });
  } finally { try { await server?.stop(); } finally { await rm(root,{recursive:true,force:true}); } }
}

const base = "/workspace/fixture/sessions";
const capabilities = "/workspace/fixture/session-read-capabilities";
const runsPath = "/workspace/fixture/session-runs";
const statusPath = "/workspace/fixture/opencode/session/status";
const unsupportedCoordinator = { code: "candidate_remote_read_unsupported", message: "Remote session coordinator reads are unavailable for this workspace candidate" };

test("2.4 fixture: default v1 does not advertise the candidate and keeps its coordinator reads", () => withServer(undefined, async f => {
  for (const path of [capabilities, `/w/fixture${capabilities}`]) {
    const response = await f.api("GET", path, undefined, f.viewer);
    expect(response.headers.get("cache-control")).toBe("no-store");
    assert.deepEqual(await json(response, 404), { code: "not_found", message: "Not found" });
  }
  assert.deepEqual(await json(await f.api("GET", runsPath)), { items: [] });
  assert.deepEqual(await json(await f.api("GET", `${base}/ses_empty/pending`)), { items: [] });
}));

test("2.4 fixture: discovery is authorized, exact-workspace and engine-free; coordinator reads fail closed", () => withServer(null, async f => {
  const workspace = f.config.workspaces[0]!;
  f.config.workspaces.push({ ...workspace, id: "other" }); // Same directory is not the same workspace.
  workspace.baseUrl = "http://synthetic-user:synthetic-secret@127.0.0.1:1";
  f.config.readOnly = true;
  for (const path of [capabilities, `/w/fixture${capabilities}`]) {
    const response = await f.api("GET", path, undefined, f.viewer);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
    assert.deepEqual(await json(response), { mode: "product-snapshot" });
  }
  expect((await f.api("GET", capabilities, undefined, "invalid")).status).toBe(401);
  expect((await f.api("POST", capabilities)).status).toBe(404);
  expect((await f.api("GET", capabilities + "?workspaceId=other")).status).toBe(400);
  for (const path of [capabilities.replace("/fixture/", "/other/"), capabilities.replace("/fixture/", "/rem_fixture/"),
    capabilities.replace("/fixture/", "/fixture%20/"), capabilities.replace("/fixture/", "/%FF/"),
    `/w/other${capabilities}`, `/w/%FF${capabilities}`, `/w/fixture${capabilities.replace("/fixture/", "/other/")}`]) {
    assert.deepEqual(await json(await f.api("GET", path, undefined, f.viewer), 404), { code: "not_found", message: "Not found" });
  }
  expect((await f.api("GET", runsPath, undefined, "invalid")).status).toBe(401);
  expect((await f.api("GET", runsPath, undefined, f.viewer)).status).toBe(403);
  const runs = await f.api("GET", runsPath);
  expect(runs.headers.get("cache-control")).toBe("no-store");
  assert.deepEqual(await json(runs, 501), unsupportedCoordinator);
  expect((await f.api("GET", `${base}/ses_unowned/pending`)).status).toBe(404);
  expect((await f.api("GET", `${base}/ses_unowned/pending`, undefined, f.viewer)).status).toBe(403);
  expect((await f.api("GET", `/w/other${runsPath}`)).status).toBe(404);
  expect((await f.api("GET", runsPath.replace("session-runs", "session-run-terminals"))).status).toBe(404);
  expect((await f.api("POST", `${runsPath}/ses_unowned/start`, {})).status).toBe(404);
  assert.deepEqual(await json(await f.api("GET", `${base}?limit=10000`, undefined, f.viewer)), { items: [] });
  assert.deepEqual(await json(await f.api("GET", statusPath, undefined, f.viewer)), {});
  expect(await f.calls()).toEqual([]);

  f.config.readOnly = false;
  const { path } = await createSession(f, "read-busy");
  const before = await f.calls();
  assert.deepEqual(await json(await f.api("GET", `${path}/pending`), 501), unsupportedCoordinator);
  expect((await f.api("GET", `${path.replace("/fixture/", "/other/")}/pending`)).status).toBe(404);
  expect((await f.api("GET", `${path}/pending?workspaceId=other`)).status).toBe(400);

  const originalRoots = f.config.authorizedRoots;
  const otherRoot = join(workspace.path, "different-root");
  await mkdir(otherRoot);
  const originalPath = workspace.path;
  workspace.path = otherRoot; // Still authorized, but no longer matches the binding.
  expect((await f.api("GET", capabilities)).status).toBe(403);
  workspace.path = originalPath;
  f.config.authorizedRoots = [];
  expect((await f.api("GET", capabilities)).status).toBe(403);
  expect((await f.api("GET", runsPath)).status).toBe(403);
  f.config.authorizedRoots = originalRoots;
  expect(await f.calls()).toEqual(before);
}));

test("2.4 fixture: list and activity expose only live, visible roots owned by the selected binding", () => withServer(null, async f => {
  const legacyCalls: string[] = [];
  const legacy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    legacyCalls.push(`${request.method} ${new URL(request.url).pathname}`);
    return new Response(null, { status: 500 });
  } });
  try {
    f.config.workspaces[0]!.baseUrl = legacy.url.origin;
    f.config.workspaces.push({ ...f.config.workspaces[0]!, id: "other" });
    const busy = await createSession(f, "read-busy");
    const archived = await createSession(f, "read-archived");
    const idle = await createSession(f, "read-empty");
    await createSession(f, "read-child");
    await createSession(f, "read-wrong-root");
    f.config.readOnly = true;
    const before = (await f.calls()).length;
    const roots = `${base}?limit=10000`;
    const read = (path: string, token = f.viewer) => f.api("GET", path, undefined, token);
    for (const route of [roots, statusPath]) {
      expect((await read(route, "invalid")).status).toBe(401);
      expect((await read(`/w/other${route}`)).status).toBe(404);
      expect((await read(route.replace("/fixture/", "/rem_fixture/"))).status).toBe(403);
    }
    expect((await read(`${statusPath}?directory=/other`)).status).toBe(400);
    expect((await read(`${roots}&limit=1`)).status).toBe(400);
    expect((await f.api("POST", statusPath, {})).status).toBe(404);
    for (const route of ["/opencode/session/status", "/w/fixture/opencode/session/status", `${statusPath}/`, statusPath.replace("status", "list")])
      expect((await read(route)).status).toBe(404);
    expect((await f.calls()).slice(before)).toEqual([]);

    const result = await read(roots);
    expect(result.headers.get("cache-control")).toBe("no-store");
    const { items } = await json<{ items: ProductSnapshot["session"][] }>(result);
    expect(items.map(({ id, title }) => ({ id, title }))).toEqual([{ id: busy.id, title: "read-busy" }, { id: idle.id, title: "read-empty" }]);
    assert.deepEqual(items, await Promise.all([busy.path, idle.path].map(async path => (await json<{ item: unknown }>(await read(path))).item)));
    assert.deepEqual(await json(await read(`/w/fixture${roots}`)), { items });
    for (const path of [statusPath, `/w/fixture${statusPath}`]) {
      const status = await read(path);
      expect(status.headers.get("cache-control")).toBe("no-store");
      assert.deepEqual(await json(status), { [busy.id]: { type: "busy" } });
    }
    for (const path of [archived.path, `${archived.path}/snapshot`, `${base}/ses_private`, `${base}/ses_child`]) {
      const missing = await read(path);
      expect(missing.headers.get("cache-control")).toBe("no-store");
      expect(missing.status).toBe(404);
    }
    expect(await json(await read(`${base}?limit=1`), 409)).toMatchObject({ code: "session_list_incomplete" });
    f.config.authorizedRoots = [];
    expect((await read(roots)).status).toBe(403);
    expect((await read(statusPath)).status).toBe(403);
    expect((await f.calls()).slice(before).every(call => call.startsWith("GET "))).toBe(true);
    expect(legacyCalls).toEqual([]);
  } finally { legacy.stop(true); }
}));

test("2.4 fixture: malformed or incomplete list/activity evidence never becomes a snapshot", () => withServer(null, async f => {
  const roots = `${base}?limit=10000`;
  await createSession(f, "read-invalid-status");
  expect((await f.api("GET", roots)).status).toBe(200);
  expect(await json(await f.api("GET", statusPath), 502)).toMatchObject({ code: "session_read_unavailable" });
  await createSession(f, "read-list-loop");
  await createSession(f, "read-empty");
  expect(await json(await f.api("GET", roots), 502)).toMatchObject({ code: "session_read_unavailable" });
  await createSession(f, "read-list-duplicate");
  expect(await json(await f.api("GET", roots), 502)).toMatchObject({ code: "session_read_unavailable" });
}));

test("2.4 fixture: candidate reads and remote re-enable do not adopt or deliver legacy coordinator rows", async () => {
  const legacyCalls: string[] = [];
  const legacy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    legacyCalls.push(`${request.method} ${new URL(request.url).pathname}`);
    return Response.json({});
  } });
  let pendingId: string;
  try {
    await withServer(null, async f => {
      const root = await createSession(f, "read-busy");
      expect(root.id).toBe("ses_1"); // Deliberate same-workspace and same-ID collision.
      expect(f.server.listActiveSessionRuns()).toMatchObject([{ sessionId: root.id, status: "running" }]);
      const request = (method: string, path: string, body?: unknown) => f.api(method, path, body, f.collaborator);
      const before = await f.calls();
      for (const path of [`${root.path}/pending`, runsPath]) {
        const response = await request("GET", path);
        expect(response.headers.get("cache-control")).toBe("no-store");
        assert.deepEqual(await json(response, 501), unsupportedCoordinator);
      }
      for (const path of [`${root.path}/pending/${pendingId!}/cancel`, `${root.path}/runs/start`, `${runsPath}/${root.id}/abort`, `${runsPath}/${root.id}/observe`])
        expect((await request("POST", path, {})).status).toBe(404);
      expect((await request("POST", "/remote-control/pending/enable", { enabled: true, steer: true, enqueue: true })).status).toBe(200);
      await f.server.reconcileActiveSessionRuns();
      await Bun.sleep(560); // Two default pump intervals after re-enable.
      expect(f.server.listActiveSessionRuns()).toMatchObject([{ sessionId: root.id, status: "running" }]);
      expect(await f.calls()).toEqual(before);
      expect(legacyCalls).toEqual([]);
    }, undefined, async config => {
      config.workspaces[0]!.baseUrl = legacy.url.origin;
      const store = await createSessionPendingOperationStore({ config });
      try {
        store.enableRemoteAcceptance();
        pendingId = store.create({ workspaceId: "fixture", sessionId: "ses_1", mode: "steer", prompt: "Synthetic stale input", commandCorrelationId: "synthetic-pending" }).id;
      } finally { store.close(); }
      const journal = await createSessionRunJournal({ config });
      try {
        const coordinator = createSessionMutationCoordinator({ allocateGeneration: journal.allocateGeneration, onLifecycleEvent: journal.record });
        const run = coordinator.reserveStart({ workspaceId: "fixture", sessionId: "ses_1", origin: "remote-control", startCommandCorrelationId: "synthetic-run" });
        coordinator.acceptStart({ workspaceId: "fixture", sessionId: "ses_1", runId: run.runId });
        coordinator.observe({ workspaceId: "fixture", sessionId: "ses_1", runId: run.runId, status: "running" });
      } finally { journal.close(); }
    });
  } finally { legacy.stop(true); }
});

test("2.4 fixture: selected candidate blueprints cannot enter legacy materialization", () => withServer(null, async f => {
  const path = "/workspace/fixture/blueprint/sessions/materialize";
  expect((await f.api("POST", path, {}, "invalid")).status).toBe(401);
  expect((await f.api("POST", path, {}, f.viewer)).status).toBe(403);
  const blocked = await f.api("POST", path, {});
  expect(blocked.status).toBe(409);
  expect((await blocked.json()).code).toBe("candidate_blueprint_unsupported");
  expect(await f.calls()).toEqual([]);
}));
type ProductHistory = { items: SessionMessageReadModel[]; page: SessionMessagePageReadModel };
type ProductSnapshot = SessionSnapshotReadModel & { modelPreference: unknown };
const messageIds = (items: SessionMessageReadModel[]) => items.map(row => row.info.id);
const historyBefore = (cursor: string, limit: number) => `/messages?${new URLSearchParams({ before: cursor, limit: String(limit) })}`;
async function json<T = unknown>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body as T;
}
type WorkspaceTest = Parameters<Parameters<typeof withServer>[1]>[0];
async function createSession(f: WorkspaceTest, title: string) {
  const { item } = await json<{ item: { id: string } }>(await f.api("POST", base, { title }), 201);
  return { id: item.id, path: `${base}/${item.id}`, wire: `/api/session/${item.id}` };
}

test("2.4 fixture: product detail, sparse history pagination and snapshot agree", () => withServer(null, async f => {
  const { id, path, wire } = await createSession(f, "read-busy");
  const get = async (suffix: string) => {
    const response = await f.api("GET", path + suffix, undefined, f.viewer);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return response;
  };
  const before = (await f.calls()).length;
  f.config.readOnly = true;
  const { item: detail } = await json<{ item: ProductSnapshot["session"] }>(await get(""));
  expect(detail).toMatchObject({ id, title: "read-busy", time: { created: 1, updated: 2 } });
  const latest = await json<ProductHistory>(await get("/messages?limit=1"));
  expect(latest.items).toMatchObject([{ info: { id: "msg_answer", role: "assistant", sessionID: id },
    parts: [{ type: "text", text: "Answer", sessionID: id, messageID: "msg_answer" }] }]);
  expect(latest.page.hasOlder).toBe(true);
  expect(latest.page.olderCursor).not.toContain("wire:");

  const beforeSnapshot = (await f.calls()).length;
  const { item: snapshot } = await json<{ item: ProductSnapshot }>(await get("/snapshot?limit=1&includeModelVariants=true"));
  expect((await f.calls()).slice(beforeSnapshot, beforeSnapshot + 3)).toEqual(["GET /api/session/active", `GET ${wire}`, `GET ${wire}/message`]);
  expect(snapshot).toEqual({ session: detail, status: { type: "busy" }, messages: latest.items, messagePage: latest.page, todos: [],
    modelPreference: { workspaceId: "fixture", sessionId: id, mode: "auto", model: null, revision: 0, updatedAt: 0 } });
  const earlier = await json<ProductHistory>(await get(historyBefore(snapshot.messagePage!.olderCursor!, 2)));
  expect(messageIds(earlier.items)).toEqual(["msg_older", "msg_new"]);
  expect(earlier.page).toEqual({ hasOlder: false, olderCursor: null });
  const all = await json<ProductHistory>(await get("/messages"));
  expect(all).toEqual({ items: [...earlier.items, ...latest.items], page: earlier.page });
  const calls = (await f.calls()).slice(before);
  expect(calls[0]).toBe(`GET ${wire}`);
  expect(calls).toContain("GET /api/session/active");
  expect(calls.every(call => [`GET ${wire}`, `GET ${wire}/message`, "GET /api/session/active"].includes(call))).toBe(true);

  f.config.readOnly = false;
  const { path: wide } = await createSession(f, "read-wide");
  const large = await json<ProductHistory>(await f.api("GET", wide + "/messages?limit=204"));
  expect(messageIds(large.items)).toEqual(Array.from({ length: 204 }, (_, i) => `msg_wide_${i + 1}`));
  expect(large.page.hasOlder).toBe(true);
  const last = await json<ProductHistory>(await f.api("GET", wide + historyBefore(large.page.olderCursor!, 1)));
  expect(messageIds(last.items)).toEqual(["msg_wide_0"]);
  expect(last.page).toEqual({ hasOlder: false, olderCursor: null });
}));

test("2.4 fixture: product reads reject invalid scope, continuations and upstream evidence", () => withServer(null, async f => {
  for (const suffix of ["", "/messages", "/snapshot"]) {
    const path = base + "/ses_private" + suffix;
    expect((await f.api("GET", path, undefined, "invalid")).status).toBe(401);
    expect((await f.api("GET", path, undefined, f.viewer)).status).toBe(404);
  }
  expect(await f.calls()).toEqual([]);
  const { path } = await createSession(f, "read-empty");
  const { path: second } = await createSession(f, "read-busy");
  const { page } = await json<ProductHistory>(await f.api("GET", second + "/messages?limit=1"));
  const cursor = page.olderCursor!;
  const before = await f.calls();
  for (const query of ["?limit=0", "?limit=1001", "?limit=1&limit=2", "?cursor=wire:1", "?order=asc"])
    expect((await f.api("GET", second + "/messages" + query)).status).toBe(400);
  for (const invalid of ["", "wire:1", `${cursor[0] === "X" ? "Y" : "X"}${cursor.slice(1)}`, cursor + "\n", "x".repeat(4097)])
    expect((await f.api("GET", second + historyBefore(invalid, 1))).status).toBe(400);
  expect((await f.api("GET", path + historyBefore(cursor, 1))).status).toBe(400);
  expect((await f.api("GET", second + "/snapshot?includeModelVariants=maybe")).status).toBe(400);
  expect(await f.calls()).toEqual(before);
  expect(await json<ProductHistory>(await f.api("GET", path + "/messages"))).toEqual({ items: [], page: { hasOlder: false, olderCursor: null } });
  expect((await json<{ item: ProductSnapshot }>(await f.api("GET", path + "/snapshot"))).item).toMatchObject({ status: { type: "idle" }, messages: [] });
  for (const title of ["read-cross-row", "read-repeat-row", "read-no-cursor", "read-wrong-root", "read-invalid-status"]) {
    const { path } = await createSession(f, title);
    const failure = await json<{ code: string }>(await f.api("GET", path + "/snapshot"), 502);
    expect(["history_unavailable", "session_read_unavailable"]).toContain(failure.code);
  }
  const { path: loop } = await createSession(f, "read-lookahead-loop");
  expect((await json<{ code: string }>(await f.api("GET", loop + "/messages?limit=1"), 502)).code).toBe("history_unavailable");
  const { path: falseEnd } = await createSession(f, "read-empty-with-cursor");
  expect((await json<{ code: string }>(await f.api("GET", falseEnd + "/messages"), 502)).code).toBe("history_unavailable");
}));

test("candidate routes check authorization, exact workspace and created session before engine I/O", () => withServer(null, async f => {
  expect((await f.api("POST", base, {title:"A"}, "bad")).status).toBe(401);
  expect((await f.api("POST", base, {title:"A"}, f.viewer)).status).toBe(403);
  f.config.readOnly = true;
  expect((await f.api("POST", base, {title:"A"})).status).toBe(403);
  f.config.readOnly = false;
  for (const extra of [{prompt:"not journaled"}, {engineUrl:"http://127.0.0.1:9"}, {version:"2.5.0"}])
    expect((await f.api("POST", base, {title:"A", ...extra})).status).toBe(400);
  expect((await f.api("POST", base+"?directory=/other", {title:"A"})).status).toBe(400);
  expect((await f.api("POST", base.replace("/fixture/","/rem_fixture/"), {title:"A"})).status).toBe(403);
  expect((await f.api("POST", "/w/other"+base, {title:"A"})).status).toBe(404);
  for (const p of [base+"/ses_unowned/inbox", "/workspace/fixture/opencode/api/session", "/w/fixture/opencode/api/session", "/opencode/api/session"])
    expect((await f.api("GET",p)).status).toBe(404);
  expect(await f.calls()).toEqual([]);
  const s = await f.api("POST",base,{title:"A"}); expect(s.status).toBe(201);
  const path = `${base}/${(await s.json()).item.id}`;
  const before = await f.calls();
  expect((await f.api("POST",path+"/queue",{id:"x", prompt:"ack"}, f.viewer)).status).toBe(403);
  const immediate = { origin: "local-renderer", startCommandCorrelationId: "main-window-input", prompt: { parts: [{ type: "text", text: "Synthetic input" }] } };
  for (const start of [path + "/runs/start", "/w/fixture" + path + "/runs/start"])
    expect((await f.api("POST", start, immediate)).status).toBe(404);
  f.config.workspaces.push({...f.config.workspaces[0]!, id:"other"});
  expect((await f.api("POST",path.replace("/fixture/","/other/")+"/queue",{id:"x",prompt:"ack"})).status).toBe(404);
  expect((await f.api("DELETE",path+"/inbox/nonexistent")).status).toBe(404);
  expect((await f.api("POST",base+"/ses_unowned/interrupt")).status).toBe(404);
  const original = f.config.workspaces[0]!.path;
  const allowed = join(original, "authorized");
  await mkdir(allowed); await symlink(original, join(allowed,"back"));
  f.config.authorizedRoots = [allowed]; f.config.workspaces[0]!.path = join(allowed,"back");
  expect((await f.api("GET",path+"/inbox")).status).toBe(403);
  f.config.authorizedRoots = [];
  expect((await f.api("GET",path+"/inbox")).status).toBe(403);
  expect(await f.calls()).toEqual(before);
}));

test("private preparation session is not a workspace session even on the same product server", () => withServer(null, async f => {
  const sessionId = "ses_exclusive_fixture", password = crypto.randomUUID();
  const directory = await realpath(f.config.workspaces[0]!.path);
  let calls = 0;
  const peer = Bun.serve({hostname:"127.0.0.1",port:0, fetch(request) {
    calls++;
    if (request.headers.get("authorization") !== `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`) return new Response(null,{status:401});
    const path = new URL(request.url).pathname;
    if (path === "/api/info") return Response.json({pid:42,version:"2.5.0"});
    if (path === "/api/session" && request.method === "POST") return Response.json({data:{id:sessionId}});
    if (path === `/api/session/${sessionId}` && request.method === "GET")
      return Response.json({data:{id:sessionId,title:"Private review",location:{directory},time:{created:1,updated:1}}});
    return new Response(null,{status:404});
  }});
  try {
    const binding = f.server.exclusiveV2Prepare!;
    expect(binding.registration.accept(binding.registration.credential, { pid: 42, directory, pluginId: "fixture.prepare",
      tools: ["jugglework_prepare_im"] })).toBe(true);
    const privateTurn = await binding.bind({url:peer.url.origin, username:"opencode",password,pid:42,isAlive:()=>true},
      {baseUrl:"https://fixture.invalid",userId:"fixture",organizationId:"fixture"});
    expect(privateTurn.sessionId).toBe(sessionId);
    expect((await f.api("POST",base,{title:"workspace"})).status).toBe(201);
    const before = await f.calls();
    for (const [method, suffix, body] of [["GET","/inbox"], ["POST","/queue",{id:"key",prompt:"ack"}],
      ["DELETE","/inbox/key"], ["POST","/interrupt"], ["GET","/messages"]] as const) {
      expect((await f.api(method,`${base}/${sessionId}${suffix}`,body)).status).toBe(404);
    }
    expect(await f.calls()).toEqual(before);
    expect(calls).toBe(3);
    privateTurn.close();
  } finally { peer.stop(true); }
}));

test("product retry reconciles only via inbox then exact message; cancellation prevents replay", () => withServer(null, async f => {
  const session = (await (await f.api("POST",base,{title:"test"})).json()).item.id;
  const path = `${base}/${session}`, command = (id: string, prompt: string) => f.api("POST",path+"/queue",{ id, prompt });
  for (const text of ["ack", "inbox", "transcript", "absent"]) {
    expect((await command(text,text)).status).toBe(text === "ack" ? 202 : 409);
    const n = (await f.calls()).length;
    const retry = await command(text,text);
    expect(retry.status).toBe(text === "absent" ? 409 : 202);
    if (text === "absent") expect((await retry.json()).code).toBe("outcome_unconfirmed");
    else expect(await retry.json()).toEqual({ disposition: "enqueued", admissionId: text });
    const reads = (await f.calls()).slice(n);
    expect(reads.map(r => r.split(" ")[0])).toEqual(text === "ack" ? [] : text === "inbox" ? ["GET"] : ["GET","GET"]);
    if (reads.length) expect(reads[0]).toBe(`GET /api/session/${session}/inbox`);
    if (reads.length === 2) expect(reads[1]).toMatch(/\/message\/msg_[a-f0-9]{64}$/);
    expect((await (await command(text,"different")).json()).code).toBe("request_conflict");
    const cancellation = await f.api("DELETE",`${path}/inbox/${text}`);
    expect(cancellation.status).toBe(text === "absent" ? 409 : 200);
    expect((await (await command(text,text)).json()).code).toBe("request_cancelled");
  }
  expect((await f.calls()).filter(r => r.endsWith("/prompt"))).toHaveLength(4);
}));

const binary = process.env.JW_TEST_V2_BINARY;
const readBinary = process.env.JW_TEST_V2_READ_BINARY;
const readElectron = process.env.JW_TEST_V2_READ_ELECTRON;
test.skipIf(!readBinary)("2.4 pinned v2: product GETs and actual clients recover the same session after native SSE disconnect", async () => {
  expect(Bun.CryptoHasher.hash("sha256", await Bun.file(readBinary!).arrayBuffer(), "hex")).toBe("52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815");
  // Load only leaf clients, never production App/Electron startup. The optional
  // isolated renderer mounts the real boundary without a candidate mode prop.
  const { createJuggleWorkServerClient } = await import(new URL("../../app/src/app/lib/jugglework-server.ts", import.meta.url).href);
  const { JuggleWorkApiClient } = await import(new URL("../../cli/src/api.ts", import.meta.url).href);
  const { fetchFileWindowResponse } = await import(new URL("../../desktop/electron/file-window-fetch.mjs", import.meta.url).href);
  const { createRemoteControlReadRegistrations, createRemoteSessionRootVerifier } = await import(new URL("../../desktop/electron/remote-control-read-adapters.mjs", import.meta.url).href);
  const { createManagedRuntimeClient } = await import(new URL("../../desktop/electron/managed-runtime-client.mjs", import.meta.url).href);
  const prompt = "Synthetic input for the reconnect test.", partial = "Partial ", answer = "Partial then completed offline.";
  const released = Promise.withResolvers<void>();
  const requests: { path: string; model?: string; stream?: boolean }[] = [];
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, async fetch(req) {
    const path = `${req.method} ${new URL(req.url).pathname}`;
    if (path !== "POST /v1/chat/completions") { requests.push({ path }); return new Response(null, { status: 404 }); }
    const { model, stream } = await req.json() as { model?: string; stream?: boolean };
    requests.push({ path, model, stream });
    const frame = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({
      id: "chatcmpl-reconnect", object: "chat.completion.chunk", created: 1, model: "synthetic",
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
    const bytes = new TextEncoder();
    return new Response(new ReadableStream({ async start(c) {
      c.enqueue(bytes.encode(frame({ role: "assistant", content: partial })));
      await released.promise;
      c.enqueue(bytes.encode(frame({ content: answer.slice(partial.length) }) + frame({}, "stop") + "data: [DONE]\n\n"));
      c.close();
    } }), { headers: { "content-type": "text/event-stream" } });
  } });
  const config = { model: "fixture/synthetic", small_model: "fixture/synthetic", enabled_providers: ["fixture"], provider: { fixture: {
    npm: "@opencode/ai/providers/openai-compatible", options: { baseURL: `${model.url.origin}/v1`, apiKey: "synthetic-only" },
    models: { synthetic: { name: "Synthetic model", limit: { context: 64000, output: 1024 } } },
  } } };
  try {
    await withServer(readBinary!, async f => {
      const realFetch = globalThis.fetch.bind(globalThis), wireCalls: string[] = [], productCalls: string[] = [];
      const baseUrl = `http://127.0.0.1:${f.server.port}`;
      let engine: { origin: string; authorization: string } | undefined;
      // Observe the real host transport. No responses are stubbed, and only this
      // harness can subscribe (`/api/event` is not exposed by the product API).
      const hook = spyOn(globalThis, "fetch").mockImplementation((async (input, init) => {
        const request = input instanceof Request ? input : undefined;
        const url = new URL(request?.url ?? String(input));
        const method = init?.method ?? request?.method ?? "GET";
        const authorization = new Headers(init?.headers ?? request?.headers).get("authorization");
        if (url.pathname === "/api/info" && authorization?.startsWith("Basic ")) engine = { origin: url.origin, authorization };
        if (url.origin === engine?.origin) wireCalls.push(`${method} ${url.pathname}`);
        if (url.origin === baseUrl) productCalls.push(`${method} ${url.pathname}${url.search}`);
        return realFetch(input, init);
      }) as typeof fetch);
      const disconnect = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        const app = createJuggleWorkServerClient({ baseUrl, token: f.viewer });
        expect(await app.getSessionReadCapabilities("fixture", AbortSignal.timeout(5000))).toEqual({ mode: "product-snapshot" });
        expect(await app.getSessionReadCapabilities("other", AbortSignal.timeout(5000))).toBeNull();
        expect(engine).toBeUndefined();
        const title = "Explicit synthetic reconnect title";
        const { id, path, wire } = await createSession(f, title);
        assert.ok(engine);
        const get = (suffix: string) => f.api("GET", path + suffix, undefined, f.viewer, AbortSignal.timeout(5000));
        // An engine-root row is not enough to grant workspace ownership. Create
        // an unowned root and archive another via the private fixture transport.
        const engineRequest = (method: string, route: string, body?: unknown) => realFetch(`${engine!.origin}${route}`, {
          method, headers: { authorization: engine!.authorization, "content-type": "application/json" }, body: JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
        });
        const { data: unowned } = await json<{ data: { id: string } }>(await engineRequest("POST", "/api/session", { title: "Synthetic unowned root" }));
        const archived = await createSession(f, "Synthetic archived root");
        expect((await engineRequest("PATCH", archived.wire, { archived: true })).status).toBe(204);
        const { data: archivedRow } = await json<{ data: { time: { archived: number } } }>(await engineRequest("GET", archived.wire));
        expect(archivedRow.time.archived).toBeGreaterThan(0);
        const protoTodo = await engineRequest("GET", `${wire}/todo`);
        expect(protoTodo.status).toBe(404);
        await protoTodo.body?.cancel();

        const workspaceId = f.config.workspaces[0]!.id;
        // Actual Electron leaf adapter, no rootVerified override or HTTP response shims.
        const managedRuntimeClient = createManagedRuntimeClient({ getAccess: () => ({ baseUrl, clientToken: f.collaborator }), timeoutMs: 5000 });
        const remoteOptions = { managedRuntimeClient, workspaceStore: { readWorkspaceState: () => { throw new Error("Unexpected workspace-store fallback"); } } };
        const verifyRoot = createRemoteSessionRootVerifier(remoteOptions);
        const registrations = createRemoteControlReadRegistrations(remoteOptions);
        const remoteSnapshot = registrations.find((item: { operation: string }) => item.operation === "session.snapshot");
        const remoteList = registrations.find((item: { operation: string }) => item.operation === "session.list");
        assert.ok(remoteSnapshot && remoteList);
        const snapshotArgs = remoteSnapshot.validateArguments({ workspaceId, rootSessionId: id }, 2);
        const rootBinding = { workspaceId, rootSessionId: id };
        const remoteRead = (remoteSessionBinding = rootBinding) => remoteSnapshot.execute({ arguments: snapshotArgs,
          context: { remoteSessionBinding }, payloadVersion: 2, signal: AbortSignal.timeout(5000) });
        expect(await verifyRoot(rootBinding)).toBe(true);
        for (const invalid of [unowned.id, archived.id, "ses_unknown"]) expect(await verifyRoot({ workspaceId, rootSessionId: invalid })).toBe(false);
        expect(await verifyRoot({ workspaceId: "other", rootSessionId: id })).toBe(false);
        const attemptRemote = async () => {
          const start = productCalls.length;
          await expect(remoteRead()).rejects.toMatchObject({ code: "http_error", status: 501, serverCode: "candidate_remote_read_unsupported" });
          expect(productCalls.slice(start)).toEqual([
            "GET /workspaces", `GET ${base}?limit=10000`, `GET ${path}`, `GET ${path}/snapshot?limit=200&includeModelVariants=true`, `GET ${path}/pending`,
          ]);
        };
        const feed = await realFetch(`${engine.origin}/api/event`, { headers: { authorization: engine.authorization, accept: "text/event-stream" },
          signal: AbortSignal.any([disconnect.signal, AbortSignal.timeout(12000)]) });
        expect(feed.status).toBe(200);
        expect(feed.headers.get("content-type")).toContain("text/event-stream");
        reader = feed.body!.getReader();
        const decoder = new TextDecoder();
        let pending = "";
        type Event = { type: string; data?: { sessionID?: string; assistantMessageID?: string; delta?: string } };
        const event = async (matches: (row: Event) => boolean) => {
          for (;;) {
            const end = pending.indexOf("\n\n");
            if (end < 0) {
              const chunk = await reader!.read();
              assert.ok(!chunk.done, "Native SSE ended before the expected event");
              pending += decoder.decode(chunk.value, { stream: true });
              continue;
            }
            const frame = pending.slice(0, end);
            pending = pending.slice(end + 2);
            if (!frame.startsWith("data: ")) continue;
            const row = JSON.parse(frame.slice(6)) as Event;
            if (matches(row)) return row;
          }
        };
        await event(row => row.type === "server.connected");
        const { messageId } = await json<{ messageId: string }>(await f.api("POST", path + "/inbox", { id: "initial", text: prompt, delivery: "steer" }), 202);
        const delta = await event(row => row.type === "session.text.delta" && row.data?.sessionID === id);
        expect(delta.data?.delta).toBe(partial);
        const assistantID = delta.data?.assistantMessageID;
        expect(assistantID).toMatch(/^msg_/);
        const { item: busy } = await json<{ item: ProductSnapshot }>(await get("/snapshot?limit=2"));
        expect(busy.status).toEqual({ type: "busy" });
        expect(messageIds(busy.messages)).toContain(messageId);
        expect(busy.messages.flatMap(row => row.parts).some(part => part.text === answer)).toBe(false);

        disconnect.abort();
        await reader.cancel().catch(() => undefined);
        const recoveryStart = wireCalls.length;
        f.config.readOnly = true;
        expect(await managedRuntimeClient.getJson(statusPath)).toEqual({ [id]: { type: "busy" } });
        await attemptRemote();
        // In Electron mode the model stays paused until the mounted boundary
        // has rendered busy from a real product snapshot after the disconnect.
        if (readElectron) {
          const { runSessionReadBoundary } = await import(new URL("../../desktop/scripts/session-read-boundary-harness.ts", import.meta.url).href);
          await runSessionReadBoundary({ electron: readElectron, baseUrl, clientToken: f.viewer, corsOrigins: f.config.corsOrigins,
            workspaceId: f.config.workspaces[0]!.id, sessionId: id, title, prompt, answer, release: released.resolve });
        } else released.resolve();
        const deadline = Date.now() + 10000;
        let snapshot: ProductSnapshot;
        for (;;) {
          ({ item: snapshot } = await json<{ item: ProductSnapshot }>(await get("/snapshot?limit=1")));
          if (snapshot.status.type === "idle") break;
          assert.ok(Date.now() < deadline, "Product snapshot did not converge to idle");
          await Bun.sleep(25);
        }
        expect(snapshot.session).toEqual((await json<{ item: ProductSnapshot["session"] }>(await get(""))).item);
        expect(snapshot.messages).toMatchObject([{ info: { id: assistantID, role: "assistant", sessionID: id, finish: "stop" },
          parts: [{ type: "text", text: answer, sessionID: id, messageID: assistantID }] }]);
        expect(snapshot.messagePage?.hasOlder).toBe(true);
        const older = await json<ProductHistory>(await get(historyBefore(snapshot.messagePage!.olderCursor!, 1)));
        expect(older.items).toMatchObject([{ info: { id: messageId, role: "user", sessionID: id }, parts: [{ type: "text", text: prompt }] }]);
        expect(older.page).toEqual({ hasOlder: false, olderCursor: null });
        const full = await json<ProductHistory>(await get("/messages?limit=100"));
        expect(full).toEqual({ items: [...older.items, ...snapshot.messages], page: older.page });
        expect(await json<ProductHistory>(await get("/messages?limit=100"))).toEqual(full);

        // All three consumers independently GET the same full snapshot. Use
        // the product detail, latest snapshot and paged history above as evidence.
        const expected = { item: { ...snapshot, messages: full.items, messagePage: full.page } };
        const fullSnapshotRoute = "/snapshot?limit=200";
        const olderRoute = `/messages?${new URLSearchParams({ limit: "1", before: snapshot.messagePage!.olderCursor! })}`;
        const clientStart = productCalls.length;
        const cli = new JuggleWorkApiClient(baseUrl, f.viewer, null, 5000);
        expect(await cli.getSnapshot(workspaceId, id)).toEqual(expected);

        // Supply only the window registration and access normally held by Main.
        // The actual transport authorizes the URL, fetches and projects the body.
        const entry = { workspaceId, sessionId: id, workspaceRoot: f.config.workspaces[0]!.path, tabs: [], conversation: {} };
        const windowRead = (route: string) =>
          fetchFileWindowResponse(entry, { baseUrl, clientToken: f.viewer }, baseUrl + route, { timeoutMs: 5000 }, fetch);
        const windowJson = async (suffix: string) => {
          const response = await windowRead(path + suffix);
          expect(response.status).toBe(200);
          return JSON.parse(new TextDecoder().decode(response.body));
        };
        expect(await windowJson(fullSnapshotRoute)).toEqual(expected);
        expect(await windowJson(olderRoute)).toEqual(older);
        await expect(windowRead(`${base}/ses_not_bound${fullSnapshotRoute}`)).rejects.toThrow("文件窗口会话请求不可用");

        const signal = AbortSignal.timeout(5000), options = { limit: 1, signal };
        expect(await app.getSessionSnapshot(workspaceId, id, { limit: 200, signal })).toEqual(expected);
        const appLatest = await app.getSessionSnapshot(workspaceId, id, options);
        expect(appLatest).toEqual({ item: snapshot });
        expect(await app.getSessionMessages(workspaceId, id, { ...options, before: appLatest.item.messagePage.olderCursor })).toEqual(older);
        expect(productCalls.slice(clientStart)).toEqual([
          `GET ${path}${fullSnapshotRoute}`, // CLI
          `GET ${path}${fullSnapshotRoute}`, `GET ${path}${olderRoute}`, // file window; rejected URL never fetched
          `GET ${path}${fullSnapshotRoute}`, `GET ${path}/snapshot?limit=1`, `GET ${path}${olderRoute}`, // App
        ]);

        const remoteStart = productCalls.length;
        await expect(remoteRead({ ...rootBinding, workspaceId: "other" })).rejects.toMatchObject({ code: "snapshot_required" });
        await expect(remoteRead({ ...rootBinding, rootSessionId: unowned.id })).rejects.toMatchObject({ code: "snapshot_required" });
        expect(productCalls.slice(remoteStart)).toEqual([]);
        expect(await managedRuntimeClient.getJson(statusPath)).toEqual({});
        await attemptRemote();
        const listStart = productCalls.length;
        await expect(remoteList.execute({ arguments: remoteList.validateArguments({ workspaceId }) }))
          .rejects.toMatchObject({ code: "http_error", status: 501, serverCode: "candidate_remote_read_unsupported" });
        expect(productCalls.slice(listStart)).toEqual(["GET /workspaces", `GET ${base}?limit=10000`, `GET ${statusPath}`, `GET ${runsPath}`]);

        expect(wireCalls.filter(call => call.endsWith("/prompt"))).toEqual([`POST ${wire}/prompt`]);
        const recovery = wireCalls.slice(recoveryStart);
        expect(new Set(recovery)).toEqual(new Set([`GET ${wire}`, `GET ${wire}/message`, "GET /api/session/active", "GET /api/session"]));
        expect(requests).toEqual([{ path: "POST /v1/chat/completions", model: "synthetic", stream: true }]);
        console.info(`PASS real v2.5.0: native SSE delta → disconnect before completion → GET-only busy/idle recovery (${recovery.length} upstream GETs, one prompt, two stable messages)`);
        console.info("PASS same idle snapshot (limit=200): CLI getSnapshot, file-window authorize/project, App getSessionSnapshot; older page: file window and App getSessionMessages (6 client GETs, foreign file-window URL denied before HTTP)");
        console.info("PASS Electron remote adapter over HTTP: production root verification accepts only the owned visible root; busy/idle snapshots parse, then pending returns explicit 501; session-runs independently returns 501");
      } finally {
        disconnect.abort();
        released.resolve();
        hook.mockRestore();
      }
    }, config);
  } finally { model.stop(true); }
}, readElectron ? 55_000 : 30_000);

test("workspace interaction HTTP: verified roots, exact child, auth, one settlement and no legacy fallback", () => withServer(null, async f => {
  const snap = (id:string) => `${base}/${id}/interactions/snapshot`;
  const reply = (target:string, id:string, kind = "permission") => `${base}/${target}/interactions/${id}/${kind}/reply`;
  const local = {origin:"local-renderer",commandCorrelationId:null};
  const remote = {origin:"remote-control",commandCorrelationId:"fixture",rootSessionId:"ses_1"};
  const allow = {...remote,response:"allow_once"};
  const q = reply("ses_child","frm_pick","question"), p = reply("ses_child","per_read");
  let legacyCalls = 0;
  const legacy = Bun.serve({hostname:"127.0.0.1",port:0,fetch() { legacyCalls++; return new Response(null,{status:500}); }});
  try {
  f.config.workspaces[0]!.baseUrl = legacy.url.origin;
  expect((await f.api("GET",snap("ses_private"))).status).toBe(404);
  expect(await f.calls()).toEqual([]);
  for (const title of ["first", "second"]) expect((await f.api("POST",base,{title})).status).toBe(201);
  const before = await f.calls();
  expect((await f.api("GET",snap("ses_1"),undefined,"invalid")).status).toBe(401);
  expect((await f.api("POST",p,allow,f.viewer)).status).toBe(403);
  f.config.readOnly = true;
  expect((await f.api("POST",p,allow)).status).toBe(403);
  f.config.readOnly = false;
  for (const body of [{...remote,response:"always"},{...local,response:"always"},{...allow, rootSessionId:undefined},{...allow,directory:"/other"}])
    expect((await f.api("POST",p,body)).status).toBe(400);
  for (const query of ["?directory=/other","?includeDescendants=maybe","?includeDescendants=true&includeDescendants=false"])
    expect((await f.api("GET",snap("ses_1")+query)).status).toBe(400);
  expect(await f.calls()).toEqual(before);
  for (const id of ["ses_private","ses_private_child","ses_orphan","ses_unknown"]) {
    expect(await (await f.api("GET",snap(id)+"?includeDescendants=true")).json()).toEqual({code:"session_not_found",message:"Session not found"});
    expect((await f.api("POST",reply(id,"per_read"),{...local,response:"reject"})).status).toBe(404);
  }
  for (const rootSessionId of ["ses_private","ses_child","ses_2"]) expect((await f.api("POST",p,{...allow,rootSessionId})).status).toBe(404);
  expect((await f.calls()).slice(before.length).every(call => call === 'GET /api/session')).toBe(true);
  const response = await f.api("GET",snap("ses_1")+"?includeDescendants=true",undefined,f.viewer);
  expect(response.status).toBe(200);
  const owner = {rootSessionId:"ses_1",targetSessionId:"ses_child",parentSessionId:"ses_1",ancestryPath:["ses_1","ses_child"]};
  expect((await response.json()).item).toMatchObject({permissions:[{id:"per_read",...owner}],questions:[{id:"frm_pick",...owner}]});
  expect((await f.api("GET",snap("ses_child")+"?includeDescendants=true")).status).toBe(400);
  expect((await f.api("POST",reply("ses_1","per_read"),allow)).status).toBe(404);
  expect((await f.api("POST",p.replace("/reply","/grant-reply"),allow)).status).toBe(404);
  f.config.workspaces.push({...f.config.workspaces[0]!, id:"other"});
  expect((await f.api("GET",snap("ses_child").replace("/fixture/","/other/"))).status).toBe(404);
  expect((await f.api("POST",base+"/ses_child/interrupt")).status).toBe(404);
  await writeMcpWorkspaceToolPolicy(f.config,"fixture",["fixture"]);
  expect((await (await f.api("POST",p,allow)).json()).code).toBe("permission_policy_blocked");
  await writeMcpWorkspaceToolPolicy(f.config,"fixture",[]);
  expect((await f.api("POST",q,{...remote,answers:[{questionId:"key",values:["wrong"]}]})).status).toBe(400);
  expect(await (await f.api("POST",q,{...remote,answers:[{questionId:"key",values:["A"]}]})).json()).toEqual({interactionId:"frm_pick",status:"resolved"});
  const pair = await Promise.all([f.api("POST",p,allow),f.api("POST",p,{...local,response:"allow_once"})]);
  expect(pair.map(r => r.status).sort()).toEqual([200,409]);
  const ambiguous = reply("ses_child","per_lost");
  expect((await (await f.api("POST",ambiguous,allow)).json()).code).toBe("outcome_unconfirmed");
  expect((await (await f.api("POST",ambiguous,{...local,response:"reject"})).json()).code).toBe("already_resolved");
  const calls = await f.calls();
  expect(calls.filter(s=>s.startsWith("POST") && s.endsWith("/reply"))).toEqual([
    "POST /api/session/ses_child/form/frm_pick/reply", "POST /api/session/ses_child/permission/per_read/reply", "POST /api/session/ses_child/permission/per_lost/reply",
  ]);
  expect(calls.filter(s=>s === "GET /api/info")).toHaveLength(1);
  expect(legacyCalls).toBe(0);
  } finally { legacy.stop(true); }
}));
test.skipIf(!readBinary && !binary)("2.4 pinned v2: journal and real inbox reads are distinct from the remote coordinator", async () => {
  const candidate = (readBinary ?? binary)!;
  expect(Bun.CryptoHasher.hash("sha256", await Bun.file(candidate).arrayBuffer(), "hex")).toBe("52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815");
  await withServer(candidate, async f => {
    // Drop precisely one accepted prompt response at the host transport
    // boundary. Engine, product HTTP, evidence GETs and SQLite are all real.
    const realFetch = globalThis.fetch.bind(globalThis), upstream: string[] = [];
    let loseReceipt = true;
    const hook = spyOn(globalThis,"fetch").mockImplementation((async (url, init) => {
      const response = await realFetch(url,init);
      if (typeof url === "string" && new URL(url).pathname.startsWith("/api/session")) {
        upstream.push(`${init?.method} ${new URL(url).pathname}`);
        if (loseReceipt && url.endsWith("/prompt") && response.ok) {
          loseReceipt = false;
          await response.arrayBuffer();
          throw new Error("synthetic lost receipt");
        }
      }
      return response;
    }) as typeof fetch);
    try {
    const created = await f.api("POST",base,{title:"Synthetic inbox"}); expect(created.status).toBe(201);
    const path = `${base}/${(await created.json()).item.id}`;
    const snapshot = await f.api("GET",path+"/interactions/snapshot?includeDescendants=true",undefined,f.viewer);
    expect(snapshot.status).toBe(200);
    expect((await snapshot.json()).item).toMatchObject({rootSessionId:path.split("/").pop(),includeDescendants:true,permissions:[],questions:[]});
    const input = { id:"correlation", text:"Synthetic queued text", delivery:"queue", resume:false };
    const admit = (body = input) => f.api("POST",path+"/inbox",body);
    expect((await (await admit()).json()).code).toBe("outcome_unconfirmed");
    const before = upstream.length;
    const first = await admit(); expect(first.status).toBe(202);
    const receipt = await first.json(); expect(await (await admit()).json()).toEqual(receipt);
    expect(upstream.slice(before)).toEqual([`GET /api/session/${path.split("/").pop()}/inbox`]);
    expect((await admit({...input, delivery:"steer"})).status).toBe(409);
    expect(await (await f.api("GET",path+"/inbox")).json()).toEqual({ items:[{messageId:receipt.messageId, delivery:"queue", type:"user"}] });
    const beforeCoordinatorReads = upstream.length;
    assert.deepEqual(await json(await f.api("GET", path+"/pending", undefined, f.collaborator), 501), unsupportedCoordinator);
    assert.deepEqual(await json(await f.api("GET", runsPath, undefined, f.collaborator), 501), unsupportedCoordinator);
    expect(upstream.slice(beforeCoordinatorReads)).toEqual([]);
    expect(await (await f.api("DELETE",path+"/inbox/correlation")).json()).toEqual({admissionId:"correlation", disposition:"pending_removal_requested"});
    expect(await (await f.api("GET",path+"/inbox")).json()).toEqual({items:[]});
    expect((await (await admit()).json()).code).toBe("request_cancelled");
    expect(await (await f.api("POST",path+"/interrupt")).json()).toEqual({interrupted:false});
    expect(upstream.filter(call => call.endsWith("/prompt"))).toHaveLength(1);
    } finally { hook.mockRestore(); }
  });
}, 30_000);
