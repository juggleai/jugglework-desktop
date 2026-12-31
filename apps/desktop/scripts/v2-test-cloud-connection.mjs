// Development host only. Do not pass the returned gateway credential to a renderer or
// put it in a profile, log, or launch argument.
// Bind login, exchange, actions and provider requests to one host for the process lifetime.
export const v2CloudOrigin = process.env.JUGGLEWORK_DEV_OPENCODE_V2 === "1" &&
  process.env.JUGGLEWORK_DEV_V2_CLOUD === "production"
  ? "https://work.jugglework.cn" : "https://t-work.jugglework.cn";
export const v2TestCloudBaseUrl = `${v2CloudOrigin}/jwork`;
export const v2TestCloudApiBaseUrl = `${v2TestCloudBaseUrl}/api`;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
export const isV2TestCloudSessionToken = value => matches(/^jws_[A-Za-z0-9_-]{43}$/, value);

function isAuthorizedGatewayBaseUrl(value, providerRowId) {
  if (typeof value !== "string") return false;
  const url = URL.parse(value);
  // Require the canonical URL, including the exact row path. This excludes
  // userinfo, query, fragment, aliases and URL-parser path normalization.
  return url?.protocol === "https:" &&
    value === `${url.origin}/jwork/api/gateway/v1/${providerRowId}`;
}

// Check the binding target before consuming a single-use handoff grant.
export function validateV2TestCloudConnectionTarget({ organizationId, providerRowId, modelId, authorizedGatewayBaseUrl }) {
  if (!matches(/^org_[A-Za-z0-9_-]+$/, organizationId) ||
      !matches(/^lpr_[A-Za-z0-9_-]+$/, providerRowId) ||
      typeof modelId !== "string" || !modelId || modelId.length > 256 || modelId !== modelId.trim() ||
      /[\x00-\x1f\x7f]/.test(modelId)) {
    throw new Error("Invalid v2 test Cloud connection inputs.");
  }
  if (!isAuthorizedGatewayBaseUrl(authorizedGatewayBaseUrl, providerRowId)) {
    throw new Error("Missing or invalid v2 test gateway authorization.");
  }
}

/**
 * Supply a newly issued session token whose active org is organizationId.
 * authorizedGatewayBaseUrl is the full per-row HTTPS URL, independently known
 * to the trusted host before this call (never learned from the response).
 */
export async function resolveV2TestCloudConnection(options) {
  const {
    token, organizationId, providerRowId, modelId, authorizedGatewayBaseUrl,
    fetchImpl = globalThis.fetch, signal,
  } = options ?? {};
  // An organization API key is not interchangeable with a session token:
  // OrganizationService.Resolve ignores the organization hint for API keys.
  if (!isV2TestCloudSessionToken(token) || typeof fetchImpl !== "function") {
    throw new Error("Invalid v2 test Cloud connection inputs.");
  }
  validateV2TestCloudConnectionTarget({ organizationId, providerRowId, modelId, authorizedGatewayBaseUrl });

  const url = `${v2TestCloudApiBaseUrl}/v1/llm-providers/${providerRowId}/connect`;
  signal?.throwIfAborted();
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "x-jugglework-org-id": organizationId,
        "x-jugglework-legacy-org-id": organizationId,
      },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("v2 test Cloud connect request failed.");
  }
  if (response?.redirected || (response?.url && response.url !== url) ||
      (response?.status >= 300 && response.status < 400)) {
    throw new Error("v2 test Cloud connect redirect denied.");
  }
  if (response?.status !== 200) throw new Error("v2 test Cloud connect denied.");

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Invalid v2 test Cloud connect response.");
  }
  const provider = payload?.llmProvider;
  signal?.throwIfAborted();
  const config = provider?.providerConfig;
  // The current server does not echo organizationId. Its connect handler
  // requires the requested org to be active for this session, then looks up
  // the row within that org. Refuse a contradictory echo if one is present.
  if ((payload?.organizationId !== undefined && payload.organizationId !== organizationId) ||
      (provider?.organizationId !== undefined && provider.organizationId !== organizationId) ||
      provider?.id !== providerRowId || provider.enabled !== true ||
      !Array.isArray(provider.models) || !provider.models.some(model => model?.id === modelId) ||
      !matches(/^jwgw_[A-Za-z0-9_-]{43}$/, provider.apiKey) || provider.apiKeys !== null ||
      config?.npm !== "@ai-sdk/openai-compatible" || config.api !== authorizedGatewayBaseUrl ||
      config.options?.baseURL !== authorizedGatewayBaseUrl) {
    throw new Error("Invalid v2 test Cloud connect response.");
  }

  if (options.requireImage) {
    const metadata = provider.models.find(model => model.id === modelId)?.config;
    const billing = metadata?.managedMediaBilling;
    if (metadata?.imageGeneration?.textToImage !== true ||
        (billing?.required === true && (billing.version !== 1 || billing.supported !== true)))
      throw new Error("Image generation unavailable");
  }
  return { baseUrl: authorizedGatewayBaseUrl, apiKey: provider.apiKey, modelId };
}
