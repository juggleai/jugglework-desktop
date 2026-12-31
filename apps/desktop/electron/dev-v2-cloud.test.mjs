import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { bindDevV2Window } from "./dev-v2-window.mjs";
import { v2MainWindowBind } from "./v2-main-window-channels.mjs";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createDevV2Cloud } from "./dev-v2-cloud.mjs";

const production = process.env.JUGGLEWORK_DEV_V2_CLOUD === "production";
const api = production ? "https://work.jugglework.cn/jwork/api" : "https://t-work.jugglework.cn/jwork/api";
const otherApi = production ? "https://t-work.jugglework.cn/jwork/api" : "https://work.jugglework.cn/jwork/api";
const orgs = `${api}/v1/me/orgs`;
const gateway = `${api}/gateway/v1/lpr_test`;
const endpoint = `${gateway}/chat/completions`;
const target = { organizationId: "org_test", providerRowId: "lpr_test", modelId: "demo" };
const member = { activeOrgId: "org_test", orgs: [{ id: "org_test" }] };
const session = char => `jws_${char.repeat(43)}`;
const exchange = (char = "a") => ({ url: `${api}/v1/auth/desktop-handoff/exchange`, method: "POST", status: 200,
  body: JSON.stringify({ token: session(char) }) });
const write = binding => binding.fetchImpl(endpoint, { method: "POST", body: "test" });

function gate() {
  let open = () => {};
  const promise = new Promise(resolve => { open = () => resolve(undefined); });
  return { open, promise };
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "dev-cloud-test-")));
  const f = { profile: { root, bun: "/fake/bun", bin: "/fake/bin" }, calls: [], starts: [], closes: 0,
    respond: undefined, lookup: () => Response.json(member), beforeStart: async () => {},
    runtime: { async close() { f.closes++; } } };
  f.host = createDevV2Cloud({ profile: f.profile,
    async fetchImpl(url, init) {
      f.calls.push({ url, init });
      return url === orgs ? f.lookup() : f.respond?.(url, init) ?? new Response("ok");
    },
    async startRuntime(options) {
      f.starts.push(options);
      await f.beforeStart();
      return f.runtime;
    },
  });
  t.after(async () => { await f.host.close(); await rm(root, { recursive: true, force: true }); });
  return f;
}

function bindWindow(t, f) {
  const rendererUrl = "http://127.0.0.1:53456";
  const frame = { url: rendererUrl + "/#/signin", send() {} };
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false });
  let invoke;
  const ipc = Object.assign(new EventEmitter(), { handle(_, fn) { invoke = fn; }, removeHandler() {} });
  const binding = bindDevV2Window({ confirm: undefined, cloud: f.host, profile: f.profile, webContents: sender, rendererUrl, ipcMain: ipc });
  t.after(() => binding.close());
  const event = { sender, senderFrame: frame };
  ipc.emit(v2MainWindowBind, event);
  return { binding, event, call: (name, ...args) => invoke(event, name, args) };
}

test("the bound window revokes the Cloud session on the selected site's sign-out POST", async t => {
  const f = await fixture(t);
  const { binding, event } = bindWindow(t, f);
  const { url, body } = exchange();
  const observe = binding.observe(event, url, "POST");
  observe({ status: 200, url, redirected: false }, new TextEncoder().encode(body));
  binding.observe(event, otherApi + "/auth/sign-out", "POST");
  binding.observe(event, api + "/auth/sign-out", "GET");
  await f.host.activate(target);
  binding.observe(event, api + "/auth/sign-out", "POST");
  assert.equal(f.starts[0].signal.aborted, true);
  await assert.rejects(f.host.activate(target));
});

test("only an exact selected Cloud exchange response can establish a session", async t => {
  const { host, calls } = await fixture(t);
  const { url } = exchange();
  for (const change of [{ url: url + "?x" }, { url: url.replace(api, otherApi) }, { method: "GET" },
    { status: 302 }, { body: { token: session("a") } }, { body: "{" }, { body: session("a") },
    { body: JSON.stringify({ token: "jwgw_" + "a".repeat(43) }) }]) {
    assert.equal(host.observeExchange({ ...exchange(), ...change }), false);
  }
  await assert.rejects(host.activate(target));
  assert.equal(host.observeExchange(exchange()), true);
  for (const change of [{ token: session("b") }, { authorizedGatewayBaseUrl: gateway },
    { providerRowId: "lpr_test/../other" }, { modelId: "" }]) await assert.rejects(host.activate({ ...target, ...change }));
  assert.equal(calls.length, 0);
});

test("activation requires active membership and redacts failures", async t => {
  const f = await fixture(t);
  f.host.observeExchange(exchange());
  for (const lookup of [() => Response.json({ ...member, activeOrgId: null }), () => Response.json({ ...member, orgs: [] }),
    () => Object.defineProperty(Response.json(member), "redirected", { value: true }), () => Response.json(member, { status: 403 }),
    () => { throw new Error(session("a")); }]) {
    f.lookup = lookup;
    await assert.rejects(f.host.activate(target), { message: "Dev v2 Cloud activation failed." });
  }
  assert.equal(f.starts.length, 0);
  f.lookup = () => Response.json(member);
  f.beforeStart = async () => { throw new Error(session("a")); };
  await assert.rejects(f.host.activate(target), { message: "Dev v2 Cloud activation failed." });
});

