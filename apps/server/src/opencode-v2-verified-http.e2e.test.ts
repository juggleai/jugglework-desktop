import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFile, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readActiveOpencodeV2DatabaseAnchor } from "./opencode-v2-database-anchor.js";
import { mainWindowFingerprint, openV2MainWindowRunJournal } from "./opencode-v2-main-window-journal.js";
import { verifiedOpencodeV2WorkspacePath } from "./opencode-v2-managed-candidate.js";
import type { VerifiedWorkspaceOptions } from "./opencode-v2-verified-workspace.js";
import { startServer, type JuggleWorkServerHandle } from "./server.js";
import { TokenService } from "./tokens.js";
import type { ServerConfig } from "./types.js";

const bin = process.env.JUGGLEWORK_TEST_V2_MANAGED_BIN;
test.skipIf(!bin || process.platform !== "darwin" || process.arch !== "arm64")(
  "pinned product HTTP: only confirmed exact roots survive a clean restart", async () => {
    const hostStateDir = await mkdtemp(join(await realpath(tmpdir()), "jw-verified-http-"));
    const path = verifiedOpencodeV2WorkspacePath(hostStateDir);
    const config: ServerConfig = { host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(),
      configPath: join(hostStateDir, "server.json"), readOnly: false, authorizedRoots: [path],
      workspaces: [{ id: "fixture", name: "fixture", preset: "starter", workspaceType: "local", path }],
      approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
      tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty" };
    const start = (action: "provision" | "reopen", workspaceId = "fixture") => startServer(config, {
      verifiedWorkspace: { action, workspaceId, hostStateDir, bin: bin! },
    });
    let server: JuggleWorkServerHandle | undefined;
    const base = "/workspace/fixture/sessions";
    const api = (method: string, route: string, body?: unknown, token = config.token) =>
      fetch(`http://127.0.0.1:${server!.port}${route}`, { method, headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body), proxy: "", keepalive: false });
    try {
      const { token: viewer } = await new TokenService(config).create("viewer");
      server = await start("provision");
      expect((await api("POST", `${base}/ses_unknown/prompt`, { requestId: crypto.randomUUID(), text: "blocked" })).status).toBe(404);
      expect((await api("POST", `${base}/ses_unknown/runs/start`, {})).status).toBe(404);
      expect((await api("GET", "/workspace/fixture/session-read-capabilities", undefined, viewer)).status).toBe(404);
      expect((await api("POST", base, { title: "Test" }, "unknown")).status).toBe(401);
      expect((await api("POST", base, { title: "Test" }, viewer)).status).toBe(403);
      expect((await api("POST", base, { title: "Test", prompt: "unsupported" })).status).toBe(400);
      const ids: string[] = [];
      for (const title of ["confirmed", "wrong scope", "no evidence", "revoked", "wrong readback"]) {
        const result = await api("POST", base, { title });
        expect(result.status).toBe(201);
        const receipt = await result.json();
        expect(receipt.started).toBe(false);
        ids.push(receipt.item.id);
      }
      await server.stop(); server = undefined;
      const candidate = new Database(join(hostStateDir, "opencode-v2-managed/runtime/db/candidate.db"), { readwrite: true, create: false });
      // Controlled synthetic history in the stopped, disposable candidate; no model or prompt run.
      try {
        candidate.query(`INSERT INTO session_message(id,session_id,type,seq,time_created,time_updated,data)
          VALUES (?,?, 'user',100,12345,12345,?)`).run("msg_fixture", ids[0]!, JSON.stringify({ id: "msg_fixture", type: "user", time: { created: 12345 }, text: "Synthetic persisted input" }));
      } finally { candidate.close(); }
      // Offline host changes only. Every target still exists in the engine DB.
      const db = new Database(join(hostStateDir, "opencode-v2-managed/host/anchor.db"), { readwrite: true, create: false });
      try {
        db.query("UPDATE verified_roots SET scope='other' WHERE id=?").run(ids[1]);
        db.query("DELETE FROM verified_roots WHERE id=?").run(ids[2]);
        db.query("UPDATE verified_roots SET revoked=1 WHERE id=?").run(ids[3]);
        db.query("UPDATE verified_roots SET created=created+1 WHERE id=?").run(ids[4]);
      } finally { db.close(); }
      config.workspaces[0].id = "other";
      await expect(start("reopen", "other")).rejects.toThrow();
      config.workspaces[0].id = "fixture";
      config.readOnly = true;
      server = await start("reopen");
      const snapshot = `${base}/${ids[0]}/snapshot?limit=100`;
      const capability = "/workspace/fixture/session-read-capabilities";
      for (const endpoint of ["/whoami", "/status", capability, snapshot]) {
        expect((await api("GET", endpoint, undefined, "unknown")).status).toBe(401);
      }
      expect((await (await api("GET", "/whoami", undefined, viewer)).json()).actor).toMatchObject({ type: "remote", scope: "viewer" });
      expect((await (await api("GET", "/whoami")).json()).actor.scope).toBe("collaborator");
      expect(await (await api("GET", "/status", undefined, viewer)).json()).toEqual({ readOnly: true, workspaceCount: 1,
        workspace: { id: "fixture", path, workspaceType: "local" }, authorizedRoots: [path],
        server: { host: "127.0.0.1", port: server.port, configPath: config.configPath } });
      expect(await (await api("GET", capability, undefined, viewer)).json()).toEqual({ mode: "product-snapshot" });
      const read = await api("GET", snapshot, undefined, viewer);
      expect(read.status).toBe(200);
      expect((await read.json()).item).toMatchObject({ session: { id: ids[0] }, status: { type: "idle" },
        messages: [{ info: { id: "msg_fixture", role: "user" }, parts: [{ type: "text", text: "Synthetic persisted input" }] }],
        messagePage: { hasOlder: false, olderCursor: null }, todos: [] });
      for (const suffix of ["", "?limit=1", "?limit=100&limit=100", "?limit=100&engine=v2"]) {
        expect((await api("GET", `${base}/${ids[0]}/snapshot${suffix}`, undefined, viewer)).status).toBe(400);
      }
      for (const id of ids.slice(1)) expect((await api("GET", `${base}/${id}/snapshot?limit=100`, undefined, viewer)).status).toBe(404);
      const response = await api("GET", `${base}/${ids[0]}`, undefined, viewer);
      expect(response.status).toBe(200);
      expect((await response.json()).item).toMatchObject({ title: "confirmed", id: ids[0], directory: path });
      for (const id of ids.slice(1)) expect((await api("GET", `${base}/${id}`)).status).toBe(404);
      expect((await api("POST", base, { title: "read only" })).status).toBe(403);
      expect((await api("POST", `${base}/${ids[0]}/prompt`, { requestId: "r1", text: "blocked" })).status).toBe(404);
      for (const [method, route] of [["GET", base], ["GET", `${base}/${ids[0]}/messages`], ["POST", `${base}/${ids[0]}/queue`],
        ["GET", `/workspace/rem_fixture/sessions/${ids[0]}`], ["GET", `/w/fixture${base}/${ids[0]}`],
        ["POST", "/workspace/fixture/blueprint/sessions/materialize"], ["GET", "/workspace/fixture/opencode/session/status"],
        ["GET", "/opencode/session"]]) expect((await api(method, route)).status).toBe(404);
      // An ancestor still authorizes ordinary root detail, but is too broad for Desktop isolation.
      config.authorizedRoots = [hostStateDir];
      for (const route of [snapshot, capability, "/status"]) expect((await api("GET", route, undefined, viewer)).status).toBe(404);
      config.authorizedRoots = [];
      for (const route of [snapshot, capability, "/status"]) expect((await api("GET", route, undefined, viewer)).status).toBe(404);
      expect((await api("GET", `${base}/${ids[0]}`)).status).toBe(404);
    } finally { try { await server?.stop(); } finally { await rm(hostStateDir, { recursive: true, force: true }); } }
  }, 60_000);

