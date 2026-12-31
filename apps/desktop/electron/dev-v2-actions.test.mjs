import { test } from "node:test";
import assert from "node:assert/strict";
import { createV2Actions } from "./dev-v2-actions.mjs";
import { cloudMessages } from "../scripts/v2-test-cloud-relay.mjs";

const production = process.env.JUGGLEWORK_DEV_V2_CLOUD === "production";
const api = production ? "https://work.jugglework.cn/jwork/api" : "https://t-work.jugglework.cn/jwork/api";
const base = api + "/gateway/v1/lpr_fixture";
const token = "jws_" + "a".repeat(43),
  apiKey = "jwgw_" + "b".repeat(43);
function fixture() {
  const controller = new AbortController();
  const state = { writes: [], approve: false, controller, enabled: true };
  const workspaceKey = "ws_" + "a".repeat(32);
  const target = {
    organizationId: "org_test",
    providerRowId: "lpr_fixture",
    modelId: "image",
    authorizedGatewayBaseUrl: base,
  };
  const action = createV2Actions({
    token,
    workspaceKey,
    target,
    organizationId: "org_test",
    signal: controller.signal,
    async authorize() {
      if (!state.enabled) throw new Error();
    },
    async confirm(detail) {
      assert.ok(!detail.includes(token));
      return state.approve;
    },
    async fetchImpl(url, init) {
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.Authorization, "Bearer " + (url.startsWith(base + "/") ? apiKey : token));
      if (url === api + "/v1/mcp-connections/workspace-policy?workspaceKey=" + workspaceKey)
        return Response.json({
          workspaceKey,
          items: [
            { connectionId: "c1", name: "A", connectedForMe: true, enabled: true },
            { connectionId: "c2", name: "B", connectedForMe: true, enabled: false },
          ],
        });
      if (url === api + "/v1/mcp-connections/c1/tools")
        return Response.json({ tools: [{ name: "calendar", inputSchema: { type: "object" } }] });
      const model = { id: "image", config: { imageGeneration: { textToImage: true } } };
      const provider = { id: "lpr_fixture", name: "cloud", enabled: true, models: [model] };
      if (url === api + "/v1/llm-providers") return Response.json({ llmProviders: [provider] });
      if (url === api + "/v1/llm-providers/lpr_fixture/connect")
        return Response.json({
          llmProvider: {
            ...provider,
            apiKey,
            apiKeys: null,
            providerConfig: { api: base, npm: "@ai-sdk/openai-compatible", options: { baseURL: base } },
          },
        });
      assert.equal(init.method, "POST");
      if (url === base + "/chat/completions") {
        assert.equal(JSON.parse(init.body).tool_choice.function.name, "calendar");
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [{ type: "function", function: { name: "calendar", arguments: '{"query":"today"}' } }],
              },
            },
          ],
        });
      }
      state.writes.push(JSON.parse(init.body));
      if (url === api + "/v1/mcp-connections/c1/tools/call") return Response.json({ result: { ok: true } });
      if (url === base + "/images/generations") return Response.json({ data: [{ b64_json: "/9j/AA==" }] });
      throw new Error();
    },
  });
  return { action, state };
}

test("MCP operations require fresh catalog, native consent, live membership and a single-use request", async () => {
  const { action, state } = fixture();
  const input = { name: "calendar", id: "c1", args: { query: "today" }, requestId: "first" };
  await assert.rejects(action("call", input));
  assert.deepEqual(await action("connections", {}), [{ id: "c1", label: "A" }]);
  await assert.rejects(action("tools", { id: "c2" }));
  await action("tools", { id: "c1" });
  const proposed = await action("suggest", { id: "c1", name: "calendar", prompt: "today" });
  assert.deepEqual(JSON.parse(proposed), input.args);
  assert.equal(state.writes.length, 0);
  await assert.rejects(action("call", input));
  state.approve = true;
  await assert.rejects(action("call", input));
  state.enabled = false;
  await assert.rejects(action("call", { ...input, requestId: "second" }));
  state.enabled = true;
  await action("call", { ...input, requestId: "third" });
  await assert.rejects(action("call", { ...input, requestId: "third" }));
  assert.deepEqual(state.writes, [{ toolName: "calendar", arguments: input.args }]);
});

test("image generation resolves an advertised model and keeps both credentials private", async () => {
  const { action, state } = fixture();
  const [row] = await action("images", {});
  const input = { id: row.id, prompt: "fixture", requestId: "one" };
  await assert.rejects(action("generate", input));
  state.approve = true;
  const result = await action("generate", { ...input, requestId: "two" });
  assert.equal(result, "data:image/jpeg;base64,/9j/AA==");
  assert.deepEqual(state.writes, [{ model: "image", prompt: "fixture", n: 1 }]);
  state.controller.abort();
  await assert.rejects(action("images", {}));
});

test("relay adds guidance and projects only inline image data, never external references or engine tools", () => {
  const body = {
    model: "text",
    stream: true,
    messages: [
      {
        role: "user",
        content:
          "read\n[jw-image-v1]" + JSON.stringify({ name: "file", image: "data:image/jpeg;base64,/9j/AA==" }),
      },
    ],
  };
  const messages = cloudMessages(body);
  assert.match(messages[0].content, /JuggleWork/);
  assert.deepEqual(messages.at(-1).content, [
    { type: "text", text: "read" },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/AA==" } },
  ]);
  assert.throws(() => cloudMessages({ ...body, tools: [{}] }));
  body.messages[0].content = 'read\n[jw-image-v1]{"name":"file","image":"https://example.org/image.jpg"}';
  assert.throws(() => cloudMessages(body));
});