test("one runtime at a time, private state per login, no replay after revoke or close", async t => {
  const { host, profile, starts, calls, runtime } = await fixture(t);
  host.observeExchange(exchange());
  const pending = host.activate(target);
  await assert.rejects(host.activate(target));
  assert.equal(await pending, runtime);
  await assert.rejects(host.activate(target));
  const [first] = starts;
  assert.deepEqual(first.cloud, { ...target, token: session("a"), authorizedGatewayBaseUrl: gateway });
  assert.equal(first.bun, profile.bun);
  assert.equal(first.bin, profile.bin);
  assert.equal(dirname(first.hostStateDir), profile.root);
  assert.equal((await stat(first.hostStateDir)).mode & 0o777, 0o700);
  assert.equal(calls[0].url, orgs);
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${session("a")}`);
  assert.equal(calls[0].init.redirect, "error");
  await host.revoke();
  assert.ok(first.signal.aborted);
  assert.equal(host.observeExchange(exchange()), false);
  await assert.rejects(host.activate(target));
  host.observeExchange(exchange("b"));
  assert.equal(starts.length, 1);
  await host.activate(target);
  assert.notEqual(first.hostStateDir, starts[1].hostStateDir);
  await host.close();
  assert.equal(host.observeExchange(exchange("c")), false);
  await assert.rejects(host.activate(target));
});

test("only the exact connect and completion paths pass; every POST needs fresh membership", async t => {
  const f = await fixture(t);
  f.host.observeExchange(exchange());
  await f.host.activate(target);
  const [binding] = f.starts;
  const connect = `${api}/v1/llm-providers/lpr_test/connect`;
  await binding.fetchImpl(connect, { method: "GET" });
  for (const url of [endpoint + "?", endpoint.replace("test", "other"), endpoint.replace(api, otherApi), connect]) {
    await assert.rejects(binding.fetchImpl(url, { method: "POST" }));
  }
  await write(binding);
  await write(binding);
  f.lookup = () => Response.json({ ...member, activeOrgId: "org_other" });
  await assert.rejects(write(binding));
  assert.ok(binding.signal.aborted);
  assert.deepEqual(f.calls.map(c => c.url), [orgs, connect, orgs, endpoint, orgs, endpoint, orgs]);
});

test("account replacement during a late org body prevents old writes even in the same org", async t => {
  const f = await fixture(t);
  f.host.observeExchange(exchange());
  await f.host.activate(target);
  const entered = gate(), body = gate();
  f.lookup = () => Object.assign(Response.json(member), {
    async json() { entered.open(); await body.promise; return member; },
  });
  const pending = write(f.starts[0]);
  await entered.promise;
  f.host.observeExchange(exchange("b"));
  f.lookup = () => Response.json(member);
  await f.host.activate(target);
  body.open();
  await assert.rejects(pending);
  await assert.rejects(write(f.starts[0]));
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[2].init.headers.Authorization, `Bearer ${session("b")}`);
  assert.equal(f.closes, 1);
  await write(f.starts[1]);
});

test("revocation while starting disposes a late runtime without publishing it", async t => {
  const f = await fixture(t);
  const entered = gate(), late = gate();
  f.beforeStart = async () => { entered.open(); await late.promise; };
  f.host.observeExchange(exchange());
  const pending = f.host.activate(target);
  await entered.promise;
  await f.host.revoke();
  late.open();
  await assert.rejects(pending);
  assert.equal(f.closes, 1);
  await assert.rejects(write(f.starts[0]));
  assert.equal(f.calls.length, 1);
});

test("concurrent close waits for late startup and asynchronous disposal exactly once", async t => {
  const f = await fixture(t);
  const entered = gate(), late = gate(), disposing = gate(), release = gate();
  f.beforeStart = async () => { entered.open(); await late.promise; };
  f.runtime.close = async () => { f.closes++; disposing.open(); await release.promise; };
  f.host.observeExchange(exchange());
  const rejected = assert.rejects(f.host.activate(target), /activation failed/);
  await entered.promise;
  let finished = 0;
  const closing = [f.host.close(), f.host.close()].map(p => p.then(() => finished++));
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, 0);
    assert.ok(f.starts[0].signal.aborted);
    late.open();
    await disposing.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, 0);
  } finally {
    late.open();
    release.open();
  }
  await Promise.all([...closing, rejected]);
  assert.equal(f.closes, 1);
});

test("persistent state requires authenticated account identity and scopes writable reopen to account and organization across models", async t => {
  const f = await fixture(t);
  f.profile.stateRoot = join(f.profile.root, "state");
  const login = (char, id) => f.host.observeExchange({ ...exchange(char),
    body: JSON.stringify({ token: session(char), user: { id } }) });
  assert.equal(f.host.observeExchange(exchange()), false);
  assert.equal(login("a", "user1"), true);
  await f.host.activate(target);
  const first = f.starts[0];
  assert.equal(first.action, "provision");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(first.hostStateDir, "home"));
  await f.host.revoke();
  assert.equal(login("b", "user1"), true);
  await f.host.activate(target);
  assert.equal(f.starts[1].action, "reopen");
  assert.equal(f.starts[1].hostStateDir, first.hostStateDir);
  await f.host.fence();
  await f.host.activate({ ...target, modelId: "second" });
  assert.equal(f.starts[2].hostStateDir, first.hostStateDir);
  assert.deepEqual(await f.host.preferredModel(target.organizationId), {providerID: target.providerRowId, modelID: "second"});
  await f.host.revoke();
  assert.equal(login("c", "user2"), true);
  assert.equal(await f.host.preferredModel(target.organizationId), null);
  await f.host.activate(target);
  assert.notEqual(f.starts[3].hostStateDir, first.hostStateDir);
});

test("a revoked or mismatched snapshot cannot authorize a Cloud tool request", async t => {
  const f = await fixture(t);
  f.host.observeExchange(exchange());
  await f.host.activate(target);
  f.runtime.getSessionSnapshot = async () => ({status:200,body:{item:{session:{id:"ses_other"}}}});
  await assert.rejects(f.host.action("ses_one", "connections", "{}"));
  const pending = gate();
  f.runtime.getSessionSnapshot = async () => {
    await pending.promise;
    return {status:200,body:{item:{session:{id:"ses_one"}}}};
  };
  const late = f.host.action("ses_one", "connections", "{}");
  await f.host.revoke();
  pending.open();
  await assert.rejects(late);
  assert.deepEqual(f.calls.map(call => call.url), [orgs]);
});

test("model changes require fresh authorization and an idle relay, without replacing the workspace", async t => {
  const f = await fixture(t);
  const { call } = bindWindow(t, f);
  const next = { ...target, providerRowId: "lpr_new", modelId: "next" };
  const baseURL = api + "/gateway/v1/lpr_new";
  const apiKey = "jwgw_" + "b".repeat(43);
  const connections = [];
  let state = "delivered";
  const runId = "00000000-0000-4000-8000-000000000001";
  Object.assign(f.runtime, {
    signal: new AbortController().signal,
    select: value => connections.push(value),
    startSessionRun: () => ({ status: 202, body: { run: { runId } } }),
    getSessionRun: () => ({ status: 200, body: { item: { workspaceId: "v2-main-window", sessionId: "ses_one", runId, state } } }),
  });
  f.profile.stateRoot = join(f.profile.root, "state");
  f.host.observeExchange({ ...exchange(), body: JSON.stringify({ user: { id: "account" }, token: session("a") }) });
  await Promise.all([call("activate", target), call("activate", target)]);
  const [lease] = f.starts;
  await call("startSessionRun", "ses_one", runId, "test");
  await assert.rejects(call("activate", next));
  assert.equal(f.calls.length, 1);
  state = "completed";
  await assert.rejects(call("activate", { ...next, organizationId: "org_other" }));
  await assert.rejects(call("activate", next));
  assert.equal(connections.length, 0);
  await write(lease);
  const requested = gate(), allow = gate();
  f.respond = async (url, init) => {
    if (url === baseURL + "/chat/completions") return new Response("ok");
    assert.equal(url, api + "/v1/llm-providers/lpr_new/connect");
    assert.equal(init.headers.Authorization, "Bearer " + session("a"));
    requested.open();
    await allow.promise;
    return Response.json({ llmProvider: {
      id: next.providerRowId, enabled: true, apiKey, apiKeys: null, models: [{ id: next.modelId }],
      providerConfig: { npm: "@ai-sdk/openai-compatible", api: baseURL, options: { baseURL } },
    } });
  };
  const selection = call("activate", next);
  await requested.promise;
  await assert.rejects(call("startSessionRun", "ses_two", runId, "wait"));
  allow.open();
  await selection;
  assert.deepEqual(connections, [{ baseUrl: baseURL, apiKey, modelId: "next" }]);
  assert.equal(f.starts.length, 1);
  assert.equal(f.closes, 0);
  await assert.rejects(write(lease));
  await lease.fetchImpl(baseURL + "/chat/completions", { method: "POST" });
  f.runtime.startSessionRun = () => ({ status: 409, body: { code: "outcome_unconfirmed" } });
  await call("startSessionRun", "ses_two", runId, "unknown");
  const before = f.calls.length;
  await assert.rejects(call("activate", target), /Busy/);
  assert.equal(f.calls.length, before);
  await call("signOut");
  assert.equal(await call("preferredModel", target.organizationId), null);
  f.host.observeExchange({ ...exchange(), body: JSON.stringify({ user: { id: "account" }, token: session("b") }) });
  assert.deepEqual(await call("preferredModel", target.organizationId), { providerID: "lpr_new", modelID: "next" });
  assert.equal(await call("preferredModel", "org_other"), null);
});
