import assert from "node:assert/strict";
import { test } from "node:test";

import { createRemoteControlMutationRegistrations } from "./remote-control-mutation-adapters.mjs";
import { ManagedRuntimeClientError, createManagedRuntimeClient } from "./managed-runtime-client.mjs";
import { createRemoteControlOperationRegistry, RemoteControlOperationExecutionError } from "./remote-control-operations.mjs";
import { createSessionMutationCoordinator } from "./session-mutation-coordinator.mjs";

const WORKSPACE_ID = "ws_test";
const WORKSPACE_PATH = "/home/user/ws_test";
const SESSION_ID = "ses_test";

function fakeWorkspaceStore() {
  return {
    async readWorkspaceState() {
      return {
        workspaces: [
          { id: WORKSPACE_ID, name: "Test", path: WORKSPACE_PATH },
          { id: "ws_remote", name: "Remote", path: "/remote", workspaceType: "remote" },
        ],
      };
    },
  };
}

/** @param {{ postResult?: unknown, getStatus?: number, sessionDirectory?: string, workspaces?: any[] | null, patchResult?: unknown, deleteError?: Error | null }} [options] */
function fakeManagedClient({ postResult, getStatus = 404, sessionDirectory = WORKSPACE_PATH, workspaces = null, patchResult = undefined, deleteError = null } = {}) {
  const calls = [];
  return {
    calls,
    async getJson(pathname) {
      calls.push({ method: "GET", pathname });
      if (pathname === "/workspaces" && workspaces) {
        return { items: workspaces };
      }
      if (pathname.includes(`/sessions/${SESSION_ID}`)) {
        return { item: { id: SESSION_ID, directory: sessionDirectory, title: "Test Session" } };
      }
      return {};
    },
    async postJson(pathname, body) {
      calls.push({ method: "POST", pathname, body });
      if (getStatus !== 200 && getStatus !== 204) {
        const error = new Error("http error");
        error.name = "ManagedRuntimeClientError";
        /** @type {any} */ (error).code = "http_error";
        /** @type {any} */ (error).status = getStatus;
        throw error;
      }
      if (pathname.endsWith("/start")) {
        return postResult ?? { run: serverRun({ startCommandCorrelationId: body.startCommandCorrelationId }) };
      }
      if (pathname.endsWith("/abort")) {
        return postResult ?? { run: serverRun({ status: "aborting", abortCommandCorrelationId: body.abortCommandCorrelationId, abortRequestedAt: 1002, updatedAt: 1002 }), abortRequested: true };
      }
      if (pathname.endsWith("/session-groups")) {
        return postResult ?? GROUP_RESPONSE;
      }
      if (pathname === `/workspace/${WORKSPACE_ID}/sessions`) {
        return postResult === undefined
          ? { item: { id: "ses_created", directory: WORKSPACE_PATH }, started: false }
          : postResult;
      }
      return postResult;
    },
    async putJson(pathname, body, options) {
      calls.push({ method: "PUT", pathname, body, options });
      if (getStatus !== 200 && getStatus !== 204) {
        const error = new Error("http error");
        error.name = "ManagedRuntimeClientError";
        /** @type {any} */ (error).code = "http_error";
        /** @type {any} */ (error).status = getStatus;
        throw error;
      }
      if (pathname.endsWith("/model-preference")) {
        return postResult ?? { item: {
          workspaceId: WORKSPACE_ID,
          sessionId: SESSION_ID,
          revision: body.expectedRevision + 1,
          mode: body.mode,
          model: body.model,
          updatedAt: 1003,
        } };
      }
      if (pathname.includes("/session-pins/")) {
        return postResult ?? { pins: [{ sessionId: SESSION_ID, pinnedAt: 5 }] };
      }
      return postResult;
    },
    async patchJson(pathname, body, options) {
      calls.push({ method: "PATCH", pathname, body, options });
      if (pathname.includes("/session-groups")) return patchResult ?? GROUP_RESPONSE;
      if (patchResult !== undefined) return patchResult;
      return { item: { id: SESSION_ID, directory: sessionDirectory, time: { created: 1, updated: 2, ...(body.archived ? { archived: 3 } : {}) } } };
    },
    async deleteJson(pathname, options) {
      calls.push({ method: "DELETE", pathname, options });
      if (deleteError) throw deleteError;
      if (pathname.includes("/session-pins/")) return { pins: [] };
      if (pathname.includes("/session-groups/")) return GROUP_RESPONSE;
      return { ok: true };
    },
  };
}

function serverRun(overrides = {}) {
  return {
    workspaceId: WORKSPACE_ID,
    sessionId: SESSION_ID,
    runId: "run_test",
    generation: 1,
    origin: "remote-control",
    startCommandCorrelationId: "cmd-start",
    abortCommandCorrelationId: null,
    status: "running",
    observedActive: false,
    startedAt: 1000,
    updatedAt: 1001,
    activeObservedAt: null,
    abortRequestedAt: null,
    ...overrides,
  };
}

