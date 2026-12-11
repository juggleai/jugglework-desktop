import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifiedOpencodeV2WorkspacePath } from "./opencode-v2-managed-candidate.js";
import type { VerifiedWorkspaceOptions } from "./opencode-v2-verified-workspace.js";
import { startServer, type JuggleWorkServerHandle } from "./server.js";
import { TokenService } from "./tokens.js";
import type { ServerConfig } from "./types.js";

const bin = process.env.JUGGLEWORK_TEST_V2_MANAGED_BIN;
test.skipIf(!bin || process.platform !== "darwin" || process.arch !== "arm64")(
  "pinned Cloud test: authenticated text-only dispatch, distinct slot, and idle read-only reopen", async () => {
    const hostStateDir = await mkdtemp(join(await realpath(tmpdir()), "jw-test-cloud-"));
    const path = verifiedOpencodeV2WorkspacePath(hostStateDir);
    const token = randomBytes(32).toString("hex");
    const reply = "Synthetic Cloud test reply";
    const text = "Synthetic Cloud test question";
    const requests: unknown[] = [];
    const relay = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const body = await req.json();
      const authorization = req.headers.get("authorization") === `Bearer ${token}`;
      const pathname = new URL(req.url).pathname;
      const tools = body.tools ?? [];
      requests.push({ method: req.method, pathname, authorization, model: body.model, tools,
        toolChoice: body.tool_choice, stream: body.stream, hasQuestion: Array.isArray(body.messages) && JSON.stringify(body.messages).includes(text) });
      if (req.method !== "POST" || pathname !== "/v1/chat/completions" || !authorization || body.model !== "text"
        || !Array.isArray(tools) || tools.length || (body.tool_choice !== undefined && body.tool_choice !== "none"))
        return new Response(null, { status: 400 });
      const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "chatcmpl-cloud-test", model: "text",
        created: 1, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      return new Response(chunk({ role: "assistant", content: reply }, null) + chunk({}, "stop") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } });
    } });
    const workspaceId = "cloud";
    const config: ServerConfig = { host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(),
      configPath: join(hostStateDir, "server.json"), readOnly: false, authorizedRoots: [path],
      workspaces: [{ id: workspaceId, name: "Synthetic Cloud", preset: "starter", workspaceType: "local", path }],
      approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
      tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty" };
    const slot = { workspaceId, hostStateDir, bin: bin! };
    const open = (verifiedWorkspace: VerifiedWorkspaceOptions) => startServer(config, { verifiedWorkspace });
    const withoutEngine = { ...slot, action: "reopen", bin: "/must-not-start-engine" } as const;
    const observe = { ...slot, action: "reopen", observeTestCloudRuns: true } as const;
    const base = `/workspace/${workspaceId}/sessions`;
    let server: JuggleWorkServerHandle | undefined;
    const api = (route: string, body?: unknown, bearer = config.token) => fetch(`http://127.0.0.1:${server!.port}${route}`, {
      method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "error", proxy: "", keepalive: false, signal: AbortSignal.timeout(5_000),
    });
    try {
      server = await open({ ...slot, action: "provision", testCloudRelay: { port: relay.port!, token } });
      expect(requests).toHaveLength(0);
      expect((await api("/status", undefined, token)).status).toBe(401);
      const { token: viewer } = await new TokenService(config).create("viewer");
      const created = await api(base, { title: "Synthetic Cloud test" });
      expect(created.status).toBe(201);
      const { id } = (await created.json()).item;
      const root = `${base}/${id}`, start = `${root}/runs/start`, snapshot = `${root}/snapshot?limit=100`;
      const input = { origin: "local-renderer", startCommandCorrelationId: "cloud-test-turn-1", whenBusy: "reject",
        prompt: { parts: [{ type: "text", text }] } };
      expect((await api(start, input, viewer)).status).toBe(403);
      expect((await api(start, { ...input, prompt: { ...input.prompt, tools: { bash: true } } })).status).toBe(400);
      expect((await api(start, { ...input, prompt: { ...input.prompt, model: "fixture/text" } })).status).toBe(400);
      expect((await api(`${root}/prompt`, { requestId: crypto.randomUUID(), text })).status).toBe(404);
      expect((await api(`/workspace/${workspaceId}/opencode/api/provider`)).status).toBe(404);
      expect(requests).toHaveLength(0);
      const send = await api(start, input);
      expect(send.status).toBe(202);
      const { run } = await send.json();
      const runUrl = `${root}/runs/${run.runId}`;
      let state: unknown;
      const deadline = Date.now() + 8_000;
      do {
        const response = await api(runUrl, undefined, viewer);
        expect(response.status).toBe(200);
        state = (await response.json()).item.state;
        if (state === "completed" || state === "failed" || state === "aborted") break;
        await Bun.sleep(50);
      } while (Date.now() < deadline);
      expect(state).toBe("completed");
      const readSnapshot = async () => {
        const response = await api(snapshot, undefined, viewer);
        expect(response.status).toBe(200);
        const raw = await response.text();
        expect(raw.includes(token)).toBe(false);
        return JSON.parse(raw).item;
      };
      const before = await readSnapshot();
      expect(before.messages).toContainEqual(expect.objectContaining({
        info: expect.objectContaining({ role: "assistant", providerID: "cloud-test", modelID: "text" }),
        parts: expect.arrayContaining([expect.objectContaining({ type: "text", text: reply })]),
      }));
      expect(requests).toEqual([{ method: "POST", pathname: "/v1/chat/completions", authorization: true, model: "text",
        tools: [], toolChoice: undefined, stream: true, hasQuestion: true }]);

      await server.stop(); server = undefined;
      const anchor = new Database(join(hostStateDir, "opencode-v2-managed/host/anchor.db"), { readonly: true });
      try {
        expect(anchor.query("SELECT * FROM verified_test_cloud_slot").all()).toEqual([{ slot: 1 }]);
        expect(anchor.query("SELECT name FROM sqlite_schema WHERE name IN ('verified_main_window_fixture', 'verified_prompts')").all()).toEqual([]);
      } finally { anchor.close(); }
      // A deliberately invalid binary proves that these mode mismatches fail before launch.
      await expect(open(withoutEngine)).rejects.toThrow("binding denied");
      await expect(open({ ...withoutEngine, reopenMainWindowRuns: { loopbackFixturePort: relay.port! } })).rejects.toThrow("binding denied");
      await expect(open({ ...observe, bin: withoutEngine.bin })).rejects.toThrow("binding denied");
      config.readOnly = true;
      await expect(open({ ...withoutEngine, mainWindowRuns: {} })).rejects.toThrow("binding denied");
      config.workspaces[0].id = "other";
      try {
        await expect(open({ ...observe, bin: withoutEngine.bin, workspaceId: "other" })).rejects.toThrow("binding denied");
      } finally { config.workspaces[0].id = workspaceId; }

      const pending = new Database(join(hostStateDir, "opencode-v2-managed/runtime/db/candidate.db"), { readwrite: true, create: false });
      try {
        pending.query(`INSERT INTO session_inbox(id,session_id,type,payload,delivery,wake_on_restart,enqueued_seq,time_created)
          VALUES (?,?, 'user',?, 'queue',1,1,?)`).run("msg_cloud_pending", id, JSON.stringify({ text: "Synthetic pending input" }), Date.now());
        await expect(open({ ...observe, bin: withoutEngine.bin })).rejects.toThrow("pending work");
        expect(pending.query("DELETE FROM session_inbox WHERE id=?").run("msg_cloud_pending").changes).toBe(1);
      } finally { pending.close(); }

      server = await open(observe);
      expect((await readSnapshot()).messages).toEqual(before.messages);
      expect((await (await api(runUrl, undefined, viewer)).json()).item.state).toBe("completed");
      expect((await api(start, input)).status).toBe(403);
      expect((await api(base, { title: "Read-only" })).status).toBe(403);
      expect((await api(`${root}/prompt`, { text })).status).toBe(404);
      expect(requests).toHaveLength(1);
    } finally {
      try { await server?.stop(); } finally { relay.stop(true); await rm(hostStateDir, { recursive: true, force: true }); }
    }
  }, 60_000,
);
