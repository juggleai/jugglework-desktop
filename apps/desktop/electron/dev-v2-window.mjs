import { createDevV2Cloud } from "./dev-v2-cloud.mjs";
import { registerV2MainWindowSessionIpc } from "./v2-main-window-session-ipc.mjs";
import { v2TestCloudApiBaseUrl as api } from "../scripts/v2-test-cloud-connection.mjs";

export function bindDevV2Window({ profile, webContents, ipcMain, rendererUrl, confirm, cloud = createDevV2Cloud({ profile, confirm }) }) {
  const lifetime = new AbortController();
  let generation = 0, exchangeGeneration = 0, active, selection, closed;
  const outstanding = new Map();
  let changing;
  const runtime = { workspaceId: "v2-main-window", version: "2.5.0", signal: lifetime.signal };
  for (const name of ["listSessions", "createSession", "getSessionSnapshot", "getSessionReadCapabilities", "getSessionRun", "startSessionRun", "stopSessionRun", "getSessionMessages"]) {
    runtime[name] = async (...args) => {
      const lease = active;
      if (!lease || lease.signal.aborted) throw new Error("V2 session is not active");
      const [sessionId] = args;
      const starting = name === "startSessionRun";
      if (starting && (changing || outstanding.get(sessionId) === null)) throw new Error("Busy");
      const previous = outstanding.get(sessionId);
      if (starting) outstanding.set(sessionId, null);
      const result = await lease[name](...args);
      if (lease !== active || lease.signal.aborted) throw new Error("V2 session revoked");
      if (starting) {
        const id = result.body?.run?.runId ?? result.body?.details?.runId;
        if (id) outstanding.set(sessionId, id);
        else if ([400, 401, 403].includes(result.status) ||
            (result.status === 409 && ["session_busy", "request_conflict"].includes(result.body?.code))) {
          if (previous) outstanding.set(sessionId, previous);
          else outstanding.delete(sessionId);
        }
      }
      if (name === "getSessionRun") settle(sessionId, args[1], result);
      return result;
    };
  }
  runtime.cloudAction = async (...args) => {
    if (!active || active.signal.aborted) throw new Error("V2 session is not active");
    return cloud.action(...args);
  };
  function settle(sessionId, runId, result) {
    const item = result.body?.item;
    if (result.status === 200 && item?.workspaceId === runtime.workspaceId && item.sessionId === sessionId &&
        item.runId === runId && outstanding.get(sessionId) === runId &&
        ["completed", "failed", "aborted"].includes(item.state)) outstanding.delete(sessionId);
  }

  // A single relay serves all tabs. A hidden tab's pending turn must never
  // be delivered to a provider selected later in another tab.
  async function activate(target) {
    const key = JSON.stringify([target?.organizationId, target?.providerRowId, target?.modelId]);
    if (changing) {
      if (changing.key === key) return changing.promise;
      throw new Error("Busy");
    }
    if (active && !active.signal.aborted && key === selection) return;
    const expected = generation;
    const change = { key, promise: Promise.resolve().then(async () => {
      if (expected !== generation || lifetime.signal.aborted) throw new Error("Session revoked");
      if (active) {
        const lease = active;
        for (const [sessionId, runId] of outstanding) {
          if (!runId) throw new Error("Busy");
          const result = await lease.getSessionRun(sessionId, runId);
          if (active !== lease) throw new Error("Session revoked");
          settle(sessionId, runId, result);
        }
        if (outstanding.size) throw new Error("Busy");
        await cloud.selectModel(target);
        if (active !== lease || lease.signal.aborted) throw new Error("Session revoked");
      } else {
        const lease = await cloud.activate(target);
        if (generation !== expected || lifetime.signal.aborted || lease.signal.aborted) {
          await lease.close();
          throw new Error("Session revoked");
        }
        active = lease;
        lease.signal.addEventListener("abort", () => { if (active === lease) void fence(); }, { once: true });
      }
      selection = key;
    }) };
    changing = change;
    try { await change.promise; }
    finally { if (changing === change) changing = undefined; }
  }
  runtime.preferredModel = organizationId => cloud.preferredModel(organizationId);
  const binding = registerV2MainWindowSessionIpc({ ipcMain, webContents, rendererUrl, runtime, activate, fence, signOut });
  function invalidate() {
    generation++;
    outstanding.clear();
    changing = undefined;
    const previous = active;
    active = undefined;
    if (previous) {
      try { binding.invalidate(); } catch { lifetime.abort(); }
    }
  }
  function fence() {
    invalidate();
    return cloud.fence();
  }
  function signOut() {
    exchangeGeneration++;
    invalidate();
    return cloud.revoke();
  }
  function close() {
    generation++;
    lifetime.abort();
    active = undefined;
    return closed ??= cloud.close();
  }
  webContents.once("destroyed", close);
  webContents.once("render-process-gone", close);
  webContents.on("did-start-navigation", (event, _url, inPlace, mainFrame) => {
    if (binding.isBound() && (event.isMainFrame ?? mainFrame) && !(event.isSameDocument ?? inPlace)) void close();
  });
  return { close, observe(event, url, method) {
    if (!binding.owns(event) || method !== "POST") return;
    if (url === `${api}/auth/sign-out`) { void signOut(); return; }
    if (url === `${api}/v1/me/active-organization`) { void fence(); return; }
    if (url !== `${api}/v1/auth/desktop-handoff/exchange`) return;
    void signOut();
    const expected = exchangeGeneration;
    return (response, body) => {
      if (expected !== exchangeGeneration || !binding.owns(event) || response.redirected || response.url !== url) return;
      cloud.observeExchange({ url, method, status: response.status, body: new TextDecoder().decode(body) });
    };
  } };
}
