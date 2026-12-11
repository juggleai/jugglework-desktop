import {
  isV2TestCloudSessionToken, v2TestCloudApiBaseUrl, v2TestCloudBaseUrl, validateV2TestCloudConnectionTarget,
} from "./v2-test-cloud-connection.mjs";
import { startV2TestCloudRuntime } from "./v2-test-cloud-runtime.mjs";

// The server issues 24 random bytes encoded as unpadded base64url.
const grantPattern = /^[A-Za-z0-9_-]{32}$/;

function parseGrant(handoff) {
  if (typeof handoff !== "string") return null;
  const input = handoff.trim();
  if (grantPattern.test(input)) return input;
  // The deep link is data, never the source of a request destination.
  if (!/^jugglework(?:-dev)?:\/\/den-auth\?/.test(input) || /[\x00-\x20\x7f#]/.test(input)) return null;
  const params = URL.parse(input)?.searchParams;
  const grant = params?.get("grant");
  return params?.size === 2 && params.get("denBaseUrl") === v2TestCloudBaseUrl &&
    grant !== null && grantPattern.test(grant) ? grant : null;
}

function checkAbort(signal) {
  // An abort reason can be supplied by the caller; never propagate it.
  if (signal?.aborted) throw new DOMException("v2 test Cloud handoff cancelled.", "AbortError");
}

async function requestJson(path, init, stage, fetchImpl, signal) {
  checkAbort(signal);
  const url = `${v2TestCloudApiBaseUrl}${path}`;
  const timeout = AbortSignal.timeout(15_000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await fetchImpl(url, { ...init, credentials: "omit", redirect: "error", cache: "no-store", signal: deadline });
    deadline.throwIfAborted();
  } catch {
    checkAbort(signal);
    throw new Error(`v2 test Cloud ${stage} request failed.`);
  }
  if (response?.redirected || (response?.url && response.url !== url) ||
      (response?.status >= 300 && response.status < 400)) {
    throw new Error(`v2 test Cloud ${stage} redirect denied.`);
  }
  if (response?.status !== 200) throw new Error(`v2 test Cloud ${stage} denied.`);
  try {
    const body = await response.json();
    deadline.throwIfAborted();
    return body;
  } catch {
    checkAbort(signal);
    throw new Error(`Invalid v2 test Cloud ${stage} response.`);
  }
}

/** Main-only startup for an isolated staging host. Pass a fresh staging grant
 * or den-auth link in memory and a trusted fetch implementation that does not
 * log requests. Supply the independently authorized org/row/model/gateway in
 * cloud, and a private hostStateDir as with startV2TestCloudRuntime. Keep the
 * returned runtime lease in Main and close it when leaving the isolated host.
 *
 * No implicit activation: the exchanged session must already have the exact
 * org active (a fresh login may land in Personal). On mismatch, select the org
 * explicitly in staging and obtain a new handoff; the exchange consumes it.
 */
export async function startV2TestCloudRuntimeFromHandoff({ handoff, cloud, bun, bin, hostStateDir, signal, fetchImpl } = {}) {
  checkAbort(signal);
  const grant = parseGrant(handoff);
  if (!grant || typeof fetchImpl !== "function") throw new Error("Invalid v2 test Cloud handoff inputs.");

  const { organizationId, providerRowId, modelId, authorizedGatewayBaseUrl } = cloud ?? {};
  const target = { organizationId, providerRowId, modelId, authorizedGatewayBaseUrl };
  validateV2TestCloudConnectionTarget(target);
  if (authorizedGatewayBaseUrl !== `${v2TestCloudApiBaseUrl}/gateway/v1/${providerRowId}`) {
    throw new Error("Missing or invalid v2 test gateway authorization.");
  }

  const exchange = await requestJson("/v1/auth/desktop-handoff/exchange", {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ grant }),
  }, "handoff exchange", fetchImpl, signal);
  const token = exchange?.token;
  if (!isV2TestCloudSessionToken(token)) throw new Error("Invalid v2 test Cloud handoff exchange response.");

  const membership = await requestJson("/v1/me/orgs", {
    method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
  }, "organization lookup", fetchImpl, signal);
  if (membership?.activeOrgId !== organizationId || !Array.isArray(membership.orgs) ||
      !membership.orgs.some(org => org?.id === organizationId)) {
    throw new Error("The requested organization must already be active in the v2 test Cloud session.");
  }

  try {
    checkAbort(signal);
    return await startV2TestCloudRuntime({ cloud: { ...target, token }, bun, bin, hostStateDir, signal, fetchImpl });
  } catch {
    checkAbort(signal);
    throw new Error("v2 test Cloud runtime binding failed.");
  }
}
