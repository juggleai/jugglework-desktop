import { spawn } from "node:child_process";
import { request } from "node:http";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("../scripts/v2-main-window-server.ts", import.meta.url));
const workspaceId = "v2-main-window";
const sessions = `/workspace/${workspaceId}/sessions`;
const sessionPattern = /^ses_[A-Za-z0-9_-]{1,252}$/;
const runPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const localPath = value => typeof value === "string" && isAbsolute(value) && resolve(value) === value && !/[\x00-\x1f\x7f]/.test(value);
const validPort = port => Number.isInteger(port) && port > 0 && port <= 65535;

function parseReady(line, modelPort) {
  const value = JSON.parse(line);
  if (!value || Object.keys(value).sort().join(",") !== "port,token,version,workspaceId" || !validPort(value.port) ||
      value.port === modelPort || value.workspaceId !== workspaceId || value.version !== "2.5.0" ||
      typeof value.token !== "string" || !/^[a-f0-9]{64}$/.test(value.token)) throw new Error("Invalid v2 runtime startup response");
  return value;
}

async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("v2 runtime deadline exceeded")), ms);
    })]);
  } finally { clearTimeout(timer); }
}

function api({ port, token }, path, body, signal) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    // node:http does not follow redirects; do not use an app-wide fetch bridge
    // or let the renderer control the authority, headers or method.
    const req = request({ hostname: "127.0.0.1", port, path, agent: false, signal,
      method: payload === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json",
        ...(payload !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}) },
    }, res => {
      let size = 0;
      const chunks = [];
      const fail = () => reject(new Error("v2 runtime response unavailable"));
      res.on("error", fail);
      res.on("data", chunk => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) req.destroy(new Error("v2 runtime response too large"));
        else chunks.push(chunk);
      });
      res.once("end", () => {
        const status = res.statusCode ?? 0;
        if (status < 200 || (status >= 300 && status < 400)) return fail();
        try { resolve({ status, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); }
        catch { fail(); }
      });
    });
    req.once("error", () => reject(new Error("v2 runtime request unavailable")));
    req.end(payload);
  });
}

/** Main-process-only fixture lease. The launcher's isolated profile is a
 * prerequisite; this does not configure the native Electron paths or expose IPC. */
export function startV2MainWindowFixtureRuntime(options) {
  return startRuntime(options);
}

export function startV2MainWindowTestCloudRuntime({ action = "provision", relay, bun, bin, hostStateDir, signal }) {
  if (typeof relay?.token !== "string" || !/^[a-f0-9]{64}$/.test(relay.token)) throw new Error("Invalid private test Cloud relay token");
  return startRuntime({ action, bun, bin, hostStateDir, localModelPort: relay.port, signal }, relay.token);
}

