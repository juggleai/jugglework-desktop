import {
  resolveV2TestCloudConnection,
  v2TestCloudApiBaseUrl as api,
} from "../scripts/v2-test-cloud-connection.mjs";

const validId = (id) => typeof id === "string" && /^[\w-]{1,128}$/.test(id);
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const denied = () => new Error("V2 action unavailable");
const policy = { redirect: "error", credentials: "omit", cache: "no-store" };

async function json(response, url, max = 512 * 1024) {
  if (!response.ok || response.redirected || (response.url && response.url !== url) || !response.body)
    throw denied();
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > max) throw denied();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// The renderer can select catalog entries, never a transport, credential, or URL.
// Neither the model nor a tool result can approve a subsequent invocation.
export function createV2Actions({
  token,
  organizationId,
  workspaceKey,
  target,
  fetchImpl,
  signal,
  authorize,
  confirm,
}) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "x-jugglework-org-id": organizationId,
    "x-jugglework-legacy-org-id": organizationId,
    "Content-Type": "application/json",
  };
  const connections = new Map(),
    models = new Map(),
    tools = new Map();
  const used = new Set();
  async function request(path, body) {
    const url = api + "/v1/" + path;
    await authorize();
    signal.throwIfAborted();
    const result = await json(
      await fetchImpl(url, {
        ...policy,
        headers,
        method: body ? "POST" : "GET",
        signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
        body: body && JSON.stringify(body),
      }),
      url,
    );
    signal.throwIfAborted();
    return result;
  }
  async function allowed() {
    if (!/^ws_[a-f0-9]{32}$/.test(workspaceKey)) throw denied();
    const data = await request("mcp-connections/workspace-policy?workspaceKey=" + workspaceKey);
    if (data.workspaceKey !== workspaceKey || !Array.isArray(data.items)) throw denied();
    return new Map(
      data.items
        .filter(
          (row) =>
            validId(row.connectionId) &&
            typeof row.name === "string" &&
            row.connectedForMe === true &&
            row.enabled === true,
        )
        .map((row) => [row.connectionId, row.name]),
    );
  }
  async function checkConnection(id) {
    if (!connections.has(id) || (await allowed()).get(id) !== connections.get(id)) throw denied();
  }
  async function approval(id, detail) {
    if (
      !validId(id) ||
      used.has(id) ||
      used.size >= 1000 ||
      !confirm ||
      detail.length > 4000 ||
      /[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/.test(detail)
    )
      throw denied();
    used.add(id);
    signal.throwIfAborted();
    if (!(await confirm(detail))) throw denied();
    signal.throwIfAborted();
  }
  return async (operation, input) => {
    signal.throwIfAborted();
    if (!record(input)) throw denied();
    if (operation === "connections") {
      connections.clear();
      tools.clear();
      for (const [id, name] of await allowed()) connections.set(id, name);
      return [...connections].map(([id, label]) => ({ id, label }));
    }
    if (operation === "tools" && connections.has(input.id)) {
      await checkConnection(input.id);
      const data = await request(`mcp-connections/${input.id}/tools`);
      const list = data.tools
        .filter((t) => validId(t.name))
        .map((t) => ({
          id: t.name,
          label: t.name,
          schema: JSON.stringify(t.inputSchema ?? {}).slice(0, 4000),
        }));
      tools.set(input.id, new Map(data.tools.filter((t) => validId(t.name)).map((t) => [t.name, t])));
      return list;
    }
    if (
      operation === "suggest" &&
      connections.has(input.id) &&
      tools.get(input.id)?.has(input.name) &&
      typeof input.prompt === "string" &&
      input.prompt.trim() &&
      input.prompt.length <= 8000
    ) {
      // Only the selected schema and current draft go to the selected model.
      // A returned tool_call is a proposal, never permission to execute.
      const tool = tools.get(input.id).get(input.name);
      if (!record(tool.inputSchema) || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) throw denied();
      await checkConnection(input.id);
      const connection = await resolveV2TestCloudConnection({ ...target, token, signal, fetchImpl });
      await authorize();
      signal.throwIfAborted();
      const url = connection.baseUrl + "/chat/completions";
      const result = await json(
        await fetchImpl(url, {
          ...policy,
          method: "POST",
          headers: { Authorization: `Bearer ${connection.apiKey}`, "Content-Type": "application/json" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
          body: JSON.stringify({
            model: connection.modelId,
            stream: false,
            max_tokens: 1024,
            messages: [{ role: "user", content: input.prompt }],
            tools: [
              {
                type: "function",
                function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
              },
            ],
            tool_choice: { type: "function", function: { name: tool.name } },
          }),
        }),
        url,
      );
      signal.throwIfAborted();
      const calls = result.choices?.[0]?.message?.tool_calls;
      if (
        !Array.isArray(calls) ||
        calls.length !== 1 ||
        calls[0]?.type !== "function" ||
        calls[0].function?.name !== tool.name ||
        typeof calls[0].function.arguments !== "string"
      )
        throw denied();
      const args = JSON.parse(calls[0].function.arguments);
      if (!record(args)) throw denied();
      return JSON.stringify(args, null, 2);
    }
    if (
      operation === "call" &&
      connections.has(input.id) &&
      tools.get(input.id)?.has(input.name) &&
      record(input.args)
    ) {
      await approval(
        input.requestId,
        `MCP · ${connections.get(input.id)} (${input.id})\n${input.name}\n${JSON.stringify(input.args, null, 2)}`,
      );
      await checkConnection(input.id);
      const data = await request(`mcp-connections/${input.id}/tools/call`, {
        toolName: input.name,
        arguments: input.args,
      });
      if (!Object.hasOwn(data, "result")) throw denied();
      return JSON.stringify(data.result, null, 2).slice(0, 64000);
    }
    if (operation === "images") {
      const data = await request("llm-providers");
      models.clear();
      for (const provider of data.llmProviders) {
        if (!validId(provider.id) || provider.enabled !== true) continue;
        for (const model of provider.models) {
          const billing = model.config?.managedMediaBilling;
          if (
            !model.config?.imageGeneration?.textToImage ||
            (billing?.required && (billing.version !== 1 || !billing.supported))
          )
            continue;
          models.set(JSON.stringify([provider.id, model.id]), {
            providerRowId: provider.id,
            modelId: model.id,
            label: `${provider.name} / ${model.id}`,
          });
        }
      }
      return [...models].map(([id, { label }]) => ({ id, label }));
    }
    if (
      operation === "generate" &&
      models.has(input.id) &&
      typeof input.prompt === "string" &&
      input.prompt.trim()
    ) {
      const { providerRowId, modelId, label } = models.get(input.id);
      await approval(input.requestId, `生成一张图片（可能产生费用） · ${label}\n${input.prompt}`);
      await authorize();
      const baseUrl = `${api}/gateway/v1/${providerRowId}`;
      const connection = await resolveV2TestCloudConnection({
        token,
        organizationId,
        providerRowId,
        modelId,
        signal,
        authorizedGatewayBaseUrl: baseUrl,
        fetchImpl,
        requireImage: true,
      });
      await authorize();
      signal.throwIfAborted();
      const url = baseUrl + "/images/generations";
      const result = await json(
        await fetchImpl(url, {
          ...policy,
          method: "POST",
          headers: { Authorization: `Bearer ${connection.apiKey}`, "Content-Type": "application/json" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
          body: JSON.stringify({ model: modelId, prompt: input.prompt, n: 1 }),
        }),
        url,
        16 * 1024 * 1024,
      );
      signal.throwIfAborted();
      const encoded = result.data?.[0]?.b64_json;
      if (typeof encoded !== "string" || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) throw denied();
      const mime = encoded.startsWith("iVBORw0KGgo") ? "png" : encoded.startsWith("/9j/") ? "jpeg" : null;
      if (!mime) throw denied();
      return `data:image/${mime};base64,${encoded}`;
    }
    throw denied();
  };
}