test.skipIf(!bin || process.platform !== "darwin" || process.arch !== "arm64")("fixture prompt: one real text turn, viewer snapshot and no replay", async () => {
  const hostStateDir = await mkdtemp(join(await realpath(tmpdir()), "jw-verified-turn-"));
  const path = verifiedOpencodeV2WorkspacePath(hostStateDir);
  const requests: unknown[] = [];
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json();
    requests.push([req.method, new URL(req.url).pathname, body.model, body.tools ?? []]);
    const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "chatcmpl-test", model: "text", created: 1,
      object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(chunk({ role: "assistant", content: "Fixture reply" }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(),
    configPath: join(hostStateDir, "server.json"), readOnly: false, authorizedRoots: [path],
    workspaces: [{ id: "fixture", name: "fixture", preset: "starter", workspaceType: "local", path }],
    approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
    tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty" };
  let server: JuggleWorkServerHandle | undefined;
  try {
    server = await startServer(config, { verifiedWorkspace: { action: "provision", workspaceId: "fixture", hostStateDir, bin: bin!, localModelPort: model.port! } });
    const { token: viewer } = await new TokenService(config).create("viewer");
    const api = (suffix: string, body?: unknown, token = config.token) => fetch(`http://127.0.0.1:${server!.port}/workspace/fixture/sessions${suffix}`, {
      method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body), proxy: "", keepalive: false });
    const { item } = await (await api("", { title: "Verified turn" })).json();
    const prompt = `/${item.id}/prompt`, input = { requestId: crypto.randomUUID(), text: "Answer with fixture text" };
    expect((await api(`/${item.id}/runs/start`, {})).status).toBe(404);
    expect((await api(prompt, input, viewer)).status).toBe(403);
    expect((await api(prompt, { ...input, model: "override" })).status).toBe(400);
    expect((await api("/ses_unknown/prompt", input)).status).toBe(409);
    const send = await api(prompt, input);
    expect(send.status).toBe(202);
    expect(await send.json()).toEqual({ accepted: true });
    expect((await api(prompt, input)).status).toBe(202);
    expect((await api(prompt, { ...input, text: "changed" })).status).toBe(409);
    const snapshot = `/${item.id}/snapshot?limit=100`;
    let messages = [];
    for (let i = 0; i < 40; i++) {
      messages = (await (await api(snapshot, undefined, viewer)).json()).item.messages;
      if (JSON.stringify(messages).includes("Fixture reply")) break;
      await Bun.sleep(100);
    }
    expect(messages).toContainEqual(expect.objectContaining({ info: expect.objectContaining({ role: "assistant" }), parts: expect.arrayContaining([expect.objectContaining({ text: "Fixture reply" })]) }));
    // Simulate a committed reservation without a committed acknowledgement.
    const ledger = new Database(join(hostStateDir, "opencode-v2-managed/host/anchor.db"), { readwrite: true });
    try { expect(ledger.query("UPDATE verified_prompts SET confirmed=0 WHERE request=?").run(input.requestId).changes).toBe(1); }
    finally { ledger.close(); }
    expect((await api(prompt, input)).status).toBe(409);
    await server.stop(); server = undefined;
    const newMode = { action: "reopen", workspaceId: "fixture", hostStateDir, bin: bin!,
      reopenMainWindowRuns: { loopbackFixturePort: model.port! } } as const;
    await expect(startServer(config, { verifiedWorkspace: newMode })).rejects.toThrow("binding denied");
    config.readOnly = true;
    await expect(startServer(config, { verifiedWorkspace: { action: "reopen", workspaceId: "fixture", hostStateDir, bin: bin!, mainWindowRuns: {} } })).rejects.toThrow("binding denied");
    server = await startServer(config, { verifiedWorkspace: { action: "reopen", workspaceId: "fixture", hostStateDir, bin: bin! } });
    expect((await api(prompt, input)).status).toBe(404);
    expect(JSON.stringify((await (await api(snapshot, undefined, viewer)).json()).item.messages)).toContain("Fixture reply");
    expect(requests).toEqual([["POST", "/v1/chat/completions", "text", []]]);
  } finally { try { await server?.stop(); } finally { model.stop(true); await rm(hostStateDir, { recursive: true, force: true }); } }
}, 60_000);

test.skipIf(!bin || process.platform !== "darwin" || process.arch !== "arm64")("verified product runs: exact retry, read-only reopen and opt-in writable reopen", async () => {
  const hostStateDir = await mkdtemp(join(await realpath(tmpdir()), "jw-verified-runs-"));
  const path = verifiedOpencodeV2WorkspacePath(hostStateDir);
  const requests: { method: string; path: string; auth: string | null; model: unknown; tools: unknown; messages: unknown }[] = [];
  const releaseFirst = Promise.withResolvers<void>();
  const releaseSecond = Promise.withResolvers<void>();
  const releaseThird = Promise.withResolvers<void>();
  const firstModelRequest = Promise.withResolvers<void>();
  const secondModelRequest = Promise.withResolvers<void>();
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json();
    requests.push({ method: req.method, path: new URL(req.url).pathname, auth: req.headers.get("authorization"),
      model: body.model, tools: body.tools ?? [], messages: body.messages });
    const turn = requests.length;
    if (turn === 1) {
      firstModelRequest.resolve();
      await releaseFirst.promise;
    }
    if (turn === 2) {
      secondModelRequest.resolve();
      await releaseSecond.promise;
    }
    if (turn === 3) await releaseThird.promise;
    const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: `chatcmpl-turn-${turn}`, model: "text", created: 1,
      object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(chunk({ role: "assistant", content: `Synthetic answer ${turn}` }, null) + chunk({}, "stop") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  } });
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(),
    configPath: join(hostStateDir, "server.json"), readOnly: false, authorizedRoots: [path],
    workspaces: [{ id: "fixture", name: "fixture", preset: "starter", workspaceType: "local", path }],
    approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
    tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty" };
  const open = (action: VerifiedWorkspaceOptions["action"], mainWindowRuns?: VerifiedWorkspaceOptions["mainWindowRuns"]) =>
    startServer(config, { verifiedWorkspace: { action, mainWindowRuns, workspaceId: "fixture", hostStateDir, bin: bin! } });
  const openWritable = () => startServer(config, { verifiedWorkspace: { action: "reopen", workspaceId: "fixture", hostStateDir, bin: bin!,
    reopenMainWindowRuns: { loopbackFixturePort: model.port! } } });
  let server: JuggleWorkServerHandle | undefined;
  const base = "/workspace/fixture/sessions";
  const api = (method: string, route: string, body?: unknown, token = config.token) =>
    fetch(`http://127.0.0.1:${server!.port}${route}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body), proxy: "", keepalive: false, signal: AbortSignal.timeout(10_000) });
  const text = (turn: number) => `Synthetic question ${turn}`;
  const input = (turn: number) => ({ origin: "local-renderer", startCommandCorrelationId: `fixture-${turn}`,
    whenBusy: "reject", prompt: { parts: [{ type: "text", text: text(turn) }] } });
  const anchorPath = join(hostStateDir, "opencode-v2-managed/host/anchor.db");
  try {
    server = await open("provision", { localModelPort: model.port! });
    const { token: viewer } = await new TokenService(config).create("viewer");
    const newRoot = async (title: string) => {
      const response = await api("POST", base, { title });
      expect(response.status).toBe(201);
      return (await response.json()).item.id;
  };
    const sessionId = await newRoot("Multi-turn root"), otherRoot = await newRoot("Unrelated root"), unowned = await newRoot("Engine-only root");
    const root = `${base}/${sessionId}`, start = `${root}/runs/start`, snapshotUrl = `${root}/snapshot?limit=100`;
    const readCapability = "/workspace/fixture/session-read-capabilities";
    expect((await api("GET", readCapability, undefined, "unknown")).status).toBe(401);
    expect(await (await api("GET", readCapability, undefined, viewer)).json()).toEqual({ mode: "product-snapshot" });
    expect((await api("GET", `${base}/ses_unowned/snapshot?limit=100`, undefined, viewer)).status).toBe(404);
    const before = await (await api("GET", snapshotUrl, undefined, viewer)).json();
    expect(before.item).toMatchObject({ session: { id: sessionId }, messages: [] });
    expect((await api("POST", start, input(1), "unknown")).status).toBe(401);
    expect((await api("POST", start, input(1), viewer)).status).toBe(403);
    expect((await api("POST", `${start}?engine=v2`, input(1))).status).toBe(400);
    expect((await api("POST", start, { ...input(1), prompt: { ...input(1).prompt, tools: { bash: true } } })).status).toBe(400);
    expect((await api("POST", start, { ...input(1), whenBusy: "enqueue" })).status).toBe(400);
    expect((await api("POST", `${base}/ses_unowned/runs/start`, input(1))).status).toBe(404);
    expect((await api("POST", `${root}/prompt`, {})).status).toBe(404);
    expect(requests).toHaveLength(0);

    const hostLedger = new Database(anchorPath, { readonly: true });
    const binding = readActiveOpencodeV2DatabaseAnchor(hostLedger)!;
    hostLedger.close();
    // Simulate an interruption after reserving a request but before the only send.
    const journal = await openV2MainWindowRunJournal({ path: anchorPath, workspaceId: "fixture", binding, initialize: false });
    const lost = journal.reserve({ sessionId: otherRoot, requestId: input(3).startCommandCorrelationId }, mainWindowFingerprint(text(3))).run;
    journal.close();
    const readActive = async (id: string) => {
      const journal = await openV2MainWindowRunJournal({ path: anchorPath, workspaceId: "fixture", binding, readOnly: true });
      try { return journal.readActive(id); } finally { journal.close(); }
    };
    const otherSnapshot = await api("GET", `${base}/${otherRoot}/snapshot?limit=100`, undefined, viewer);
    expect(otherSnapshot.status).toBe(200);
    expect((await otherSnapshot.json()).item).toMatchObject({ status: { type: "idle" }, messages: [] });
    const uncertain = await api("POST", `${base}/${otherRoot}/runs/start`, input(3));
    expect(uncertain.status).toBe(409);
    expect(await uncertain.json()).toMatchObject({ code: "outcome_unconfirmed", details: { runId: lost.runId } });
    const blocked = await api("POST", `${base}/${otherRoot}/runs/start`, input(4));
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ code: "session_busy" });
    expect(await readActive(otherRoot)).toEqual(lost);
    expect(requests).toHaveLength(0);

    const begin = async (turn: number) => {
      const response = await api("POST", start, input(turn));
      expect(response.status).toBe(202);
      const result = await response.json();
      expect(result).toMatchObject({ disposition: "started", run: { workspaceId: "fixture", sessionId,
        revision: 2, origin: "local-renderer", startCommandCorrelationId: `fixture-${turn}`,
        status: "starting", observedActive: false, activeObservedAt: null,
        abortCommandCorrelationId: null, abortRequestedAt: null } });
      expect(result.run.runId).toMatch(/^[a-f0-9-]+$/);
      expect(result.run.generation).toBeGreaterThan(0);
      expect(result.run.startedAt).toBeGreaterThan(0);
      expect(result.run.updatedAt).toBeGreaterThanOrEqual(result.run.startedAt);
      return result;
    };
    const first = await begin(1);
    await Promise.race([firstModelRequest.promise, Bun.sleep(8_000).then(() => { throw new Error("First model request did not arrive"); })]);
    const activeList = await api("GET", `${base}?roots=true&limit=200`, undefined, viewer);
    expect(activeList.status).toBe(200);
    expect((await activeList.json()).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: sessionId, status: { type: "busy" } }),
      expect.objectContaining({ id: otherRoot, status: { type: "idle" } }),
    ]));
    const firstUrl = `${root}/runs/${first.run.runId}`;
    const abortBody = { abortCommandCorrelationId: "synthetic-stop" };
    expect(await begin(1)).toEqual(first);
    const conflict = await api("POST", start, { ...input(2), startCommandCorrelationId: input(1).startCommandCorrelationId });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "request_conflict" });
    const busy = await api("POST", start, input(2));
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: "session_busy" });
    const waitForSnapshot = async (turn: number) => {
      const deadline = Date.now() + 8_000;
      let snapshot;
      do {
        const response = await api("GET", snapshotUrl, undefined, viewer);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        snapshot = (await response.json()).item;
        if (snapshot.status.type === "idle" && JSON.stringify(snapshot.messages).includes(`Synthetic answer ${turn}`)) return snapshot;
        await Bun.sleep(50);
      } while (Date.now() < deadline);
      throw new Error(`Snapshot did not show the response to turn ${turn}`);
    };
    const readEnd = async (run: { runId: string; generation: number; startedAt: number }, turn: number) => {
      const response = await api("GET", `${root}/runs/${run.runId}`, undefined, viewer);
      expect(response.status).toBe(200);
      const observed = (await response.json()).item;
      expect(observed).toMatchObject({ workspaceId: "fixture", sessionId, runId: run.runId, generation: run.generation, startedAt: run.startedAt,
        state: "completed", requestId: `fixture-${turn}` });
      expect(observed.messageId).toMatch(/^msg_/);
      return observed;
    };
    releaseFirst.resolve();
    await waitForSnapshot(1);
    const beforeSecond = await readActive(sessionId);
    expect(beforeSecond?.runId).toBe(first.run.runId);
    expect(beforeSecond?.terminal).toBeNull();
    const second = await begin(2);
    await Promise.race([secondModelRequest.promise, Bun.sleep(8_000).then(() => { throw new Error("Second model request did not arrive"); })]);
    expect(second.run.runId).not.toBe(first.run.runId);
    expect(second.run.generation).toBeGreaterThan(first.run.generation);
    expect((await api("GET", firstUrl, undefined, "unknown")).status).toBe(401);
    expect((await api("GET", `${base}/${otherRoot}/runs/${first.run.runId}`, undefined, viewer)).status).toBe(404);
    expect((await api("GET", `/workspace/other/sessions/${sessionId}/runs/${first.run.runId}`, undefined, viewer)).status).toBe(404);
    // The pinned engine interrupt is session-wide. Neither a stale nor the
    // current run's product URL may forward it while the next turn is active.
    const secondAbort = `${root}/runs/${second.run.runId}/abort`;
    expect((await api("POST", `${firstUrl}/abort`, abortBody)).status).toBe(404);
    expect((await api("POST", secondAbort, abortBody)).status).toBe(404);
    expect((await api("POST", secondAbort, abortBody, viewer)).status).toBe(404);
    expect((await api("POST", `${root}/interrupt`, abortBody)).status).toBe(404);
    const firstEnd = await readEnd(first.run, 1);
    expect(firstEnd.revision).toBe(3);
    const terminalRetry = await api("POST", start, input(1));
    expect(terminalRetry.status).toBe(409);
    expect(await terminalRetry.json()).toMatchObject({ code: "run_already_terminal", details: { runId: first.run.runId, state: "completed" } });
    releaseSecond.resolve();
    const beforeRestart = await waitForSnapshot(2);
    const secondEnd = await readEnd(second.run, 2);
    expect(secondEnd.messageId).not.toBe(firstEnd.messageId);
    const ownerObservation = await api("GET", `${root}/runs/${second.run.runId}`);
    expect(ownerObservation.status).toBe(200);
    expect(await ownerObservation.json()).toEqual({ item: secondEnd });
    expect(JSON.stringify(beforeRestart.messages)).toContain("Synthetic answer 1");
    const beforeReopen = await readActive(sessionId);
    expect(beforeReopen?.runId).toBe(second.run.runId);
    expect(beforeReopen?.terminal).toBeNull();
    expect(requests.map(({ method, path, model, tools }) => [method, path, model, tools])).toEqual([
      ["POST", "/v1/chat/completions", "text", []], ["POST", "/v1/chat/completions", "text", []],
    ]);
    expect(JSON.stringify(requests[1]!.messages)).toContain(text(1));
    expect(JSON.stringify(requests[1]!.messages)).toContain(text(2));

    await server.stop(); server = undefined;
    const withoutOwnership = new Database(anchorPath, { readwrite: true, create: false });
    try { expect(withoutOwnership.query("DELETE FROM verified_roots WHERE id=?").run(unowned).changes).toBe(1); }
    finally { withoutOwnership.close(); }
    await expect(open("reopen", {})).rejects.toThrow("binding denied");
    config.readOnly = true;
    await expect(open("reopen", { localModelPort: model.port! })).rejects.toThrow("binding denied");
    await expect(open("reopen")).rejects.toThrow("binding denied");
    await expect(startServer(config, { verifiedWorkspace: { action: "reopen", observeTestCloudRuns: true,
      workspaceId: "fixture", hostStateDir, bin: "/must-not-start-engine" } })).rejects.toThrow("binding denied");
    server = await open("reopen", {});
    expect((await api("POST", start, input(3))).status).toBe(403);
    expect((await api("POST", secondAbort, abortBody)).status).toBe(404);
    expect(await (await api("GET", firstUrl, undefined, viewer)).json()).toEqual({ item: firstEnd });
    expect(await readEnd(second.run, 2)).toEqual(secondEnd);
    const snapshot = await (await api("GET", snapshotUrl, undefined, viewer)).json();
    expect(snapshot.item.messages).toEqual(beforeRestart.messages);
    expect(await readActive(sessionId)).toEqual(beforeReopen);
    expect(await readActive(otherRoot)).toEqual(lost);
    expect(requests).toHaveLength(2);
    const anchor = new Database(anchorPath, { readwrite: true, create: false });
    try {
      const revoke = anchor.query("UPDATE jugglework_v2_host_anchor SET restore_token=? WHERE slot=1");
      revoke.run(crypto.randomUUID());
      const denied = await api("GET", firstUrl, undefined, viewer);
      expect(denied.status).toBe(409);
      expect(await denied.json()).toMatchObject({ code: "candidate_binding_changed" });
    } finally {
      anchor.query("UPDATE jugglework_v2_host_anchor SET restore_token=NULL WHERE slot=1").run();
      anchor.close();
    }
    await server.stop(); server = undefined;

    config.readOnly = false;
    server = await openWritable();
    await expect(openWritable()).rejects.toThrow("lock will not be reclaimed");
    expect(await (await api("GET", firstUrl, undefined, viewer)).json()).toEqual({ item: firstEnd });
    expect(await readEnd(second.run, 2)).toEqual(secondEnd);
    expect(await readActive(sessionId)).toEqual(beforeReopen);
    expect((await api("POST", start, input(5), viewer)).status).toBe(403);
    expect((await api("POST", `${base}/${unowned}/runs/start`, input(5))).status).toBe(404);
    const unknownRetry = await api("POST", `${base}/${otherRoot}/runs/start`, input(3));
    expect(unknownRetry.status).toBe(409);
    expect(await unknownRetry.json()).toMatchObject({ code: "outcome_unconfirmed", details: { runId: lost.runId } });
    const unknownNext = await api("POST", `${base}/${otherRoot}/runs/start`, input(4));
    expect(unknownNext.status).toBe(409);
    expect(await unknownNext.json()).toMatchObject({ code: "session_busy" });
    expect(await readActive(otherRoot)).toEqual(lost);
    expect(requests).toHaveLength(2);

    const third = await api("POST", start, input(5));
    expect(third.status).toBe(202);
    const { run: thirdRun } = await third.json();
    expect(thirdRun.generation).toBeGreaterThan(second.run.generation);
    const thirdRetry = await api("POST", start, input(5));
    expect(thirdRetry.status).toBe(202);
    expect((await thirdRetry.json()).run).toEqual(thirdRun);
    releaseThird.resolve();
    await waitForSnapshot(3);
    expect(await readEnd(thirdRun, 5)).toMatchObject({ state: "completed" });
    expect(requests.map(({ method, path, auth, model, tools }) => [method, path, auth, model, tools])).toEqual(
      Array.from({ length: 3 }, () => ["POST", "/v1/chat/completions", "Bearer fixture", "text", []]));
    for (const turn of [1, 2, 5]) expect(JSON.stringify(requests[2]!.messages)).toContain(text(turn));

    await server.stop(); server = undefined;
    const candidatePath = join(hostStateDir, "opencode-v2-managed/runtime/db/candidate.db");
    // Seed restart-wake work in the stopped disposable engine. The new option
    // must refuse a provider-backed boot even when the previous EOF was clean.
    const pending = new Database(candidatePath, { readwrite: true, create: false });
    try {
      pending.query(`INSERT INTO session_inbox(id,session_id,type,payload,delivery,wake_on_restart,enqueued_seq,time_created)
        VALUES (?,?, 'user',?, 'queue',1,1,?)`).run("msg_boot_fixture", unowned, JSON.stringify({ text: "Do not wake on boot" }), Date.now());
      await expect(openWritable()).rejects.toThrow("pending or suspended work");
      expect(pending.query("DELETE FROM session_inbox WHERE id=?").run("msg_boot_fixture").changes).toBe(1);
    } finally { pending.close(); }
    // A byte-for-byte replacement still has the same marker; it is not the original file.
    await rename(candidatePath, `${candidatePath}.original`);
    await copyFile(`${candidatePath}.original`, candidatePath);
    await expect(openWritable()).rejects.toThrow("binding denied");
    expect(requests).toHaveLength(3);
  } finally {
    releaseFirst.resolve();
    releaseSecond.resolve();
    releaseThird.resolve();
    try { await server?.stop(); } finally { model.stop(true); await rm(hostStateDir, { recursive: true, force: true }); }
  }
}, 60_000);

test.skipIf(!bin || process.platform !== "darwin" || process.arch !== "arm64")("verified main-window reads: ledger-only list and scoped history continuations", async () => {
  const hostStateDir = await mkdtemp(join(await realpath(tmpdir()), "jw-verified-reads-"));
  const path = verifiedOpencodeV2WorkspacePath(hostStateDir);
  let modelRequests = 0;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { modelRequests++; return new Response(null, { status: 500 }); } });
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(),
    configPath: join(hostStateDir, "server.json"), readOnly: false, authorizedRoots: [path],
    workspaces: [{ id: "fixture", name: "fixture", preset: "starter", workspaceType: "local", path }],
    approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
    tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty" };
  const tokens = new TokenService(config);
  const base = "/workspace/fixture/sessions";
  const anchorPath = join(hostStateDir, "opencode-v2-managed/host/anchor.db");
  const open = (action: VerifiedWorkspaceOptions["action"]) => startServer(config, { verifiedWorkspace: {
    action, workspaceId: "fixture", hostStateDir, bin: bin!, mainWindowRuns: action === "provision" ? { localModelPort: model.port! } : {},
  } });
  let server: JuggleWorkServerHandle | undefined;
  const api = (route: string, token: string | null = config.token, body?: unknown) => fetch(`http://127.0.0.1:${server!.port}${route}`, {
    method: body === undefined ? "GET" : "POST", headers: token === null ? {} : { authorization: `Bearer ${token}` },
    body: JSON.stringify(body), proxy: "", keepalive: false, signal: AbortSignal.timeout(10_000),
  });
  async function get<T>(route: string, token: string): Promise<T> {
    const response = await api(route, token);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return response.json();
  }
  type Root = { id: string; title: string; time: { updated: number } };
  type SessionList = { items: Root[] };
  type History = { items: { info: { id: string; sessionID: string }; parts: { sessionID: string; messageID: string }[] }[];
    page: { hasOlder: boolean; olderCursor: string | null } };
  try {
    const viewer = await tokens.create("viewer");
    server = await open("provision");
    expect(await get<SessionList>(base, viewer.token)).toEqual({ items: [] });
    async function create(title: string): Promise<string> {
      const response = await api(base, config.token, { title });
      expect(response.status).toBe(201);
      return (await response.json()).item.id;
    }
    const wanted = await create("History root");
    const wrongScope = await create("Wrong scope");
    const revoked = await create("Revoked root");
    const mismatch = await create("Evidence mismatch");
    const unowned = await create("Engine-only root");
    const missing = await create("Missing from engine");
    const other = await create("Other confirmed root");
    expect((await get<SessionList>(base, viewer.token)).items).toHaveLength(7);
    await server.stop(); server = undefined;

    // Seed only the stopped disposable candidate. Keep unowned rows visible to
    // its engine, and keep a host row whose ID no longer has engine evidence.
    const engineDb = new Database(join(hostStateDir, "opencode-v2-managed/runtime/db/candidate.db"), { readwrite: true, create: false });
    try {
      const insert = engineDb.query(`INSERT INTO session_message(id,session_id,type,seq,time_created,time_updated,data) VALUES (?,?, 'user',?,?,?,?)`);
      for (let seq = 1; seq <= 101; seq++) {
        const id = `msg_history_${seq}`;
        insert.run(id, wanted, seq, seq, seq, JSON.stringify({ id, type: "user", time: { created: seq }, text: `Synthetic ${seq}` }));
      }
      expect(engineDb.query("DELETE FROM session_v2 WHERE id=?").run(missing).changes).toBe(1);
    } finally { engineDb.close(); }
    const ledger = new Database(anchorPath, { readwrite: true, create: false });
    try {
      ledger.query("UPDATE verified_roots SET scope='other' WHERE id=?").run(wrongScope);
      ledger.query("UPDATE verified_roots SET revoked=1 WHERE id=?").run(revoked);
      ledger.query("UPDATE verified_roots SET title='not the engine title' WHERE id=?").run(mismatch);
      ledger.query("DELETE FROM verified_roots WHERE id=?").run(unowned);

      config.readOnly = true;
      server = await open("reopen");
      const messages = `${base}/${wanted}/messages`;
      const snapshot = `${base}/${wanted}/snapshot?limit=100`;
      for (const route of [base, messages]) {
        for (const token of [null, "bad-token", config.hostToken]) expect((await api(route, token)).status).toBe(401);
        expect((await api(route.replace("/fixture/", "/other/"), viewer.token)).status).toBe(404);
      }
      const listed = await get<SessionList>(base, viewer.token);
      expect(listed.items).toEqual([
        expect.objectContaining({ id: other, title: "Other confirmed root", directory: path, status: { type: "idle" } }),
        expect.objectContaining({ id: wanted, title: "History root", directory: path, status: { type: "idle" } }),
      ]);
      expect(await get<SessionList>(`${base}?limit=1`, config.token)).toEqual({ items: [listed.items[0]] });
      expect(await get<SessionList>(`${base}?roots=false&search=%20HISTORY%20&limit=1`, viewer.token)).toEqual({ items: [listed.items[1]] });
      expect(await get<SessionList>(`${base}?start=${listed.items[0]!.time.updated}`, viewer.token)).toEqual({ items: [listed.items[0]] });
      for (const query of ["roots=maybe", "start=-1", "limit=0", "limit=1.5", "limit=1&limit=2", "directory=/tmp", "scope=project"])
        expect((await api(`${base}?${query}`, viewer.token)).status).toBe(400);
      for (const id of [wrongScope, revoked, mismatch, unowned, missing])
        expect((await api(`${base}/${id}/messages`, viewer.token)).status).toBe(404);

      const latest = await get<History>(`${messages}?limit=2`, viewer.token);
      expect(latest.items.map(row => row.info.id)).toEqual(["msg_history_100", "msg_history_101"]);
      expect(latest.page).toEqual({ hasOlder: true, olderCursor: expect.any(String) });
      const before = (cursor: string) => new URLSearchParams({ before: cursor }).toString();
      const older = await get<History>(`${messages}?limit=99&${before(latest.page.olderCursor!)}`, viewer.token);
      expect(older.items.map(row => row.info.id)).toEqual(Array.from({ length: 99 }, (_, index) => `msg_history_${index + 1}`));
      expect(older.page).toEqual({ hasOlder: false, olderCursor: null });
      for (const row of [...older.items, ...latest.items]) {
        expect(row.info.sessionID).toBe(wanted);
        expect(row.parts).toEqual([expect.objectContaining({ sessionID: wanted, messageID: row.info.id })]);
      }
      const snap = await get<{ item: { messages: History["items"]; messagePage: History["page"] } }>(snapshot, viewer.token);
      expect(await get<History>(messages, viewer.token)).toEqual({ items: snap.item.messages, page: snap.item.messagePage });
      const continuation = `${messages}?${before(snap.item.messagePage.olderCursor!)}`;
      expect((await get<History>(continuation, viewer.token)).items.map(row => row.info.id)).toEqual(["msg_history_1"]);
      for (const query of ["limit=1001", "before=", "before=raw-engine-cursor", `before=${"a".repeat(4097)}`, "before=a&before=b", "order=asc",
        before(`A${latest.page.olderCursor!.slice(1)}x`)]) {
        const response = await api(`${messages}?${query}`, viewer.token);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ code: "invalid_query" });
      }
      expect((await api(`${base}/${other}/messages?${before(latest.page.olderCursor!)}`, viewer.token)).status).toBe(400);
      expect((await api(continuation.replace("/fixture/", "/other/"), viewer.token)).status).toBe(404);

      await server.stop(); server = undefined;
      server = await open("reopen");
      expect((await api(continuation, viewer.token)).status).toBe(400);
      const reopened = await get<History>(messages, viewer.token);
      const saved = `${messages}?${before(reopened.page.olderCursor!)}`;
      config.authorizedRoots = [hostStateDir];
      for (const route of [base, saved]) expect((await api(route, viewer.token)).status).toBe(404);
      config.authorizedRoots = [path];
      config.workspaces[0].id = "other";
      for (const route of [base, saved]) expect((await api(route, viewer.token)).status).toBe(404);
      config.workspaces[0].id = "fixture";
      expect(await tokens.revoke(viewer.id)).toBe(true);
      for (const route of [base, saved, snapshot]) expect((await api(route, viewer.token)).status).toBe(401);
      expect((await api(saved)).status).toBe(200);
      expect(ledger.query("UPDATE verified_roots SET revoked=1 WHERE id=?").run(wanted).changes).toBe(1);
      expect(await get<SessionList>(base, config.token)).toEqual({ items: [listed.items[0]] });
      for (const route of [messages, saved, snapshot]) expect((await api(route)).status).toBe(404);
      expect(ledger.query("SELECT 1 FROM verified_roots WHERE id=?").get(unowned)).toBeNull();
      try {
        ledger.query("UPDATE jugglework_v2_host_anchor SET restore_token=? WHERE slot=1").run(crypto.randomUUID());
        for (const route of [base, `${base}/${other}/messages`]) {
          const response = await api(route);
          expect(response.status).toBe(409);
          expect(await response.json()).toMatchObject({ code: "candidate_binding_changed" });
        }
      } finally { ledger.query("UPDATE jugglework_v2_host_anchor SET restore_token=NULL WHERE slot=1").run(); }
      expect(modelRequests).toBe(0);
    } finally { ledger.close(); }
  } finally { try { await server?.stop(); } finally { model.stop(true); await rm(hostStateDir, { recursive: true, force: true }); } }
}, 60_000);
