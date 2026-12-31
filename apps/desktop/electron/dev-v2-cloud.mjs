import { createV2Actions } from "./dev-v2-actions.mjs";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  isV2TestCloudSessionToken, validateV2TestCloudConnectionTarget, v2TestCloudApiBaseUrl as api,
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

  async function activate(input) {
    if (closed || !token || current) throw denied();
    const lease = { controller: new AbortController() };
    current = lease;
    const { signal } = lease.controller;
    try {
      const { organizationId, providerRowId, modelId } = input;
      if (Object.keys(input).some(key => !["organizationId", "providerRowId", "modelId"].includes(key)) ||
          ![bun, bin, root].every(value => typeof value === "string" && isAbsolute(value))) throw denied();
      const authorizedGatewayBaseUrl = `${api}/gateway/v1/${providerRowId}`;
      const target = { organizationId, providerRowId, modelId, authorizedGatewayBaseUrl };
      validateV2TestCloudConnectionTarget(target);
      const connect = `${api}/v1/llm-providers/${providerRowId}/connect`;
      const completions = `${authorizedGatewayBaseUrl}/chat/completions`;

      // Old closures must never borrow a replacement session. Check again
      // after every authorization wait, immediately before issuing the POST.
      async function guardedFetch(url, init) {
        try {
          const request = init.signal ? AbortSignal.any([signal, init.signal]) : signal;
          request.throwIfAborted();
          if (url === completions && init.method === "POST") {
            try { await checkOrg(fetchImpl, token, organizationId, request); }
            catch {
              if (!request.aborted) void stop(lease);
              throw denied();
            }
          } else if (url !== connect || init.method !== "GET") throw denied();
          request.throwIfAborted();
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
        // Only host-observed identity and a newly authorized target may select a slot.
        const digest = createHash("sha256").update(JSON.stringify([api, userId, organizationId, providerRowId, modelId])).digest("hex");
        hostStateDir = join(profile.stateRoot, "cloud-" + digest);
        for (const directory of [profile.stateRoot, hostStateDir]) {
          try { await mkdir(directory, { mode: 0o700 }); }
          catch (error) { if (error.code !== "EEXIST") throw error; }
          const stat = await lstat(directory);
          if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700 ||
              await realpath(directory) !== directory) throw denied();
        }
        if ((await readdir(hostStateDir)).length) action = "reopen";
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
        lease.actions = createV2Actions({ token: credential, organizationId, signal, confirm, fetchImpl, target,
          workspaceKey: "ws_" + createHash("sha256").update("v2-main-window\0" + hostStateDir).digest("hex").slice(0, 32),
          authorize: () => checkOrg(fetchImpl, credential, organizationId, signal) });
        lease.runtime = await startRuntime({ action, cloud: { ...target, token }, bun, bin, hostStateDir, signal, fetchImpl: guardedFetch });
        signal.throwIfAborted();
        lease.runtime.signal?.throwIfAborted();
        lease.runtime.signal?.addEventListener("abort", () => { void stop(lease); }, { once: true });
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

  return Object.freeze({ action, observeExchange, activate, revoke, close, fence: () => current ? stop(current) : cleanup });
}
