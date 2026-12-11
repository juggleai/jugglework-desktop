import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveV2TestCloudConnection } from "./v2-test-cloud-connection.mjs";

const providerRowId = "lpr_fixture";
const modelId = "fixture/chat-model";
const connectUrl = `https://t-work.jugglework.cn/jwork/api/v1/llm-providers/${providerRowId}/connect`;
const gatewayPath = `/jwork/api/gateway/v1/${providerRowId}`;
const inputs = {
  token: `jws_${"A".repeat(43)}`,
  organizationId: "org_fixture",
  providerRowId,
  modelId,
  authorizedGatewayBaseUrl: `https://t-work.jugglework.cn${gatewayPath}`,
};
const apiKey = `jwgw_${"B".repeat(42)}A`;
const invalidInputs = { message: "Invalid v2 test Cloud connection inputs." };
const invalidGateway = { message: "Missing or invalid v2 test gateway authorization." };
const invalidResponse = { message: "Invalid v2 test Cloud connect response." };

function connectionPayload(baseUrl = inputs.authorizedGatewayBaseUrl) {
  return {
    llmProvider: {
      id: providerRowId,
      providerId: "fixture-provider-slug",
      enabled: true,
      models: [{ id: "other-model" }, { id: modelId }],
      providerConfig: {
        npm: "@ai-sdk/openai-compatible", api: baseUrl, options: { baseURL: baseUrl },
      },
      apiKey,
      apiKeys: null,
    },
  };
}

test("one staging GET uses just the explicit session and org; returns only host connection material", async () => {
  const calls = [];
  const result = await resolveV2TestCloudConnection({
    ...inputs,
    fetchImpl: async (...args) => {
      calls.push(args);
      return Response.json(connectionPayload());
    },
  });
  assert.equal(calls.length, 1);
  const [[url, { signal, ...init }]] = calls;
  assert.equal(url, connectUrl);
  assert.deepEqual(init, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${inputs.token}`,
      "x-jugglework-org-id": inputs.organizationId,
      "x-jugglework-legacy-org-id": inputs.organizationId,
    },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
  });
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(result, { baseUrl: inputs.authorizedGatewayBaseUrl, apiKey, modelId });
});

test("missing inputs and unsafe or wrong-row gateway authorizations fail before fetch", async () => {
  let calls = 0;
  const resolve = overrides => resolveV2TestCloudConnection({
    ...inputs, ...overrides, fetchImpl: async () => { calls++; },
  });
  for (const field of ["token", "organizationId", "providerRowId", "modelId"]) {
    await assert.rejects(resolve({ [field]: undefined }), invalidInputs, field);
  }
  await assert.rejects(resolve({ token: apiKey }), invalidInputs);
  await assert.rejects(resolve({ token: `jwak_${"A".repeat(43)}` }), invalidInputs);
  await assert.rejects(resolve({ providerRowId: "lpr_fixture/../lpr_other" }), invalidInputs);
  for (const url of [
    undefined,
    `http://t-work.jugglework.cn${gatewayPath}`,
    `https://t-work.jugglework.cn@elsewhere.invalid${gatewayPath}`,
    `https://t-work.jugglework.cn${gatewayPath}?`,
    `https://t-work.jugglework.cn${gatewayPath}#`,
    `https://t-work.jugglework.cn/jwork/api/gateway/v1/lpr_other`,
    `${inputs.authorizedGatewayBaseUrl}/chat/completions`,
  ]) {
    await assert.rejects(resolve({ authorizedGatewayBaseUrl: url }), invalidGateway);
  }
  assert.equal(calls, 0);
});

test("a different gateway origin requires independent, exact host authorization", async () => {
  const authorizedGatewayBaseUrl = `https://staging-gateway.example.invalid${gatewayPath}`;
  const fetchImpl = async () => Response.json(connectionPayload(authorizedGatewayBaseUrl));
  await assert.rejects(resolveV2TestCloudConnection({ ...inputs, fetchImpl }), invalidResponse);
  assert.deepEqual(await resolveV2TestCloudConnection({ ...inputs, authorizedGatewayBaseUrl, fetchImpl }), {
    baseUrl: authorizedGatewayBaseUrl, apiKey, modelId,
  });

  const payload = connectionPayload();
  payload.llmProvider.providerConfig.options.baseURL = authorizedGatewayBaseUrl;
  await assert.rejects(resolveV2TestCloudConnection({
    ...inputs, fetchImpl: async () => Response.json(payload),
  }), invalidResponse);
});

test("wrong organization, wrong row or model, and non-gateway material are refused", async () => {
  const cases = {
    "contradictory organization": payload => { payload.organizationId = "org_other"; },
    "provider organization mismatch": ({ llmProvider }) => { llmProvider.organizationId = "org_other"; },
    "provider slug is not a row": ({ llmProvider }) => { llmProvider.id = llmProvider.providerId; },
    "model names are not IDs and ID matching is exact": ({ llmProvider }) => {
      llmProvider.models = [{ id: modelId.toUpperCase(), name: modelId }];
    },
    "disabled row": ({ llmProvider }) => { llmProvider.enabled = false; },
    "no credential": ({ llmProvider }) => { delete llmProvider.apiKey; },
    "direct vendor credential": ({ llmProvider }) => { llmProvider.apiKey = "fake-vendor-key"; },
    "no gateway projection": ({ llmProvider }) => { delete llmProvider.providerConfig; },
  };
  for (const [label, mutate] of Object.entries(cases)) {
    const payload = connectionPayload();
    mutate(payload);
    await assert.rejects(resolveV2TestCloudConnection({
      ...inputs, fetchImpl: async () => Response.json(payload),
    }), invalidResponse, label);
  }
});

test("authorization failure and redirects never read or expose response details", async () => {
  let read = false;
  const json = () => { read = true; return connectionPayload(); };
  for (const status of [401, 403, 404]) {
    await assert.rejects(resolveV2TestCloudConnection({ ...inputs, fetchImpl: async () => ({ status, json }) }), {
      message: "v2 test Cloud connect denied.",
    });
  }
  for (const response of [
    { status: 307, url: connectUrl },
    { status: 200, url: connectUrl, redirected: true },
    { status: 200, url: "https://elsewhere.invalid/connect" },
  ]) {
    await assert.rejects(resolveV2TestCloudConnection({
      ...inputs, fetchImpl: async () => ({ ...response, json }),
    }), { message: "v2 test Cloud connect redirect denied." });
  }
  assert.equal(read, false);
});

test("transport and JSON parse errors are replaced without retaining their cause", async () => {
  const fail = () => { throw new Error(`${inputs.token} ${apiKey} ${connectUrl}`); };
  const sanitized = message => error => error.message === message && !Object.hasOwn(error, "cause");
  await assert.rejects(resolveV2TestCloudConnection({ ...inputs, fetchImpl: fail }),
    sanitized("v2 test Cloud connect request failed."));
  await assert.rejects(resolveV2TestCloudConnection({
    ...inputs, fetchImpl: async () => ({ status: 200, json: fail }),
  }), sanitized(invalidResponse.message));
});