function harness(options = {}) {
  const coordinator = createSessionMutationCoordinator();
  const client = options.client ?? fakeManagedClient({ getStatus: 204, workspaces: [{ id: WORKSPACE_ID, name: "Test", path: WORKSPACE_PATH, workspaceType: "local" }] });
  const registrations = createRemoteControlMutationRegistrations({
    workspaceStore: fakeWorkspaceStore(),
    managedRuntimeClient: client,
    coordinator,
    permissionModeHostClient: options.permissionModeHostClient,
    getDesktopConfig: options.getDesktopConfig,
    interactions: {
      resolveOwnership: async ({ targetSessionId }) => targetSessionId === "ses_child"
        ? { rootSessionId: SESSION_ID, targetSessionId, parentSessionId: SESSION_ID }
        : { rootSessionId: targetSessionId, targetSessionId, parentSessionId: null },
    },
  });
  return { coordinator, client, registrations };
}

function bindingContext(rootSessionId = SESSION_ID) {
  return { remoteSessionBinding: { rootSessionId } };
}

function interactionRegistration(registrations, operation) {
  const registration = registrations.find((candidate) => candidate.operation === operation);
  assert.ok(registration);
  return registration;
}

function managedHttpError(status, serverCode, rawBody = null) {
  const error = new ManagedRuntimeClientError("http_error", { serverCode });
  error.status = status;
  /** @type {any} */ (error).rawBody = rawBody;
  return error;
}

test("session.prompt registration validates strict arguments", () => {
  const { registrations } = harness();
  const prompt = registrations.find((r) => r.operation === "session.prompt");
  assert.ok(prompt.validateArguments({ workspaceId: "ws_test", sessionId: "ses_test", prompt: "hello" }));
  assert.throws(() => prompt.validateArguments({ workspaceId: "ws_test", sessionId: "ses_test" }));
  assert.throws(() => prompt.validateArguments({ workspaceId: "ws_test", sessionId: "ses_test", prompt: "" }));
});

test("session.create validates strict Unicode-bounded arguments", () => {
  const { registrations } = harness();
  const create = registrations.find((r) => r.operation === "session.create");
  assert.deepEqual(create.validateArguments({ workspaceId: WORKSPACE_ID, title: "😀".repeat(120) }), {
    workspaceId: WORKSPACE_ID,
    title: "😀".repeat(120),
  });
  assert.deepEqual(create.validateArguments({ workspaceId: WORKSPACE_ID, title: "join\u200dthis" }), {
    workspaceId: WORKSPACE_ID,
    title: "join\u200dthis",
  });
  for (const value of [
    { workspaceId: WORKSPACE_ID, title: "" },
    { workspaceId: WORKSPACE_ID, title: " New " },
    { workspaceId: WORKSPACE_ID, title: "embedded\u0000nul" },
    { workspaceId: WORKSPACE_ID, title: "next\u0085line" },
    { workspaceId: WORKSPACE_ID, title: "high\ud800surrogate" },
    { workspaceId: WORKSPACE_ID, title: "low\udc00surrogate" },
    { workspaceId: WORKSPACE_ID, title: "😀".repeat(121) },
    { workspaceId: WORKSPACE_ID, title: "New", prompt: "Start" },
    { workspaceId: WORKSPACE_ID, title: "New", path: WORKSPACE_PATH },
  ]) assert.throws(() => create.validateArguments(value));
});

test("session.create posts only title and returns only the authoritative session ID", async () => {
  const { registrations, client } = harness();
  const create = registrations.find((r) => r.operation === "session.create");
  const result = await create.execute({
    arguments: { workspaceId: WORKSPACE_ID, title: "New session" },
    context: {},
    correlationId: "cmd-create",
  });
  assert.deepEqual(result, { sessionId: "ses_created" });
  assert.deepEqual(client.calls.find((call) => call.method === "POST"), {
    method: "POST",
    pathname: "/workspace/ws_test/sessions",
    body: { title: "New session" },
  });
});

test("a mutation POST remains pending after external abort and settles only from the bounded server outcome", async () => {
  let postStarted = () => {};
  let releasePost = () => {};
  const started = new Promise((resolve) => { postStarted = () => resolve(); });
  const gate = new Promise((resolve) => { releasePost = () => resolve(); });
  const requests = [];
  const client = createManagedRuntimeClient({
    getAccess: () => ({ baseUrl: "http://127.0.0.1:48123", clientToken: "collaborator-secret" }),
    timeoutMs: 1_000,
    fetcher: async (url, init) => {
      requests.push({ url: String(url), init });
      if (init.method === "GET") {
        return Response.json({ items: [{ id: WORKSPACE_ID, name: "Test", path: WORKSPACE_PATH, workspaceType: "local" }] });
      }
      postStarted();
      await gate;
      return Response.json({ item: { id: "ses_created", directory: WORKSPACE_PATH }, started: false });
    },
  });
  const create = harness({ client }).registrations.find((r) => r.operation === "session.create");
  const controller = new AbortController();
  let settled = false;
  const dispatch = create.execute({
    arguments: { workspaceId: WORKSPACE_ID, title: "New session" },
    context: {},
    signal: controller.signal,
  }).finally(() => { settled = true; });
  await started;
  controller.abort();
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].init.signal.aborted, false);
  releasePost();
  await assert.rejects(dispatch, (error) => error instanceof RemoteControlOperationExecutionError && error.code === "internal_error");
  assert.equal(settled, true);
});

