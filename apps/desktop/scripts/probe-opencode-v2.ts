import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createManagedOpencodeServer, OPENCODE_V2_CANDIDATE_VERSION } from "../../server/src/managed-opencode.ts";
import { createOpencodeV2SessionTransport, V2SessionProtocolError } from "../../server/src/opencode-v2-session.ts";
import { openOpencodeV2Admission } from "../../server/src/opencode-v2-admission.ts";
import { createOpencodeV2HistoryTransport } from "../../server/src/opencode-v2-history.ts";
import { syntheticProvider } from "./real-engine-acceptance-provider.ts";

const bin = process.argv[2];
if (!bin || !isAbsolute(bin)) throw new Error("Usage: bun run apps/desktop/scripts/probe-opencode-v2.ts /absolute/path/to/opencode");
const cwd = await mkdtemp(join(tmpdir(), "jugglework-opencode-v2-probe-"));
const fixture = syntheticProvider();
let managed: Awaited<ReturnType<typeof createManagedOpencodeServer>> | undefined;
try {
  const engine = managed = await createManagedOpencodeServer({ bin, cwd, candidate: {
    version: OPENCODE_V2_CANDIDATE_VERSION,
    config: {
      model: "fixture/synthetic",
      enabled_providers: ["fixture"],
      provider: { fixture: {
        npm: "@opencode/ai/providers/openai-compatible",
        options: { baseURL: `${fixture.server.url.origin}/v1`, apiKey: "synthetic-only" },
        models: { synthetic: { name: "Synthetic model", limit: { context: 64000, output: 1024 } } },
      } },
    },
  } });
  const credential = `Basic ${Buffer.from(`${engine.username}:${engine.password}`).toString("base64")}`;
  const call = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${engine.url}${path}`, {
      method,
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: credential,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    }).catch((cause) => { throw new Error(`${method} ${path} failed`, { cause }); });
    assert.ok(response.ok, `${method} ${path} returned HTTP ${response.status}`);
    return response;
  };
  const transport = createOpencodeV2SessionTransport(engine);
  const historyTransport = createOpencodeV2HistoryTransport(engine);
  const session = await transport.create("JuggleWork isolated v2 probe");
  const path = `/api/session/${session.id}`;
  // Probe the actual engine policy without loading a plugin or starting a tool.
  const overridden = (await (await call("/api/session", "POST", {
    title: "Isolated permission precedence probe",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
  })).json()).data;
  for (const id of [session.id, overridden.id]) {
    for (const action of ["shell", "write", "jugglework_probe_marker"]) {
      const { data } = await (await call(`/api/session/${id}/permission`, "POST", { action, resources: ["probe"], agent: "build" })).json();
      assert.equal(data.effect, "deny", `Candidate permission must deny ${action} without a plugin`);
    }
  }
  const text = "Reply with an acknowledgment. Do not call tools.";
  const prompt = await transport.prompt(session.id, { id: `msg_${"b".repeat(64)}`, text, delivery: "steer" });
  assert.equal(prompt.sessionID, session.id);
  assert.equal(prompt.delivery, "steer");
  assert.equal(typeof prompt.id, "string");
  assert.equal((await call(`/api/experimental/session/${session.id}/wait`, "POST")).status, 204);
  const history = await (await call(`${path}/message?order=asc`)).json();
  assert.ok(Array.isArray(history.data) && history.cursor);
  assert.ok(history.data.some((item: { id?: string }) => item.id === prompt.id));
  assert.ok(JSON.stringify(history.data).includes(fixture.answer), "History must contain the loopback provider reply");
  assert.ok(fixture.requests.length > 0);
  assert.deepEqual(fixture.unexpected, []);

  // A same-ID write is not a content comparison or a read-only operation.
  // Keep the session idle with resume:false to observe queue behavior alone.
  const queued = await transport.create("JuggleWork v2 inbox probe");
  const pending = { id: `msg_${"a".repeat(64)}`, text: "First queued value", delivery: "queue", resume: false } as const;
  const first = await transport.prompt(queued.id, pending);
  const retry = await transport.prompt(queued.id, { ...pending, text: "Changed queued value" });
  assert.equal(first.id, pending.id);
  assert.deepEqual(retry, first, "Same ID with changed text should expose first-write-wins semantics");
  assert.deepEqual(await transport.inbox(queued.id), [first]);
  await assert.rejects(transport.prompt(session.id, pending), (error) =>
    error instanceof V2SessionProtocolError && error.status === 409);
  await transport.cancelPending(queued.id, pending.id);
  assert.deepEqual(await transport.inbox(queued.id), []);
  const replay = await transport.prompt(queued.id, pending);
  assert.equal(replay.id, pending.id);
  assert.deepEqual(await transport.inbox(queued.id), [replay], "A cancelled item can be re-admitted by an old retry");

  const identity = { workspaceId: "ws_probe", sessionId: queued.id, source: "local-queue", id: "guarded-request" } as const;
  const guardedPrompt = { text: "Guarded queued item", delivery: "queue", resume: false } as const;
  const journalOptions = { path: join(cwd, "jugglework-runtime.sqlite"), transport };
  const journal = await openOpencodeV2Admission(journalOptions);
  try {
    const receipt = await journal.admit(identity, guardedPrompt);
    assert.deepEqual(await journal.admit(identity, guardedPrompt), receipt);
    await assert.rejects(journal.admit(identity, { ...guardedPrompt, text: "Changed value" }), { code: "request_conflict" });
    await journal.cancelPending(identity);
  } finally { journal.close(); }
  const reopened = await openOpencodeV2Admission(journalOptions);
  try {
    await assert.rejects(reopened.admit(identity, guardedPrompt), { code: "request_cancelled" });
    assert.deepEqual(await transport.inbox(queued.id), [replay]);
  } finally { reopened.close(); }

  // Lose the receipt after the engine accepts the write; confirmation must only read.
  const uncertain = { ...identity, id: "lost-receipt" };
  const evidence = { inbox: transport.inbox, lookupMessage: historyTransport.lookupMessage };
  const lostReceipt = await openOpencodeV2Admission({ ...journalOptions, transport: {
    ...transport,
    async prompt(...args) {
      await transport.prompt(...args);
      throw new Error("fixture lost the admission receipt");
    },
  } });
  try {
    await assert.rejects(lostReceipt.admit(uncertain, guardedPrompt), /fixture lost the admission receipt/);
  } finally { lostReceipt.close(); }
  const readback = await openOpencodeV2Admission({ ...journalOptions, evidence, transport: {
    ...transport,
    async prompt() { throw new Error("reconciliation attempted a write"); },
  } });
  try {
    assert.equal((await readback.admit(uncertain, guardedPrompt)).delivery, "queue");
    await readback.cancelPending(uncertain);
  } finally { readback.close(); }
  const transcriptEntry = await historyTransport.lookupMessage(session.id, prompt.id);
  assert.equal(transcriptEntry?.type, "user");
  assert.equal(await historyTransport.lookupMessage(session.id, `msg_${"d".repeat(64)}`), undefined);

  fixture.setMode("stall");
  await transport.prompt(session.id, { id: `msg_${"c".repeat(64)}`, text, delivery: "steer" });
  const deadline = Date.now() + 10000;
  while (!fixture.requests.some((request) => request.mode === "stall") && Date.now() < deadline) {
    await Bun.sleep(25);
  }
  assert.ok(fixture.requests.some((request) => request.mode === "stall"), "A loopback model call must be in progress");
  assert.equal(await transport.interrupt(session.id), true);
  assert.equal((await call(`/api/experimental/session/${session.id}/wait`, "POST")).status, 204);
  assert.equal(await transport.interrupt(session.id), false);
  console.log(`OpenCode v${OPENCODE_V2_CANDIDATE_VERSION}: managed authentication, session, history, guarded inbox replay, and interruption verified.`);
} finally {
  try {
    await managed?.close();
  } finally {
    fixture.server.stop(true);
    await rm(cwd, { recursive: true, force: true });
  }
}
