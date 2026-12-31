import { createV2Actions } from "./dev-v2-actions.mjs";
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, readFile, rename, writeFile, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  isV2TestCloudSessionToken, resolveV2TestCloudConnection, validateV2TestCloudConnectionTarget, v2TestCloudApiBaseUrl as api,
} from "../scripts/v2-test-cloud-connection.mjs";
import { startV2TestCloudRuntime } from "../scripts/v2-test-cloud-runtime.mjs";

const exchangeUrl = `${api}/v1/auth/desktop-handoff/exchange`;
const orgsUrl = `${api}/v1/me/orgs`;
const policy = { redirect: "error", credentials: "omit", cache: "no-store" };
const denied = () => new Error("Dev v2 Cloud access denied.");

async function checkOrg(fetchImpl, token, organizationId, parent) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(15_000)]);
  signal.throwIfAborted();
  const response = await fetchImpl(orgsUrl, {
    ...policy, method: "GET", signal, headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
  });
  signal.throwIfAborted();
  if (response.status !== 200 || response.redirected || (response.url && response.url !== orgsUrl)) throw denied();
  const data = await response.json();
  signal.throwIfAborted();
  if (data?.activeOrgId !== organizationId || !Array.isArray(data.orgs) ||
      !data.orgs.some(org => org?.id === organizationId)) throw denied();
}

// Main only. Observe the actual, non-redirected __fetch response, never IPC
// arguments. Main must discard superseded login requests before observation.
/**
 * @param {{profile: {bun: string, bin: string, root: string, stateRoot?: string}, confirm?: (detail: string) => Promise<boolean>, fetchImpl?: typeof fetch,
 *   startRuntime?: (options: Parameters<typeof startV2TestCloudRuntime>[0]) =>
 *     Promise<{signal?: AbortSignal, close(): void | Promise<void>}>}} options
 */