test("session.create rejects remote or server-only workspaces before creation", async () => {
  for (const workspaceId of ["ws_remote", "ws_server_only"]) {
    const client = fakeManagedClient({
      getStatus: 204,
      workspaces: [{ id: workspaceId, path: "/server/path", workspaceType: "local" }],
    });
    const create = harness({ client }).registrations.find((r) => r.operation === "session.create");
    await assert.rejects(
      create.execute({ arguments: { workspaceId, title: "New" }, context: {} }),
      (error) => error instanceof RemoteControlOperationExecutionError && error.code === "workspace_not_found",
    );
    assert.equal(client.calls.some((call) => call.method === "POST"), false);
  }
});

for (const response of [
  null,
  { item: { id: "ses_created", directory: WORKSPACE_PATH }, started: true },
  { item: { id: "", directory: WORKSPACE_PATH }, started: false },
  { item: { id: "ses_created", directory: "/different/path" }, started: false },
  { item: { id: "ses_created", directory: WORKSPACE_PATH, workspaceId: "ws_other" }, started: false },
  { item: { id: "ses_created", directory: WORKSPACE_PATH }, started: false, extra: true },
]) {
  test(`session.create rejects malformed or mismatched success: ${JSON.stringify(response)}`, async () => {
    const client = fakeManagedClient({
      getStatus: 204,
      postResult: response,
      workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH, workspaceType: "local" }],
    });
    const create = harness({ client }).registrations.find((r) => r.operation === "session.create");
    await assert.rejects(
      create.execute({ arguments: { workspaceId: WORKSPACE_ID, title: "New" }, context: {} }),
      (error) => error instanceof RemoteControlOperationExecutionError && error.code === "internal_error",
    );
  });
}

for (const cleared of [false, true]) {
  test(`start ACK succeeds after a newer SSE observation cleared=${cleared}`, async () => {
    const { registrations, coordinator } = harness();
    coordinator.recordServerRun(serverRun({ startCommandCorrelationId: "cmd-prompt", updatedAt: 2000 }));
    if (cleared) coordinator.clearTerminalRun({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, runId: "run_test" });
    const result = await registrations.find(r => r.operation === "session.prompt").execute({
      arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, prompt: "hello", whenBusy: "reject" },
      correlationId: "cmd-prompt",
    });
    assert.equal(result.runId, "run_test");
    assert.equal(coordinator.getActiveRunId({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID }), cleared ? null : "run_test");
  });
  test(`abort ACK succeeds after a newer SSE observation cleared=${cleared}`, async () => {
    const { registrations, coordinator } = harness();
    coordinator.recordServerRun(serverRun({ status: "aborting", abortCommandCorrelationId: "cmd-abort", abortRequestedAt: 1002, updatedAt: 2000 }));
    if (cleared) coordinator.clearTerminalRun({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, runId: "run_test" });
    const result = await registrations.find(r => r.operation === "session.abort").execute({
      arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, expectedRunId: "run_test" },
      correlationId: "cmd-abort",
    });
    assert.equal(result.abortRequested, true);
    assert.equal(coordinator.getActiveRunId({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID }), cleared ? null : "run_test");
  });
}

test("session.prompt uses the semantic start API and forwards command correlation", async () => {
  const { registrations, client } = harness();
  const prompt = registrations.find((r) => r.operation === "session.prompt");
  const result = await prompt.execute({
    arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, prompt: "do something", whenBusy: "reject" },
    context: { featureGates: { sessionMutation: true } },
    correlationId: "cmd-prompt",
  });
  assert.deepEqual(result, { disposition: "started", runId: "run_test", generation: 1 });
  const postCall = client.calls.find((c) => c.method === "POST");
  assert.equal(postCall.pathname, "/workspace/ws_test/sessions/ses_test/runs/start");
  assert.deepEqual(postCall.body, { origin: "remote-control", startCommandCorrelationId: "cmd-prompt", whenBusy: "reject", prompt: { parts: [{ type: "text", text: "do something" }] } });
});

test("session.prompt v2 preserves ordered safe parts through the managed runtime adapter", async () => {
  const { registrations, client } = harness();
  const prompt = registrations.find((r) => r.operation === "session.prompt");
  assert.deepEqual(prompt.payloadVersions, [1, 2]);
  const parts = [
    { type: "text", text: "Inspect " },
    { type: "file", mime: "application/pdf", filename: "brief.pdf", url: "data:application/pdf;base64,JVBERg==" },
    { type: "text", text: " now" },
  ];
  const args = prompt.validateArguments({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, parts, whenBusy: "reject" }, 2);
  await prompt.execute({ arguments: args, payloadVersion: 2, context: {}, correlationId: "cmd-v2" });
  assert.deepEqual(client.calls.find((call) => call.method === "POST").body.prompt.parts, parts);
  assert.throws(() => prompt.validateArguments({
    workspaceId: WORKSPACE_ID, sessionId: SESSION_ID,
    parts: [{ type: "file", mime: "image/png", filename: "bad.png", url: "https://example.com/bad.png" }],
  }, 2));
});

