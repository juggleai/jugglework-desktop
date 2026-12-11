import assert from "node:assert/strict";
import { test } from "node:test";
import { startV2TestCloudRuntimeFromHandoff } from "./v2-test-cloud-handoff.mjs";

const stageUrl = "https://t-work.jugglework.cn/jwork";
const exchangeUrl = `${stageUrl}/api/v1/auth/desktop-handoff/exchange`;
const orgsUrl = `${stageUrl}/api/v1/me/orgs`;
const grant = "g".repeat(32);
const token = `jws_${"s".repeat(43)}`;
const gatewayKey = `jwgw_${"k".repeat(43)}`;
const link = `jugglework://den-auth?denBaseUrl=${encodeURIComponent(stageUrl)}&grant=${grant}`;
const organizationId = "org_fixture";
const providerRowId = "lpr_fixture";
const connectUrl = `${stageUrl}/api/v1/llm-providers/${providerRowId}/connect`;
const cloud = { organizationId, providerRowId, modelId: "fixture/text",
  authorizedGatewayBaseUrl: `${stageUrl}/api/gateway/v1/${providerRowId}` };
const membership = { activeOrgId: organizationId, orgs: [{ id: organizationId }] };

function scrubbed(message, name = "Error") {
  return error => {
    assert.equal(error.name, name);
    assert.equal(error.message, message);
    assert.equal(Object.hasOwn(error, "cause"), false);
    for (const secret of [grant, token, gatewayKey]) assert.ok(!String(error.stack).includes(secret));
    return true;
  };
}

test("staging grants and links follow exchange → exact organization lookup → existing provider connect", async () => {
  for (const handoff of [grant, link, link.replace("jugglework:", "jugglework-dev:")]) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, ...init });
      if (url === exchangeUrl) return Response.json({ token, im: { token: "ignored-im-token" } });
      if (url === orgsUrl) return Response.json(membership);
      // Stop before listening on a local port or spawning the worker in unit tests.
      throw new Error(`${grant} ${token} ${gatewayKey}`);
    };
    await assert.rejects(startV2TestCloudRuntimeFromHandoff({ handoff, cloud, fetchImpl }),
      scrubbed("v2 test Cloud runtime binding failed."));
    assert.deepEqual(calls.map(({ url, method }) => [url, method]), [
      [exchangeUrl, "POST"], [orgsUrl, "GET"], [connectUrl, "GET"],
    ]);
    assert.deepEqual(calls.map(({ headers, body }) => [headers, body]), [
      [{ Accept: "application/json", "Content-Type": "application/json" }, JSON.stringify({ grant })],
      [{ Accept: "application/json", Authorization: `Bearer ${token}` }, undefined],
      [{ Accept: "application/json", Authorization: `Bearer ${token}`,
        "x-jugglework-org-id": organizationId, "x-jugglework-legacy-org-id": organizationId }, undefined],
    ]);
    for (const call of calls) {
      assert.equal(call.redirect, "error");
      assert.equal(call.credentials, "omit");
      assert.equal(call.cache, "no-store");
      assert.ok(call.signal instanceof AbortSignal);
    }
  }
});

test("unsafe or malformed handoffs and invalid binding targets do not consume a grant", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; };
  for (const handoff of [
    undefined, "", token, grant.slice(1),
    link.replace("t-work.jugglework.cn", "work.jugglework.cn"),
    link.replace("t-work.jugglework.cn", "t-work.jugglework.cn.evil.invalid"),
    link.replace("https%3A", "http%3A"),
    link.replace("%2Fjwork", "%2Fjwork%2F..%2Fjwork"),
    link.replace("den-auth", "other-route"), link.replace("jugglework://", "https://"),
    `jugglework://den-auth?grant=${grant}`, `${link}&grant=${grant}`, `${link}#`,
  ]) {
    await assert.rejects(startV2TestCloudRuntimeFromHandoff({ handoff, cloud, fetchImpl }),
      scrubbed("Invalid v2 test Cloud handoff inputs."));
  }
  await assert.rejects(startV2TestCloudRuntimeFromHandoff({ handoff: grant, cloud }),
    scrubbed("Invalid v2 test Cloud handoff inputs."));
  for (const target of [
    { organizationId: "org_fixture " }, { providerRowId: "lpr_fixture/../lpr_other" },
    { modelId: "" }, { modelId: "m".repeat(257) },
  ]) {
    await assert.rejects(startV2TestCloudRuntimeFromHandoff({ handoff: grant, cloud: { ...cloud, ...target }, fetchImpl }),
      scrubbed("Invalid v2 test Cloud connection inputs."));
  }
  for (const authorizedGatewayBaseUrl of [
    undefined, `${stageUrl}/api/gateway/v1/lpr_other`,
    cloud.authorizedGatewayBaseUrl.replace("t-work.jugglework.cn", "elsewhere.invalid"),
  ]) {
    await assert.rejects(startV2TestCloudRuntimeFromHandoff({
      handoff: grant, cloud: { ...cloud, authorizedGatewayBaseUrl }, fetchImpl,
    }), scrubbed("Missing or invalid v2 test gateway authorization."));
  }
  assert.equal(calls, 0);
});

