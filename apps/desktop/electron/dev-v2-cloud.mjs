import { createHash } from "node:crypto";
import { chmod, mkdtemp, realpath } from "node:fs/promises";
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
 * @param {{profile: {bun: string, bin: string, root: string}, fetchImpl?: typeof fetch,
 *   startRuntime?: (options: Parameters<typeof startV2TestCloudRuntime>[0]) =>
 *     Promise<{signal?: AbortSignal, close(): void | Promise<void>}>}} options
 */
export function createDevV2Cloud({ profile, fetchImpl = globalThis.fetch, startRuntime = startV2TestCloudRuntime }) {
  const { bun, bin, root } = profile ?? {};
  const seen = new Set();
  const starting = new Set();
  let closed = false;
  let token;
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
    token = undefined;
    return current ? stop(current) : cleanup;
  }

  /** @param {{url?: string, method?: string, status?: number, body?: unknown}} [exchange] */
  function observeExchange({ url, method, status, body } = {}) {
    if (closed || url !== exchangeUrl || method !== "POST" || status !== 200) return false;
    let next;
    try { if (typeof body === "string") next = JSON.parse(body)?.token; } catch { /* fail closed */ }
    if (!isV2TestCloudSessionToken(next)) {
      void revoke();
      return false;
    }
    const fingerprint = createHash("sha256").update(next).digest("hex");
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    void revoke();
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
      const parent = await realpath(root);
      signal.throwIfAborted();
      const hostStateDir = await mkdtemp(join(parent, "dev-v2-cloud-"));
      await chmod(hostStateDir, 0o700);
      signal.throwIfAborted();
      // Register before invoking the starter, including synchronous aborts.
      // Only close joins starts: stop must never wait on its own activation.
      const startup = Promise.resolve().then(async () => {
        signal.throwIfAborted();
        lease.runtime = await startRuntime({ cloud: { ...target, token }, bun, bin, hostStateDir, signal, fetchImpl: guardedFetch });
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

  return Object.freeze({ observeExchange, activate, revoke, close, fence: () => current ? stop(current) : cleanup });
}