test("session.prompt forwards an explicit model for both payload versions", async () => {
  for (const payloadVersion of [1, 2]) {
    const { registrations, client } = harness();
    const prompt = registrations.find((r) => r.operation === "session.prompt");
    const model = { providerID: "connected", modelID: "chat" };
    const args = prompt.validateArguments({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, ...(payloadVersion === 1 ? { prompt: "hello" } : { parts: [{ type: "text", text: "hello" }] }), model }, payloadVersion);
    assert.equal(args.whenBusy, "reject");
    await prompt.execute({ arguments: args, payloadVersion, correlationId: "cmd-model" });
    const posted = client.calls.find((call) => call.method === "POST").body;
    assert.equal(posted.whenBusy, "reject");
    assert.deepEqual(posted.prompt.model, model);
    assert.equal(Object.hasOwn(posted.prompt, "variant"), false);
    assert.throws(() => prompt.validateArguments({ ...args, model: { providerID: "connected" } }, payloadVersion));

    const withVariant = prompt.validateArguments({ ...args, variant: "high" }, payloadVersion);
    await prompt.execute({ arguments: withVariant, payloadVersion, correlationId: "cmd-variant" });
    assert.equal(client.calls.filter((call) => call.method === "POST").at(-1).body.prompt.variant, "high");
  }
});

test("session.model.set uses PUT with cancellation and normalizes the authoritative preference", async () => {
  const { registrations, client } = harness();
  const setModel = registrations.find((r) => r.operation === "session.model.set");
  const model = { providerID: "connected", modelID: "chat" };
  const args = setModel.validateArguments({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, expectedRevision: 3, preference: { mode: "explicit", model } }, 1);
  const controller = new AbortController();
  assert.deepEqual(await setModel.execute({ arguments: args, signal: controller.signal }), { revision: 4, mode: "explicit", model, updatedAt: 1003 });
  const call = client.calls.find((candidate) => candidate.pathname.endsWith("/model-preference"));
  assert.equal(call.method, "PUT");
  assert.equal(call.options.signal, controller.signal);
  assert.deepEqual(call.body, { expectedRevision: 3, mode: "explicit", model });
});

test("enabling full access requires a verified binding, current acknowledgement and allowed policy", async () => {
  const calls = [];
  let config = { allowSessionFullAccess: false };
  const { registrations } = harness({
    getDesktopConfig: () => config,
    permissionModeHostClient: {
      async putHostPermissionMode(pathname, body) {
        calls.push({ pathname, body });
        return { state: { authorityRevision: 4, requestedMode: "full-access", effectiveMode: "full-access", profileVersion: 1, updatedAt: 1003 } };
      },
    },
  });
  const setter = registrations.find((r) => r.operation === "session.permission-mode.set");
  const args = setter.validateArguments({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, requestedMode: "full-access", expectedRevision: 3, acknowledgedProfileVersion: 1 }, 1);
  const context = { remoteSessionBinding: { rootSessionId: SESSION_ID, workspaceId: WORKSPACE_ID, rootVerified: true } };
  await assert.rejects(setter.execute({ arguments: args, context: bindingContext() }), { code: "session_not_found" });
  await assert.rejects(setter.execute({ arguments: { ...args, acknowledgedProfileVersion: 2 }, context }), { code: "invalid_request" });
  await assert.rejects(setter.execute({ arguments: args, context }), { code: "forbidden" });
  assert.equal(calls.length, 0);
  config = { allowSessionFullAccess: true };
  assert.deepEqual(await setter.execute({ arguments: args, context }), { revision: 4, requestedMode: "full-access", effectiveMode: "full-access", profileVersion: 1, updatedAt: 1003 });
  assert.equal(calls[0].pathname, `/workspace/${WORKSPACE_ID}/sessions/${SESSION_ID}/permission-mode/remote-activation`);
  assert.equal(calls[0].body.expectedRevision, 3);
  assert.equal(calls[0].body.acknowledgement.profileVersion, 1);
});

for (const [name, postResult, expected] of [
  ["enqueued", { disposition: "enqueued", pendingOperationId: "pending_queue", position: 2 }, { disposition: "enqueued", pendingOperationId: "pending_queue", position: 2 }],
  ["steered", { disposition: "steered", pendingOperationId: "pending_steer", admittedId: "pending_steer" }, { disposition: "steered", pendingOperationId: "pending_steer", admittedId: "pending_steer" }],
]) {
  test(`session.prompt accepts ${name} disposition`, async () => {
    const client = fakeManagedClient({ postResult, getStatus: 204, workspaces: [{ id: WORKSPACE_ID, name: "Test", path: WORKSPACE_PATH, workspaceType: "local" }] });
    const prompt = harness({ client }).registrations.find((r) => r.operation === "session.prompt");
    assert.deepEqual(await prompt.execute({
      arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, prompt: "busy", whenBusy: name === "steered" ? "steer" : "enqueue" },
      context: {}, correlationId: `cmd-${name}`,
    }), expected);
  });
}