test("membership and active ID must both match exactly, with no activation or fallback", async () => {
  for (const orgs of [
    { ...membership, activeOrgId: "personal_fixture" },
    { ...membership, activeOrgId: null },
    { ...membership, activeOrgId: organizationId.toUpperCase() },
    { ...membership, orgs: [{ id: "org_other", slug: organizationId }] },
    { ...membership, orgs: { id: organizationId } },
  ]) {
    const calls = [];
    await assert.rejects(startV2TestCloudRuntimeFromHandoff({ handoff: grant, cloud, fetchImpl: async url => {
      calls.push(url);
      return Response.json(url === exchangeUrl ? { token, activeOrgId: organizationId } : orgs);
    } }), scrubbed("The requested organization must already be active in the v2 test Cloud session."));
    assert.deepEqual(calls, [exchangeUrl, orgsUrl]);
  }
});

test("exchange accepts only a session token from the JSON body", async () => {
  for (const payload of [{}, { token: gatewayKey }, { token: `${token}\n` }, { accessToken: token }]) {
    const calls = [];
    await assert.rejects(startV2TestCloudRuntimeFromHandoff({ handoff: grant, cloud, fetchImpl: async url => {
      calls.push(url);
      return Response.json(payload, { headers: { "Set-Cookie": `session=${token}` } });
    } }), scrubbed("Invalid v2 test Cloud handoff exchange response."));
    assert.deepEqual(calls, [exchangeUrl]);
  }
});

test("both auth steps reject redirects and scrub failures without reading rejected bodies or retrying", async () => {
  const poison = () => { throw new Error(`${grant} ${token} ${gatewayKey}`); };
  let bodyReads = 0;
  const json = () => { bodyReads++; poison(); };
  for (const [url, stage] of [[exchangeUrl, "handoff exchange"], [orgsUrl, "organization lookup"]]) {
    for (const [reply, message] of [
      [() => ({ status: 307, json }), `v2 test Cloud ${stage} redirect denied.`],
      [() => ({ status: 200, redirected: true, url, json }), `v2 test Cloud ${stage} redirect denied.`],
      [() => ({ status: 200, url: `${url}/other`, json }), `v2 test Cloud ${stage} redirect denied.`],
      [() => ({ status: 404, json }), `v2 test Cloud ${stage} denied.`],
      [poison, `v2 test Cloud ${stage} request failed.`],
      [() => ({ status: 200, json: poison }), `Invalid v2 test Cloud ${stage} response.`],
    ]) {
      const calls = [];
      await assert.rejects(startV2TestCloudRuntimeFromHandoff({ handoff: grant, cloud, fetchImpl: async endpoint => {
        calls.push(endpoint);
        return endpoint === url ? reply() : Response.json({ token });
      } }), scrubbed(message));
      assert.deepEqual(calls, url === exchangeUrl ? [exchangeUrl] : [exchangeUrl, orgsUrl]);
    }
  }
  assert.equal(bodyReads, 0);
});

test("cancellation stops before exchange or before binding without exposing the abort reason", async () => {
  for (const abortBeforeExchange of [true, false]) {
    const controller = new AbortController();
    const abort = () => controller.abort(new Error(`${grant} ${token} ${gatewayKey}`));
    if (abortBeforeExchange) abort();
    const calls = [];
    await assert.rejects(startV2TestCloudRuntimeFromHandoff({ handoff: grant, cloud, signal: controller.signal,
      fetchImpl: async url => {
        calls.push(url);
        if (url === exchangeUrl) return Response.json({ token });
        return { status: 200, json() { abort(); return membership; } };
      },
    }), scrubbed("v2 test Cloud handoff cancelled.", "AbortError"));
    assert.deepEqual(calls, abortBeforeExchange ? [] : [exchangeUrl, orgsUrl]);
  }
});
