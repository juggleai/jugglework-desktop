import assert from "node:assert/strict";

export const host = "127.0.0.1";
export const pluginTool = "jugglework_isolation_probe";
export const mcpName = "isolation_probe";
export const brokenSetup = "ISOLATION_PROBE_BROKEN_SETUP";
export type Scope = "a" | "b";
export type PluginMode = "ready" | "missing" | "broken";

// No dependencies, production hooks or tools. The marker would detect an
// unexpected execution even though the model fixture never emits a tool call.
export const plugin = (mode: Exclude<PluginMode, "missing">) => `
import { writeFile } from "node:fs/promises";
export default {
  id: "jugglework.isolation-probe",
  async setup(ctx) {
    await writeFile(process.env.PROBE_SETUP, "entered", { flag: "wx" });
    ${mode === "broken" ? `throw new Error(${JSON.stringify(brokenSetup)});` : `
    await ctx.tool.transform(editor => editor.add({
      name: ${JSON.stringify(pluginTool)},
      description: "Synthetic isolation sentinel; do not execute.",
      input: { type: "object", properties: {}, additionalProperties: false },
      options: { codemode: false },
      async execute() {
        await writeFile(process.env.PROBE_EXECUTION, "unexpected execution", { flag: "wx" });
        return { content: "sentinel" };
      },
    }));
    await writeFile(process.env.PROBE_READY, "registered", { flag: "wx" });`}
  },
};`;

export function loopback(scope: Scope) {
  const providerID = `fixture-${scope}`;
  const modelID = `text-${scope}`;
  const mcpTool = `sentinel_${scope}`;
  const answer = `Isolated text reply ${scope}`;
  const prompt = (mode: PluginMode) => `Isolation ${scope}/${mode}: answer with text only.`;
  const providerToken = `synthetic-provider-${scope}-${crypto.randomUUID()}`;
  const mcpToken = `synthetic-mcp-${scope}-${crypto.randomUUID()}`;
  const chat: { mode: PluginMode; offered: string[] }[] = [];
  const mcp: string[] = [];
  const unexpected: string[] = [];

  const server = Bun.serve({ hostname: host, port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    try {
      if (path === "/v1/chat/completions") {
        assert.equal(req.method, "POST", "Provider method");
        assert.ok(req.headers.get("authorization") === `Bearer ${providerToken}`, "Wrong provider credential");
        const body = await req.json() as {
          model: string; stream: boolean;
          messages: { role: string; content: unknown }[];
          tools?: { function: { name: string } }[];
        };
        assert.equal(body.model, modelID);
        assert.equal(body.stream, true);
        const mode = (["ready", "missing", "broken"] as const).find(mode => body.messages.some(
          msg => msg.role === "user" && JSON.stringify(msg.content).includes(prompt(mode)),
        ));
        assert.ok(mode, "No matching local prompt");
        chat.push({ mode, offered: (body.tools ?? []).map(tool => tool.function.name) });
        const chunk = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({
          id: `chatcmpl-${scope}`, created: 1, model: modelID, object: "chat.completion.chunk",
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`;
        return new Response(chunk({ role: "assistant", content: answer }) + chunk({}, "stop") + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } });
      }

      assert.equal(path, "/mcp", "Unexpected loopback endpoint (including explicitly disabled MCP)");
      assert.ok(req.headers.get("authorization") === `Bearer ${mcpToken}`, "Wrong MCP credential");
      if (req.method === "GET" || req.method === "DELETE") return new Response(null, { status: 405 });
      assert.equal(req.method, "POST", "MCP HTTP method");
      const rpc = await req.json() as { jsonrpc: string; id?: number | string; method: string; params?: { protocolVersion?: string } };
      assert.equal(rpc.jsonrpc, "2.0");
      mcp.push(rpc.method);
      const reply = (result: object) => Response.json({ jsonrpc: "2.0", id: rpc.id, result });
      switch (rpc.method) {
        case "initialize":
          return reply({ protocolVersion: rpc.params?.protocolVersion, capabilities: { tools: {} },
            serverInfo: { name: `fixture-${scope}`, version: "1.0.0" } });
        case "notifications/initialized": return new Response(null, { status: 202 });
        case "tools/list": return reply({ tools: [{ name: mcpTool, description: "Synthetic sentinel; do not call.", inputSchema: { type: "object" } }] });
        default: throw new Error(`Unexpected MCP method: ${rpc.method}`);
      }
    } catch (error) {
      unexpected.push(`${req.method} ${path}: ${error instanceof Error ? error.message : String(error)}`);
      return new Response(null, { status: 400 });
    }
  } });
  assert.ok(server.port);
  return { scope, server, port: server.port, providerID, modelID, mcpTool, answer, prompt, providerToken, mcpToken, chat, mcp, unexpected };
}