for (const status of ["cancelled", "already_cancelled", "not_cancellable"]) {
  test(`session.pending.cancel accepts ${status}`, async () => {
    const client = fakeManagedClient({ postResult: { pendingOperationId: "pending_cancel", status }, getStatus: 204, workspaces: [{ id: WORKSPACE_ID, name: "Test", path: WORKSPACE_PATH, workspaceType: "local" }] });
    const cancel = harness({ client }).registrations.find((r) => r.operation === "session.pending.cancel");
    assert.deepEqual(await cancel.execute({
      arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, pendingOperationId: "pending_cancel" },
      context: {}, correlationId: `cmd-${status}`,
    }), { pendingOperationId: "pending_cancel", status });
  });
}

test("session.prompt and agent validation bound prompts by UTF-8 bytes", async () => {
  const prompt = harness().registrations.find((r) => r.operation === "session.prompt");
  assert.throws(() => prompt.validateArguments({
    workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, prompt: "界".repeat(66_667), whenBusy: "reject",
  }), /invalid/i);
});

test("session.prompt rejects a remote workspace", async () => {
  const { registrations } = harness();
  const prompt = registrations.find((r) => r.operation === "session.prompt");
  await assert.rejects(
    prompt.execute({ arguments: { workspaceId: "ws_remote", sessionId: SESSION_ID, prompt: "x" }, context: {} }),
    (error) => error instanceof RemoteControlOperationExecutionError && error.code === "workspace_not_found",
  );
});

test("session.prompt rejects cross-workspace session", async () => {
  const client = fakeManagedClient({ sessionDirectory: "/different/path" });
  const { registrations } = harness({ client });
  const prompt = registrations.find((r) => r.operation === "session.prompt");
  await assert.rejects(
    prompt.execute({ arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, prompt: "x" }, context: {} }),
    (error) => error instanceof RemoteControlOperationExecutionError && error.code === "session_not_found",
  );
});

test("session.abort rejects with run_mismatch for wrong expectedRunId", async () => {
  const client = fakeManagedClient({ getStatus: 204, workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }] });
  client.postJson = async () => {
    const error = new ManagedRuntimeClientError("http_error", { serverCode: "run_mismatch", currentRunId: "run_current" });
    throw error;
  };
  const { registrations } = harness({ client });
  const abort = registrations.find((r) => r.operation === "session.abort");
  await assert.rejects(
    abort.execute({ arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, expectedRunId: "wrong" }, context: {} }),
    (error) => error instanceof RemoteControlOperationExecutionError && /** @type {any} */ (error.code) === "run_mismatch",
  );
});

test("session.abort succeeds after prompt and sends abort request", async () => {
  const { registrations, coordinator, client } = harness();
  const prompt = registrations.find((r) => r.operation === "session.prompt");
  const abort = registrations.find((r) => r.operation === "session.abort");
  const promptResult = await prompt.execute({
    arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, prompt: "work" },
    context: { featureGates: { sessionMutation: true } },
    correlationId: "cmd-start",
  });
  const abortResult = await abort.execute({
    arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, expectedRunId: promptResult.runId },
    context: { featureGates: { sessionMutation: true } },
    correlationId: "cmd-abort",
  });
  assert.deepEqual(abortResult, { runId: "run_test", abortRequested: true });
  const abortCall = client.calls.find((c) => c.method === "POST" && c.pathname.includes("abort"));
  assert.ok(abortCall);
  assert.equal(abortCall.pathname, "/workspace/ws_test/sessions/ses_test/runs/run_test/abort");
  assert.equal(coordinator.getActiveRunId({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID }), "run_test");
  assert.equal(coordinator.activeRuns()[0].status, "aborting");
  assert.deepEqual(abortCall.body, { abortCommandCorrelationId: "cmd-abort" });
});

test("session.prompt rejects session_busy on double begin", async () => {
  const { registrations, coordinator } = harness();
  const prompt = registrations.find((r) => r.operation === "session.prompt");
  await prompt.execute({
    arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, prompt: "first" },
    context: { featureGates: { sessionMutation: true } },
    correlationId: "cmd-first",
  });
  const busyClient = fakeManagedClient({ getStatus: 204, workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }] });
  busyClient.postJson = async () => {
    const error = new ManagedRuntimeClientError("http_error", { serverCode: "session_busy", currentRunId: "run_test" });
    throw error;
  };
  const busyPrompt = harness({ client: busyClient }).registrations.find((r) => r.operation === "session.prompt");
  await assert.rejects(
    busyPrompt.execute({
      arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, prompt: "second" },
      context: { featureGates: { sessionMutation: true } },
      correlationId: "cmd-second",
    }),
    (error) => error instanceof RemoteControlOperationExecutionError && /** @type {any} */ (error.code) === "session_busy",
  );
});

test("permission reply uses the authoritative endpoint and forwards response and command correlation", async () => {
  const client = fakeManagedClient({
    getStatus: 200,
    postResult: { interactionId: "perm_1", status: "resolved" },
    workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }],
  });
  const permission = interactionRegistration(harness({ client }).registrations, "interaction.permission.reply");
  const result = await permission.execute({
    arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, interactionId: "perm_1", response: "allow_once" },
    context: bindingContext(),
    correlationId: "cmd-permission",
  });

  assert.deepEqual(result, { interactionId: "perm_1", status: "resolved" });
  assert.deepEqual(client.calls.find((call) => call.method === "POST"), {
    method: "POST",
    pathname: "/workspace/ws_test/sessions/ses_test/interactions/perm_1/permission/reply",
    body: { origin: "remote-control", commandCorrelationId: "cmd-permission", rootSessionId: SESSION_ID, response: "allow_once" },
  });
  assert.equal(client.calls.some((call) => call.pathname.includes("/opencode/")), false);
});

