import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startV2TestCloudRuntimeFromHandoff } from "./v2-test-cloud-handoff.mjs";
import { startV2TestCloudRelay } from "./v2-test-cloud-relay.mjs";

const authorizedGatewayBaseUrl = "https://t-work.jugglework.cn/jwork/api/gateway/v1/lpr_test";
const apiKey = `jwgw_${"g".repeat(43)}`;
const modelId = "synthetic-cloud-model";
const bin = process.env.JUGGLEWORK_TEST_V2_MANAGED_BIN;

test("relay rejects foreign calls and tool payloads; never forwards upstream error bodies", async () => {
  let forwarded = 0;
  const relay = await startV2TestCloudRelay({ connection: { baseUrl: authorizedGatewayBaseUrl, apiKey, modelId },
    fetchImpl: async () => { forwarded++; return Response.json({ secret: apiKey }, { status: 403 }); } });
  try {
    const call = (headers: Record<string, string>, extra = {}) => fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ model: "text", stream: true, messages: [{ role: "user", content: "fixture" }], ...extra }),
    });
    const auth = { Authorization: `Bearer ${relay.token}` };
    expect((await call({})).status).toBe(401);
    expect((await call({ ...auth, Origin: "http://localhost" })).status).toBe(401);
    expect((await call(auth, { tools: [{}] })).status).toBe(400);
    expect((await call(auth, { model: "another" })).status).toBe(400);
    expect(forwarded).toBe(0);
    const denied = await call(auth);
    expect(denied.status).toBe(502);
    expect(await denied.json()).toEqual({ error: { code: "relay_upstream_unavailable" } });
    expect(forwarded).toBe(1);
  } finally { await relay.close(); }
});

test.skipIf(!bin || process.platform !== "darwin" || process.arch !== "arm64")("fresh handoff starts pinned v2 through the private worker and authorized synthetic Cloud gateway", async () => {
  const state = await mkdtemp(join(await realpath(tmpdir()), "jw-v2-test-cloud-"));
  const grant = "g".repeat(32);
  const token = `jws_${"s".repeat(43)}`;
  const organizationId = "org_test", providerRowId = "lpr_test";
  const calls: string[] = [];
  const payloads: unknown[] = [];
  let runtime;
  try {
    runtime = await startV2TestCloudRuntimeFromHandoff({ handoff: grant,
      cloud: { organizationId, providerRowId, authorizedGatewayBaseUrl, modelId },
      bin, bun: await realpath(process.execPath), hostStateDir: state,
      fetchImpl: async (url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        expect(init.redirect).toBe("error");
        if (url === "https://t-work.jugglework.cn/jwork/api/v1/auth/desktop-handoff/exchange") {
          calls.push("exchange");
          expect(JSON.parse(String(init.body))).toEqual({ grant });
          return Response.json({ token });
        }
        if (url === "https://t-work.jugglework.cn/jwork/api/v1/me/orgs") {
          calls.push("orgs");
          expect(headers.get("authorization")).toBe(`Bearer ${token}`);
          return Response.json({ activeOrgId: organizationId, orgs: [{ id: organizationId }] });
        }
        if (url === `https://t-work.jugglework.cn/jwork/api/v1/llm-providers/${providerRowId}/connect`) {
          calls.push("connect");
          expect(init.method).toBe("GET");
          expect(headers.get("authorization")).toBe(`Bearer ${token}`);
          expect(headers.get("x-jugglework-org-id")).toBe(organizationId);
          return Response.json({ llmProvider: { id: providerRowId, enabled: true, apiKey, apiKeys: null, models: [{ id: modelId }],
            providerConfig: { npm: "@ai-sdk/openai-compatible", api: authorizedGatewayBaseUrl, options: { baseURL: authorizedGatewayBaseUrl } } } });
        }
        calls.push("completions");
        expect(url).toBe(`${authorizedGatewayBaseUrl}/chat/completions`);
        expect(headers.get("authorization")).toBe(`Bearer ${apiKey}`);
        payloads.push(JSON.parse(String(init.body)));
        const frame = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "chatcmpl-test", model: modelId,
          object: "chat.completion.chunk", created: 1, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
        return new Response(frame({ role: "assistant", content: "Synthetic Cloud answer" }, null) + frame({}, "stop") + "data: [DONE]\n\n",
          { headers: { "Content-Type": "text/event-stream" } });
      } });
    expect(calls).toEqual(["exchange", "orgs", "connect"]);
    for (const credential of [grant, token, apiKey]) expect(JSON.stringify(runtime)).not.toContain(credential);
    const created = await runtime.createSession("Cloud lease fixture");
    const sessionId = created.body.item.id;
    const run = await runtime.startSessionRun(sessionId, crypto.randomUUID(), "Synthetic Cloud question");
    expect(run.status).toBe(202);
    let runState;
    const deadline = Date.now() + 8_000;
    do {
      runState = (await runtime.getSessionRun(sessionId, run.body.run.runId)).body.item?.state;
      if (runState === "completed" || runState === "failed") break;
      await Bun.sleep(50);
    } while (Date.now() < deadline);
    expect(runState).toBe("completed");
    expect(payloads).toEqual([expect.objectContaining({ model: modelId, stream: true, max_tokens: 1024,
      messages: expect.arrayContaining([{ role: "user", content: "Synthetic Cloud question" }]) })]);
    expect(JSON.stringify((await runtime.getSessionSnapshot(sessionId)).body)).toContain("Synthetic Cloud answer");
    expect(calls).toEqual(["exchange", "orgs", "connect", "completions"]);
  } finally {
    try { await runtime?.close(); } finally { await rm(state, { recursive: true, force: true }); }
  }
}, 75_000);