async function startRuntime({ bun, bin, hostStateDir, localModelPort, signal, action = "provision" }, relayToken) {
  if (process.platform !== "darwin" || process.arch !== "arm64" || ![bun, bin, hostStateDir].every(localPath) || !validPort(localModelPort) ||
      (action !== "provision" && action !== "reopen")) {
    throw new Error("Invalid v2 fixture runtime options");
  }
  signal?.throwIfAborted();
  const child = spawn(bun, ["--no-env-file", "--config=/dev/null", "--no-install", worker, hostStateDir, bin, String(localModelPort),
    ...(relayToken ? [action === "reopen" ? "--reopen-cloud" : "--test-cloud"] : action === "reopen" ? ["--reopen"] : [])], {
    cwd: hostStateDir, stdio: relayToken ? ["pipe", "pipe", "ignore", "pipe"] : ["pipe", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin", HOME: hostStateDir, TMPDIR: hostStateDir, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
  });
  const lifetime = new AbortController();
  let closing;
  let record;
  let received = "";
  /** @typedef {ReturnType<typeof parseReady>} ReadyRecord */
  const ready = /** @type {PromiseConstructor & {withResolvers(): {promise: Promise<ReadyRecord>, resolve(value: ReadyRecord): void, reject(error: Error): void}}} */ (Promise).withResolvers();
  const exit = new Promise(resolveExit => {
    child.once("error", () => resolveExit({ code: null }));
    child.once("close", code => resolveExit({ code }));
  });
  const unavailable = () => new Error("v2 fixture runtime unavailable");
  const finish = () => { lifetime.abort(); ready.reject(unavailable()); };
  void exit.then(finish);
  child.stdin.on("error", finish);
  child.stdout.on("error", finish);
  if (relayToken) {
    const pipe = /** @type {import("node:stream").Writable} */ (child.stdio[3]);
    pipe.on("error", finish);
    pipe.end(relayToken);
  }
  child.stdout.setEncoding("utf8").on("data", chunk => {
    if (lifetime.signal.aborted) return;
    received += chunk;
    if (record || received.length > 512) { finish(); return; }
    if (!received.includes("\n")) return;
    try {
      if (received.indexOf("\n") !== received.length - 1) throw unavailable();
      record = parseReady(received.slice(0, -1), localModelPort);
      ready.resolve(record);
    } catch { finish(); }
    finally { received = ""; }
  });
  const close = () => closing ??= (async () => {
    lifetime.abort();
    signal?.removeEventListener("abort", abort);
    child.stdin.end();
    try {
      const result = await within(exit, 12_000);
      if (result.code !== 0) throw new Error("v2 fixture runtime exited abnormally");
    } catch (error) {
      child.kill("SIGKILL");
      await within(exit, 3_000);
      throw error;
    }
  })();
  const abort = () => { finish(); void close().catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const call = (path, body, requestSignal) => {
    if (!record || lifetime.signal.aborted) return Promise.reject(unavailable());
    return api(record, path, body, AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000), ...(requestSignal ? [requestSignal] : [])]));
  };
  const pathFor = sessionId => {
    if (typeof sessionId !== "string" || !sessionPattern.test(sessionId)) throw new Error("Invalid v2 session ID");
    return `${sessions}/${sessionId}`;
  };
  try {
    await within(ready.promise, 40_000);
    const who = await call("/whoami");
    if (who.status !== 200 || who.body?.ok !== true || who.body.actor?.scope !== "collaborator") throw unavailable();
    lifetime.signal.throwIfAborted();
    return Object.freeze({
      workspaceId, version: "2.5.0", signal: lifetime.signal, close,
      getSessionReadCapabilities: requestSignal => call(`/workspace/${workspaceId}/session-read-capabilities`, undefined, requestSignal),
      listSessions: requestSignal => call(sessions, undefined, requestSignal),
      createSession(title, requestSignal) {
        if (typeof title !== "string" || !title.trim() || title.length > 256) throw new Error("Invalid v2 session title");
        return call(sessions, { title }, requestSignal);
      },
      getSessionSnapshot: (sessionId, requestSignal) => call(`${pathFor(sessionId)}/snapshot?limit=100`, undefined, requestSignal),
      /**
       * @param {string} sessionId
       * @param {{limit?: number, before?: string, signal?: AbortSignal}} [options]
       */
      getSessionMessages(sessionId, { limit = 100, before, signal: requestSignal } = {}) {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
            (before !== undefined && (typeof before !== "string" || !before.length || before.length > 4096))) throw new Error("Invalid v2 message page");
        const query = new URLSearchParams({ limit: String(limit) });
        if (before !== undefined) query.set("before", before);
        return call(`${pathFor(sessionId)}/messages?${query}`, undefined, requestSignal);
      },
      startSessionRun(sessionId, requestId, text, requestSignal) {
        if (typeof requestId !== "string" || !runPattern.test(requestId) || typeof text !== "string" ||
            !text.trim() || Buffer.byteLength(text) > 200_000) throw new Error("Invalid v2 text request");
        return call(`${pathFor(sessionId)}/runs/start`, { origin: "local-renderer", startCommandCorrelationId: requestId,
          whenBusy: "reject", prompt: { parts: [{ type: "text", text }] } }, requestSignal);
      },
      stopSessionRun(sessionId, runId, requestSignal) {
        if (typeof runId !== "string" || !runPattern.test(runId)) throw new Error("Invalid v2 run ID");
        return call(`${pathFor(sessionId)}/runs/${runId}/stop`, {}, requestSignal);
      },
      getSessionRun(sessionId, runId, requestSignal) {
        if (typeof runId !== "string" || !runPattern.test(runId)) throw new Error("Invalid v2 run ID");
        return call(`${pathFor(sessionId)}/runs/${runId}`, undefined, requestSignal);
      },
    });
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}