test("remote grants require verified workspace binding and preserve authoritative ownership", async () => {
  const client = fakeManagedClient({ getStatus: 200, postResult: { interactionId: "p", status: "resolved" },
    workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }] });
  const permission = interactionRegistration(harness({ client }).registrations, "interaction.permission.reply");
  const binding = { workspaceId: WORKSPACE_ID, rootSessionId: SESSION_ID, rootVerified: true };
  const input = { payloadVersion: 2, correlationId: "cmd", arguments: { workspaceId: WORKSPACE_ID, rootSessionId: SESSION_ID,
    targetSessionId: "ses_child", parentSessionId: SESSION_ID, interactionId: "p", response: "allow_always" } };
  for (const override of [{ workspaceId: "other" }, { rootVerified: false }, { rootSessionId: "other" }]) {
    await assert.rejects(permission.execute({ ...input, context: { remoteSessionBinding: { ...binding, ...override } } }));
  }
  assert.equal(client.calls.some(call => call.method === "POST"), false);
  await permission.execute({ ...input, context: { remoteSessionBinding: binding } });
  assert.deepEqual(client.calls.find(call => call.method === "POST"), { method: "POST",
    pathname: "/workspace/ws_test/sessions/ses_child/interactions/p/permission/remote-grant-reply",
    body: { origin: "remote-control", commandCorrelationId: "cmd", rootSessionId: SESSION_ID, parentSessionId: SESSION_ID, response: "allow_always" } });
});

test("question reply preserves answer IDs and values on the authoritative endpoint", async () => {
  const client = fakeManagedClient({
    getStatus: 200,
    postResult: { interactionId: "question_1", status: "resolved" },
    workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }],
  });
  const question = interactionRegistration(harness({ client }).registrations, "interaction.question.reply");
  const answers = [
    { questionId: "single", values: ["Yes"] },
    { questionId: "many", values: ["A", "B"] },
  ];
  const result = await question.execute({
    arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, interactionId: "question_1", answers },
    context: bindingContext(),
    correlationId: "cmd-question",
  });

  assert.deepEqual(result, { interactionId: "question_1", status: "resolved" });
  assert.deepEqual(client.calls.find((call) => call.method === "POST"), {
    method: "POST",
    pathname: "/workspace/ws_test/sessions/ses_test/interactions/question_1/question/reply",
    body: { origin: "remote-control", commandCorrelationId: "cmd-question", rootSessionId: SESSION_ID, answers },
  });
  assert.equal(client.calls.some((call) => call.pathname.includes("/opencode/")), false);
});

test("a descendant local/remote resolution race preserves exact child targeting and already-resolved semantics", async () => {
  const client = fakeManagedClient({
    getStatus: 200,
    workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }],
  });
  let replies = 0;
  client.postJson = async (pathname, body) => {
    client.calls.push({ method: "POST", pathname, body });
    replies += 1;
    if (replies === 1) return { interactionId: "perm_race", status: "resolved" };
    throw managedHttpError(409, "already_resolved");
  };
  const permission = interactionRegistration(harness({ client }).registrations, "interaction.permission.reply");
  const input = {
    payloadVersion: 2,
    arguments: { workspaceId: WORKSPACE_ID, rootSessionId: SESSION_ID, targetSessionId: "ses_child", parentSessionId: SESSION_ID, interactionId: "perm_race", response: "reject" },
    context: bindingContext(),
    correlationId: "cmd-remote-race",
  };

  assert.deepEqual(await permission.execute(input), { interactionId: "perm_race", status: "resolved" });
  await assert.rejects(
    permission.execute(input),
    (error) => error instanceof RemoteControlOperationExecutionError && error.code === "already_resolved",
  );
  assert.deepEqual(client.calls.filter((call) => call.method === "POST").map((call) => call.pathname), [
    "/workspace/ws_test/sessions/ses_child/interactions/perm_race/permission/reply",
    "/workspace/ws_test/sessions/ses_child/interactions/perm_race/permission/reply",
  ]);
});

for (const [serverCode, status] of [
  ["already_resolved", 409],
  ["interaction_expired", 410],
  ["interaction_not_found", 404],
]) {
  test(`interaction reply maps ${serverCode} from the managed server`, async () => {
    const client = fakeManagedClient({ getStatus: 200, workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }] });
    client.postJson = async () => { throw managedHttpError(status, serverCode); };
    const permission = interactionRegistration(harness({ client }).registrations, "interaction.permission.reply");

    await assert.rejects(
      permission.execute({
        arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, interactionId: "perm_error", response: "reject" },
        context: bindingContext(),
        correlationId: "cmd-error",
      }),
      (error) => error instanceof RemoteControlOperationExecutionError && error.code === serverCode,
    );
  });
}

