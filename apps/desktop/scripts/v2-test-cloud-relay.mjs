import guidance from "../../server/src/opencode-plugins/v2.5.0/jugglework-capabilities-knowledge.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const maxBodyBytes = 1024 * 1024;
const maxOutputTokens = 1024;
const badRequest = () => new Error("Invalid v2 test Cloud model request");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

// Apply the passive hook in the authorized host. It cannot register engine tools.
const system = [];
await guidance.setup({ session: { async hook(name, callback) {
  if (name !== "context") throw badRequest();
  callback({ system });
} } });

export function cloudMessages(body) {
  if (!object(body) || body.model !== "text" || body.stream !== true || !Array.isArray(body.messages) ||
      !body.messages.length || body.messages.length > 1000 ||
      (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.length !== 0)) ||
      (body.tool_choice !== undefined && body.tool_choice !== "none")) throw badRequest();
  const messages = body.messages.map(message => {
    if (!object(message) || !["system", "developer", "user", "assistant"].includes(message.role) ||
        Object.keys(message).some(key => key !== "role" && key !== "content")) throw badRequest();
    const content = typeof message.content === "string" ? message.content :
      Array.isArray(message.content) && message.content.length && message.content.every(part =>
        object(part) && part.type === "text" && typeof part.text === "string" && Object.keys(part).length === 2)
        ? message.content.map(part => part.text).join("") : null;
    if (typeof content !== "string") throw badRequest();
    if (message.role === "user") {
      const marker = "\n[jw-image-v1]";
      const index = content.lastIndexOf(marker);
      if (index >= 0) {
        const file = JSON.parse(content.slice(index + marker.length));
        if (!object(file) || typeof file.name !== "string" || typeof file.image !== "string" ||
            file.image.length > 165000 || !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(file.image)) throw badRequest();
        return { role: "user", content: [{ type: "text", text: content.slice(0, index) },
          { type: "image_url", image_url: { url: file.image } }] };
      }
    }
    return { role: message.role, content };
  });
  return [...system.map(part => ({role:"system",content:part.text})), ...messages];
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) throw badRequest();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Starts a host-only relay from a previously authorized Cloud connection.
 * The engine receives only the port and per-launch relay token.
 * @param {{connection?: {baseUrl: string, apiKey: string, modelId: string}, fetchImpl?: typeof fetch, signal?: AbortSignal}} [options]
 */
export async function startV2TestCloudRelay({ connection, fetchImpl = globalThis.fetch, signal } = {}) {
  function route(connection) {
    const { baseUrl, apiKey, modelId } = connection ?? {};
    const url = typeof baseUrl === "string" && URL.parse(baseUrl);
    if (!url || url.protocol !== "https:" || !/^\/jwork\/api\/gateway\/v1\/lpr_[A-Za-z0-9_-]+$/.test(url.pathname) ||
        baseUrl !== `${url.origin}${url.pathname}` || typeof apiKey !== "string" || !/^jwgw_[A-Za-z0-9_-]{43}$/.test(apiKey) ||
        typeof modelId !== "string" || !modelId.trim() || modelId.length > 256 || /[\x00-\x1f\x7f]/.test(modelId)) {
      throw new Error("Invalid v2 test Cloud relay connection");
    }
    return { endpoint: `${baseUrl}/chat/completions`, apiKey, modelId };
  }
  signal?.throwIfAborted();
  let selected = route(connection);
  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from(`Bearer ${token}`);
  const lifetime = new AbortController();
  let closing;
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (request, response) => {
    const reply = (status, code) => {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close" });
      response.end(JSON.stringify({ error: { code } }));
    };
    const authorization = typeof request.headers.authorization === "string" ? Buffer.from(request.headers.authorization) : null;
    if (lifetime.signal.aborted || request.headers.origin || !authorization || authorization.length !== expected.length ||
        !timingSafeEqual(authorization, expected)) return reply(401, "relay_denied");
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") return reply(404, "relay_route_not_found");
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "") ||
        (request.headers["content-length"] && Number(request.headers["content-length"]) > maxBodyBytes)) return reply(400, "relay_invalid_request");
    // Keep a request and its credential together through the entire stream.
    const { endpoint, apiKey, modelId } = selected;
    const operation = new AbortController();
    const deadline = AbortSignal.any([operation.signal, lifetime.signal, AbortSignal.timeout(90_000)]);
    const cancel = () => operation.abort();
    const onAbort = () => response.destroy();
    response.once("close", cancel);
    deadline.addEventListener("abort", onAbort, { once: true });
    void (async () => {
      let messages;
      try { messages = cloudMessages(await readBody(request)); }
      catch { if (!response.destroyed) reply(400, "relay_invalid_request"); return; }
      deadline.throwIfAborted();
      const upstream = await fetchImpl(endpoint, {
        method: "POST", headers: { Authorization: `Bearer ${apiKey}`, Accept: "text/event-stream", "Content-Type": "application/json" },
        body: JSON.stringify({ model: modelId, messages, stream: true, max_tokens: maxOutputTokens }),
        redirect: "error", credentials: "omit", cache: "no-store", signal: deadline,
      });
      if (upstream.status !== 200 || upstream.redirected || (upstream.url && upstream.url !== endpoint) ||
          !/^text\/event-stream(?:\s*;|$)/i.test(upstream.headers.get("content-type") ?? "") || !upstream.body) {
        void upstream.body?.cancel().catch(() => {});
        return reply(502, "relay_upstream_unavailable");
      }
      deadline.throwIfAborted();
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      await pipeline(Readable.fromWeb(upstream.body), response, { signal: deadline });
    })().catch(() => {
      if (response.destroyed) return;
      if (response.headersSent) response.destroy();
      else reply(502, "relay_upstream_unavailable");
    }).finally(() => {
      response.removeListener("close", cancel);
      deadline.removeEventListener("abort", onAbort);
    });
  });
  const close = () => closing ??= new Promise((resolve, reject) => {
    lifetime.abort();
    signal?.removeEventListener("abort", stop);
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
  const stop = () => { void close().catch(() => {}); };
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
  });
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) { await close(); signal.throwIfAborted(); }
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  return Object.freeze({ port, token, close, select(next) {
    lifetime.signal.throwIfAborted();
    selected = route(next);
  } });
}
