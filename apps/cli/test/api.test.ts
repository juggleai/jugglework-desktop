import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { JuggleWorkApiClient, JuggleWorkApiError, type SessionSnapshot } from "../src/api.js";
import { createSignalController, parseCliArgs, validateHealthPayload } from "../src/args.js";
import { SessionController } from "../src/controller.js";
import { CliRenderer } from "../src/render.js";

test("API client sends bearer authentication and decodes errors", async () => {
  const server = createServer((request, response) => {
    if (request.headers.authorization !== "Bearer secret") {
      response.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ code: "unauthorized", message: "bad auth" }));
      return;
    }
    if (request.url === "/health") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, version: "test" }));
      return;
    }
    response.writeHead(409, { "Content-Type": "application/json" }).end(JSON.stringify({ code: "conflict", message: "conflicted" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const api = new JuggleWorkApiClient(`http://127.0.0.1:${address.port}`, "secret", null);
  try {
    assert.equal((await api.health()).version, "test");
    await assert.rejects(api.status(), (error: unknown) => {
      assert.ok(error instanceof JuggleWorkApiError);
      assert.equal(error.code, "conflict");
      assert.equal(error.status, 409);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("CLI session show consumes the product snapshot window and preserves legacy unpaged output", async () => {
  const session = { id: "ses_1", title: "Fixture session", directory: "/fixture" };
  const message = (text: string): SessionSnapshot["messages"][number] => ({
    info: { id: "msg_1", sessionID: session.id, role: "assistant" },
    parts: [{ id: "part_1", sessionID: session.id, messageID: "msg_1", type: "text", text }],
  });
  const modelPreference: SessionSnapshot["modelPreference"] = {
    workspaceId: "ws_1", sessionId: session.id, revision: 0, mode: "auto", model: null, updatedAt: 0,
  };
  const listPath = "/workspace/ws_1/sessions?roots=false&limit=50";
  const snapshotPath = "/workspace/ws_1/sessions/ses_1/snapshot?limit=200";
  const snapshots = [
    { session, messages: [message("partial")], todos: [], status: { type: "busy" }, messagePage: { hasOlder: true, olderCursor: "opaque+/==" }, modelPreference },
    { session, messages: [message("final")], todos: [], status: { type: "idle" }, messagePage: { hasOlder: false, olderCursor: null }, modelPreference },
    { session, messages: [message("legacy")], todos: [], status: { type: "retry", attempt: 2, message: "try later", next: 123 } },
  ] satisfies SessionSnapshot[];
  const requests: Array<[string | undefined, string | undefined, string | undefined]> = [];
  let reads = 0;
  const server = createServer((request, response) => {
    requests.push([request.method, request.url, request.headers.authorization]);
    response.setHeader("Content-Type", "application/json");
    if (request.url === listPath) return response.end(JSON.stringify({ items: [session] }));
    if (request.url === snapshotPath) return response.end(JSON.stringify({ item: snapshots[reads++] }));
    response.writeHead(404).end(JSON.stringify({ code: "not_found" }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    const renderer = new CliRenderer({ json: true, color: false });
    const observed: unknown[] = [];
    renderer.event = (type, payload) => { if (type === "session_snapshot") observed.push(payload?.snapshot); };
    const api = new JuggleWorkApiClient(`http://127.0.0.1:${address.port}`, "fixture-token", null);
    const controller = new SessionController(api, { id: "ws_1" }, parseCliArgs(["--json"]), renderer, null);
    for (const snapshot of snapshots) {
      await controller.showSession(session.id);
      assert.deepEqual(observed.at(-1), snapshot);
    }
    assert.deepEqual(observed, snapshots);
    assert.deepEqual(requests, snapshots.flatMap(() => [
      ["GET", listPath, "Bearer fixture-token"],
      ["GET", snapshotPath, "Bearer fixture-token"],
    ]));
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("health validation requires ok=true and a non-empty version", () => {
  assert.doesNotThrow(() => validateHealthPayload({ ok: true, version: "1.2.3" }));
  assert.throws(() => validateHealthPayload({ ok: false, version: "1.2.3" }), /ok=true with a version/);
  assert.throws(() => validateHealthPayload({ ok: true, version: "" }), /ok=true with a version/);
  assert.throws(() => validateHealthPayload("healthy"), /invalid health response/);
});

test("signal controller aborts an active run and shuts down contextually", async () => {
  let aborts = 0;
  const shutdowns: Array<[string, number]> = [];
  const forced: number[] = [];
  const signals = createSignalController({
    hasActiveRun: () => true,
    abortActiveRun: async () => { aborts += 1; },
    beginShutdown: (signal, code) => shutdowns.push([signal, code]),
    forceExit: (code) => forced.push(code),
  });

  signals.handle("SIGINT");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(aborts, 1);
  assert.deepEqual(shutdowns, [["SIGINT", 130]]);
  signals.handle("SIGINT");
  assert.deepEqual(forced, [130]);
  signals.handle("SIGTERM");
  assert.deepEqual(forced, [130, 143]);
});

test("termination signals begin bounded shutdown even with an active run", () => {
  for (const [signal, expectedCode] of [["SIGHUP", 129], ["SIGTERM", 143]] as const) {
    const shutdowns: Array<[string, number]> = [];
    const signals = createSignalController({
      hasActiveRun: () => true,
      abortActiveRun: async () => {},
      beginShutdown: (received, code) => shutdowns.push([received, code]),
      forceExit: () => {},
    });
    signals.handle(signal);
    assert.deepEqual(shutdowns, [[signal, expectedCode]]);
  }
});