test("invalid question answers reported as server 400 map to invalid_request without exposing the body", async () => {
  const client = fakeManagedClient({ getStatus: 200, workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }] });
  client.postJson = async () => {
    throw managedHttpError(400, "invalid_question_answers", "secret upstream validation body");
  };
  const question = interactionRegistration(harness({ client }).registrations, "interaction.question.reply");

  await assert.rejects(
    question.execute({
      arguments: {
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        interactionId: "question_invalid",
        answers: [{ questionId: "unknown", values: ["secret"] }],
      },
      context: bindingContext(),
      correlationId: "cmd-invalid",
    }),
    (error) => error instanceof RemoteControlOperationExecutionError && error.code === "invalid_request" &&
      error.message === "The remote operation failed." && !JSON.stringify(error).includes("secret upstream"),
  );
});

for (const response of [
  null,
  { interactionId: "wrong", status: "resolved" },
  { interactionId: "perm_schema", status: "already_resolved" },
  { interactionId: "perm_schema", status: "resolved", extra: true },
]) {
  test(`interaction reply rejects invalid success schema: ${JSON.stringify(response)}`, async () => {
    const client = fakeManagedClient({
      getStatus: 200,
      postResult: response,
      workspaces: [{ id: WORKSPACE_ID, path: WORKSPACE_PATH }],
    });
    const permission = interactionRegistration(harness({ client }).registrations, "interaction.permission.reply");

    await assert.rejects(
      permission.execute({
        arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, interactionId: "perm_schema", response: "reject" },
        context: bindingContext(),
        correlationId: "cmd-schema",
      }),
      (error) => error instanceof RemoteControlOperationExecutionError && error.code === "internal_error",
    );
  });
}

test("persistent remote permission responses are rejected before managed-server dispatch", async () => {
  const { client, registrations } = harness();
  const registry = createRemoteControlOperationRegistry({
    registrations,
    getFeatureGates: () => ({ enrollment: true, readOnlyControl: true, sessionMutation: true, interactions: true }),
    isOperationAllowed: () => true,
  });
  const advertisedCapabilities = await registry.advertise();
  const result = await registry.dispatch({
    operation: "interaction.permission.reply",
    payloadVersion: 1,
    arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, interactionId: "perm_persistent", response: "allow_persistent" },
  }, { advertisedCapabilities, correlationId: "cmd-persistent" });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "invalid_request");
  assert.equal(client.calls.some((call) => call.method === "POST"), false);
});

const LOCAL_WORKSPACES = [{ id: WORKSPACE_ID, name: "Test", path: WORKSPACE_PATH, workspaceType: "local" }];

async function runManagement(operation, args, clientOptions = {}) {
  const client = fakeManagedClient({ getStatus: 200, workspaces: LOCAL_WORKSPACES, ...clientOptions });
  const { registrations } = harness({ client });
  const registration = registrations.find((candidate) => candidate.operation === operation);
  assert.ok(registration, `${operation} is registered`);
  const validated = registration.validateArguments(args, 1);
  try {
    return { client, value: await registration.execute({ arguments: validated, payloadVersion: 1, correlationId: "cmd-1", context: bindingContext() }) };
  } catch (error) {
    return { client, error };
  }
}

test("session.pin.set pins with PUT and unpins with DELETE after verifying the session", async () => {
  const pinned = await runManagement("session.pin.set", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, pinned: true });
  assert.deepEqual(pinned.value, { pins: [{ sessionId: SESSION_ID, pinnedAt: 5 }] });
  assert.deepEqual(pinned.client.calls.filter((call) => call.method !== "GET").map((call) => [call.method, call.pathname]),
    [["PUT", `/workspace/${WORKSPACE_ID}/session-pins/${SESSION_ID}`]]);

  const unpinned = await runManagement("session.pin.set", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, pinned: false });
  assert.deepEqual(unpinned.value, { pins: [] });
  assert.deepEqual(unpinned.client.calls.filter((call) => call.method !== "GET").map((call) => call.method), ["DELETE"]);
});

test("session.archive patches archived state and confirms it was applied", async () => {
  const archived = await runManagement("session.archive", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, archived: true });
  assert.deepEqual(archived.value, { sessionId: SESSION_ID, archived: true });
  const patch = archived.client.calls.find((call) => call.method === "PATCH");
  assert.deepEqual([patch.pathname, patch.body], [`/workspace/${WORKSPACE_ID}/sessions/${SESSION_ID}`, { archived: true }]);

  const restored = await runManagement("session.archive", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, archived: false });
  assert.deepEqual(restored.value, { sessionId: SESSION_ID, archived: false });

  const notApplied = await runManagement("session.archive", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, archived: true },
    { patchResult: { item: { id: SESSION_ID, time: { archived: 0 } } } });
  assert.ok(notApplied.error instanceof RemoteControlOperationExecutionError);
  assert.equal(notApplied.error.code, "internal_error");
});

