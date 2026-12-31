import { createDevV2Cloud } from "./dev-v2-cloud.mjs";
import { registerV2MainWindowSessionIpc } from "./v2-main-window-session-ipc.mjs";
import { v2TestCloudApiBaseUrl as api } from "../scripts/v2-test-cloud-connection.mjs";

export function bindDevV2Window({ profile, webContents, ipcMain, rendererUrl, confirm, cloud = createDevV2Cloud({ profile, confirm }) }) {
  const lifetime = new AbortController();
  let generation = 0, exchangeGeneration = 0, active, selection, closed;
  const runtime = { workspaceId: "v2-main-window", version: "2.5.0", signal: lifetime.signal };
  for (const name of ["listSessions", "createSession", "getSessionSnapshot", "getSessionReadCapabilities", "getSessionRun", "startSessionRun", "stopSessionRun", "getSessionMessages"]) {
    runtime[name] = async (...args) => {
      const lease = active;
      if (!lease || lease.signal.aborted) throw new Error("V2 session is not active");
      const result = await lease[name](...args);
      if (lease !== active || lease.signal.aborted) throw new Error("V2 session revoked");
      return result;
    };
  }
  runtime.cloudAction = async (...args) => {
    if (!active || active.signal.aborted) throw new Error("V2 session is not active");
    return cloud.action(...args);
  };
  async function activate(target) {
    const key = JSON.stringify([target?.organizationId, target?.providerRowId, target?.modelId]);
    if (active && !active.signal.aborted && key === selection) return;
    const expected = generation;
    const lease = await cloud.activate(target);
    if (generation !== expected || lifetime.signal.aborted || lease.signal.aborted) {
      await lease.close();
      throw new Error("V2 session revoked");
    }
    active = lease;
    selection = key;
    lease.signal.addEventListener("abort", () => { if (active === lease) void fence(); }, { once: true });
  }
  const binding = registerV2MainWindowSessionIpc({ ipcMain, webContents, rendererUrl, runtime, activate, fence, signOut });
  function invalidate() {
    generation++;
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
    if (url === `${api}/api/auth/sign-out`) { void signOut(); return; }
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