export function createDevV2Cloud({ profile, confirm, fetchImpl = globalThis.fetch, startRuntime = startV2TestCloudRuntime }) {
  const { bun, bin, root } = profile ?? {};
  const seen = new Set();
  const starting = new Set();
  let closed = false;
  let token, userId;
  let current;
  let cleanup = Promise.resolve();

  function stop(lease) {
    if (current === lease) current = undefined;
    lease.controller.abort();
    if (lease.runtime && !lease.closing) {
      lease.closing = Promise.resolve().then(() => lease.runtime.close()).catch(() => {});
      cleanup = Promise.all([cleanup, lease.closing]).then(() => {});
    }
    return cleanup;
  }

  function revoke() {
    token = userId = undefined;
    return current ? stop(current) : cleanup;
  }

  /** @param {{url?: string, method?: string, status?: number, body?: unknown}} [exchange] */
  function observeExchange({ url, method, status, body } = {}) {
    if (closed || url !== exchangeUrl || method !== "POST" || status !== 200) return false;
    let next, account;
    try {
      const data = typeof body === "string" && JSON.parse(body);
      next = data?.token;
      account = data?.user?.id;
    } catch { /* fail closed */ }
    if (!isV2TestCloudSessionToken(next) || (profile.stateRoot && (typeof account !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(account)))) {
      void revoke();
      return false;
    }
    const fingerprint = createHash("sha256").update(next).digest("hex");
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    void revoke();
    userId = account;
    token = next;
    return true;
  }

  function slot(organizationId) {
    if (!profile.stateRoot || !userId || !/^org_[A-Za-z0-9_-]+$/.test(organizationId)) throw denied();
    const digest = createHash("sha256").update(JSON.stringify([api, userId, organizationId])).digest("hex");
    return join(profile.stateRoot, "cloud-" + digest);
  }

  async function preferredModel(organizationId) {
    if (!token || !profile.stateRoot || typeof organizationId !== "string") return null;
    const credential = token;
    try {
      const dir = slot(organizationId);
      const path = join(dir, "model.json");
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size > 4096 || stat.uid !== process.getuid() || await realpath(path) !== path) return null;
      const { providerRowId, modelId } = JSON.parse(await readFile(path, "utf8"));
      if (credential === token && typeof providerRowId === "string" && typeof modelId === "string")
        return { providerID: providerRowId, modelID: modelId };
    } catch { /* A missing or stale preference never grants access. */ }
    return null;
  }

  async function remember(dir, { providerRowId, modelId }, signal) {
    if (!profile.stateRoot) return;
    const tmp = join(dir, ".model-" + randomUUID());
    try {
      await writeFile(tmp, JSON.stringify({ providerRowId, modelId }), { mode: 0o600, flag: "wx" });
      signal.throwIfAborted();
      await rename(tmp, join(dir, "model.json"));
    } catch { await unlink(tmp).catch(() => {}); }
  }

  function modelTarget(input) {
    const { organizationId, providerRowId, modelId } = input;
    if (Object.keys(input).some(key => !["organizationId", "providerRowId", "modelId"].includes(key))) throw denied();
    const target = { organizationId, providerRowId, modelId, authorizedGatewayBaseUrl: `${api}/gateway/v1/${providerRowId}` };
    validateV2TestCloudConnectionTarget(target);
    return target;
  }

  async function selectModel(input) {
    const lease = current;
    const target = modelTarget(input);
    if (!lease?.runtime?.select || lease.selecting || lease.target.organizationId !== target.organizationId) throw denied();
    const { signal } = lease.controller;
    lease.selecting = true;
    try {
      await checkOrg(fetchImpl, token, target.organizationId, signal);
      signal.throwIfAborted();
      const connection = await resolveV2TestCloudConnection({ ...target, token, fetchImpl, signal });
      signal.throwIfAborted();
      lease.runtime.signal?.throwIfAborted();
      // Publish only after authorization. The same engine and database stay open.
      lease.runtime.select(connection);
      lease.target = target;
      lease.actions = lease.makeActions(target);
      await remember(lease.dir, target, signal);
      signal.throwIfAborted();
    } finally { lease.selecting = false; }
  }

  async function activate(input) {
    if (closed || !token || current) throw denied();
    const lease = { controller: new AbortController() };
    current = lease;
    const { signal } = lease.controller;
    try {
      if (![bun, bin, root].every(value => typeof value === "string" && isAbsolute(value))) throw denied();
      const target = modelTarget(input);
      const { organizationId } = target;
      lease.target = target;

      // Old closures must never borrow a replacement session. Check again
      // after every authorization wait, immediately before issuing the POST.
      async function guardedFetch(url, init) {
        try {
          const request = init.signal ? AbortSignal.any([signal, init.signal]) : signal;
          request.throwIfAborted();
          const selected = lease.target;
          const connect = `${api}/v1/llm-providers/${selected.providerRowId}/connect`;
          const completions = `${selected.authorizedGatewayBaseUrl}/chat/completions`;
          if (url === completions && init.method === "POST") {
            try { await checkOrg(fetchImpl, token, organizationId, request); }
            catch {
              if (!request.aborted) void stop(lease);
              throw denied();
            }
          } else if (url !== connect || init.method !== "GET") throw denied();
          request.throwIfAborted();
          if (selected !== lease.target) throw denied();
          const response = await fetchImpl(url, { ...init, ...policy, signal: request });
          request.throwIfAborted();
          if (response.redirected || (response.url && response.url !== url)) throw denied();
          return response;
        } catch { throw denied(); }
      }

      await checkOrg(fetchImpl, token, organizationId, signal);
      signal.throwIfAborted();
      await cleanup;
      signal.throwIfAborted();
      let hostStateDir, action = "provision";
      if (profile.stateRoot) {
        hostStateDir = slot(organizationId);
        for (const directory of [profile.stateRoot, hostStateDir]) {
          try { await mkdir(directory, { mode: 0o700 }); }
          catch (error) { if (error.code !== "EEXIST") throw error; }
          const stat = await lstat(directory);
          if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700 ||
              await realpath(directory) !== directory) throw denied();
        }
        if ((await readdir(hostStateDir)).some(name => name !== "model.json" && !name.startsWith(".model-"))) action = "reopen";
      } else {
        hostStateDir = await mkdtemp(join(await realpath(root), "dev-v2-cloud-"));
        await chmod(hostStateDir, 0o700);
      }
      signal.throwIfAborted();
      // Register before invoking the starter, including synchronous aborts.
      // Only close joins starts: stop must never wait on its own activation.
      const startup = Promise.resolve().then(async () => {
        signal.throwIfAborted();
        const credential = token;
        lease.dir = hostStateDir;
        lease.makeActions = target => createV2Actions({ token: credential, organizationId, signal, confirm, fetchImpl, target,
          workspaceKey: "ws_" + createHash("sha256").update("v2-main-window\0" + hostStateDir).digest("hex").slice(0, 32),
          authorize: () => checkOrg(fetchImpl, credential, organizationId, signal) });
        lease.actions = lease.makeActions(target);
        lease.runtime = await startRuntime({ action, cloud: { ...target, token }, bun, bin, hostStateDir, signal, fetchImpl: guardedFetch });
        signal.throwIfAborted();
        lease.runtime.signal?.throwIfAborted();
        lease.runtime.signal?.addEventListener("abort", () => { void stop(lease); }, { once: true });
        await remember(hostStateDir, target, signal);
        return lease.runtime;
      });
      starting.add(startup);
      try {
        const runtime = await startup;
        signal.throwIfAborted();
        return runtime;
      } finally { starting.delete(startup); }
    } catch {
      await stop(lease);
      throw new Error("Dev v2 Cloud activation failed.");
    }
  }

  async function close() {
    closed = true;
    void revoke();
    await Promise.allSettled(starting);
    await cleanup;
  }

  async function action(sessionId, operation, payload) {
    const lease = current;
    if (!lease?.runtime || lease.controller.signal.aborted || typeof payload !== "string" || payload.length > 16000) throw denied();
    const snapshot = await lease.runtime.getSessionSnapshot(sessionId);
    if (snapshot.status !== 200 || snapshot.body?.item?.session?.id !== sessionId || current !== lease) throw denied();
    const body = await lease.actions(operation, JSON.parse(payload));
    if (current !== lease || lease.controller.signal.aborted) throw denied();
    return { status: 200, body };
  }

  return Object.freeze({ action, observeExchange, activate, preferredModel, selectModel, revoke, close, fence: () => current ? stop(current) : cleanup });
}