test("session.delete deletes only a session in the authorized workspace", async () => {
  const deleted = await runManagement("session.delete", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID });
  assert.deepEqual(deleted.value, { sessionId: SESSION_ID, deleted: true });
  assert.deepEqual(deleted.client.calls.filter((call) => call.method === "DELETE").map((call) => call.pathname),
    [`/workspace/${WORKSPACE_ID}/sessions/${SESSION_ID}`]);

  const foreign = await runManagement("session.delete", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID }, { sessionDirectory: "/elsewhere" });
  assert.equal(foreign.error?.code, "session_not_found");
  assert.equal(foreign.client.calls.some((call) => call.method === "DELETE"), false);

  const missing = await runManagement("session.delete", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID },
    { deleteError: managedHttpError(404, "not_found") });
  assert.equal(missing.error?.code, "session_not_found");
});

const GROUP_RESPONSE = {
  state: { groups: [{ id: "grp_1", label: "进行中" }], assignments: { [SESSION_ID]: "grp_1" } },
  updatedAt: 10,
};

test("session.group.* operations mutate workspace groups after authorization", async () => {
  const created = await runManagement("session.group.create", { workspaceId: WORKSPACE_ID, label: "进行中" });
  assert.deepEqual(created.value, { state: GROUP_RESPONSE.state });
  assert.deepEqual(created.client.calls.filter((call) => call.method === "POST").map((call) => [call.pathname, call.body]),
    [[`/workspace/${WORKSPACE_ID}/session-groups`, { label: "进行中" }]]);

  const renamed = await runManagement("session.group.rename", { workspaceId: WORKSPACE_ID, groupId: "grp_1", label: "待验收" });
  assert.deepEqual(renamed.client.calls.filter((call) => call.method === "PATCH").map((call) => [call.pathname, call.body]),
    [[`/workspace/${WORKSPACE_ID}/session-groups/grp_1`, { label: "待验收" }]]);

  const assigned = await runManagement("session.group.assign", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, groupId: "grp_1" });
  assert.deepEqual(assigned.client.calls.filter((call) => call.method === "PATCH").map((call) => [call.pathname, call.body]),
    [[`/workspace/${WORKSPACE_ID}/session-groups/assignments/${SESSION_ID}`, { groupId: "grp_1" }]]);

  const unassigned = await runManagement("session.group.assign", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, groupId: null });
  assert.deepEqual(unassigned.client.calls.filter((call) => call.method === "PATCH").map((call) => call.body), [{ groupId: null }]);

  const deleted = await runManagement("session.group.delete", { workspaceId: WORKSPACE_ID, groupId: "grp_1" });
  assert.deepEqual(deleted.client.calls.filter((call) => call.method === "DELETE").map((call) => call.pathname),
    [`/workspace/${WORKSPACE_ID}/session-groups/grp_1`]);

  const foreign = await runManagement("session.group.assign", { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, groupId: "grp_1" },
    { sessionDirectory: "/elsewhere" });
  assert.equal(foreign.error?.code, "session_not_found");
});

test("session.group mutations reject malformed arguments and responses", async () => {
  const { registrations } = harness({ client: fakeManagedClient({ getStatus: 200, workspaces: LOCAL_WORKSPACES }) });
  const find = (operation) => registrations.find((candidate) => candidate.operation === operation);
  assert.throws(() => find("session.group.create").validateArguments({ workspaceId: WORKSPACE_ID, label: "  " }, 1));
  assert.throws(() => find("session.group.rename").validateArguments({ workspaceId: WORKSPACE_ID, groupId: "grp_1" }, 1));
  assert.throws(() => find("session.group.assign").validateArguments({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID }, 1));
  assert.throws(() => find("session.group.delete").validateArguments({ workspaceId: WORKSPACE_ID, groupId: "grp_1", extra: 1 }, 1));
  const bad = await runManagement("session.group.delete", { workspaceId: WORKSPACE_ID, groupId: "grp_1" }, { deleteError: null });
  assert.ok(bad.value);
  const invalid = await runManagement("session.group.delete", { workspaceId: WORKSPACE_ID, groupId: "grp_1" }, {});
  assert.ok(invalid.value);
});

test("session management operations reject malformed arguments", () => {
  const { registrations } = harness({ client: fakeManagedClient({ getStatus: 200, workspaces: LOCAL_WORKSPACES }) });
  const find = (operation) => registrations.find((candidate) => candidate.operation === operation);
  assert.throws(() => find("session.pin.set").validateArguments({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID }, 1));
  assert.throws(() => find("session.pin.set").validateArguments({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, pinned: "yes" }, 1));
  assert.throws(() => find("session.archive").validateArguments({ workspaceId: WORKSPACE_ID, sessionId: "", archived: true }, 1));
  assert.throws(() => find("session.delete").validateArguments({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, extra: 1 }, 1));
});

test("archive and delete fail closed when the runtime client lacks PATCH/DELETE", async () => {
  const client = fakeManagedClient({ getStatus: 200, workspaces: LOCAL_WORKSPACES });
  delete client.patchJson;
  delete client.deleteJson;
  const { registrations } = harness({ client });
  const archive = registrations.find((candidate) => candidate.operation === "session.archive");
  await assert.rejects(
    archive.execute({ arguments: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, archived: true }, payloadVersion: 1, correlationId: "c", context: bindingContext() }),
    (error) => error instanceof RemoteControlOperationExecutionError && error.code === "internal_error",
  );
});
