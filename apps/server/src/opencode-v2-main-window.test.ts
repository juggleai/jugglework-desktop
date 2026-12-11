import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInteractionResolutionCoordinator } from "./interaction-resolution-coordinator.js";
import type { V2HistoryMessage } from "./opencode-v2-history.js";
import { createV2MainWindowAdmission } from "./opencode-v2-main-window.js";
import { V2SessionProtocolError } from "./opencode-v2-session.js";
import { bindV2Workspace } from "./opencode-v2-workspace.js";
import type { WorkspaceInfo } from "./types.js";

const session = "ses_main";
const text = "A synthetic question.";
const signal = () => AbortSignal.timeout(5_000);
const authorize = async () => {};
const body = (id: string, input = text) => ({
  origin: "local-renderer", startCommandCorrelationId: id, prompt: { parts: [{ type: "text", text: input }] },
});
const idle = (id: string, outcome: string): V2HistoryMessage => ({ id, type: "idle", time: { created: 1 }, outcome });
const user = (id: string, input = text): V2HistoryMessage => ({ id, type: "user", time: { created: 1 }, text: input });

async function temporary<T>(use: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "jw-v2-main-window-"));
  try { return await use(await realpath(dir)); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

function fixture(dir: string) {
  const state = { wire: [] as { id: string; text: string; delivery: string; resume?: boolean }[], reads: 0,
    lost: false, busy: false, pending: false, rows: [] as V2HistoryMessage[], crossScopeReceipt: false };
  const open = () => createV2MainWindowAdmission({ path: join(dir, "runtime.sqlite"), workspaceId: "fixture",
    transport: {
      async status() { return state.busy ? { type: "busy" } : { type: "idle" }; },
      async inbox() { return state.pending ? [{ id: "msg_pending", sessionID: session, type: "user", delivery: "queue" }] : []; },
      async prompt(sessionID, input) {
        state.wire.push(input);
        if (state.lost) throw new V2SessionProtocolError("admit prompt");
        return { id: input.id, sessionID: state.crossScopeReceipt ? "ses_other" : sessionID, type: "user",
          delivery: input.delivery, payload: { text: input.text } };
      },
    },
    history: {
      async list(_session, { cursor } = {}) {
        state.reads++;
        const offset = Number(cursor ?? 0);
        const rows = state.rows.slice(offset, offset + 2); // Force at least one cursor in most cases.
        return { data: rows, cursor: rows.length ? { next: String(offset + rows.length) } : {} };
      },
      async lookupMessage(_session, id) {
        state.reads++;
        return state.rows.find(row => row.id === id);
      },
    },
  });
  return { open, state };
}

test("immediate start validates the entire payload and rejects busy, pending, revoked and competing starts before dispatch", () => temporary(async dir => {
  const f = fixture(dir), admission = f.open(), command = body("one");
  for (const invalid of [
    { ...command, startCommandCorrelationId: null }, { ...command, startCommandCorrelationId: " one" },
    { ...command, origin: "remote-control" }, { ...command, whenBusy: "steer" }, { ...command, responseLanguage: { fallback: "en" } },
    { ...command, prompt: { ...command.prompt, tools: { shell: true } } },
    { ...command, prompt: { ...command.prompt, model: { providerID: "fixture", modelID: "synthetic" } } },
    { ...command, prompt: { parts: [{ type: "file", url: "file:///not-used" }] } }, body("one", " "), body("one", "界".repeat(66_667)),
  ]) await expect(admission.start(session, invalid, signal(), authorize)).rejects.toMatchObject({ code: "invalid_payload" });
  f.state.busy = true;
  await expect(admission.start(session, command, signal(), authorize)).rejects.toMatchObject({ code: "session_busy" });
  f.state.busy = false;
  f.state.pending = true;
  await expect(admission.start(session, command, signal(), authorize)).rejects.toMatchObject({ code: "session_busy" });
  f.state.pending = false;
  await expect(admission.start(session, command, signal(), async () => { throw Error("revoked"); })).rejects.toThrow("revoked");
  expect(f.state.wire).toEqual([]);

  const atCheck = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const first = admission.start(session, command, signal(), async () => { atCheck.resolve(); await release.promise; });
  await atCheck.promise;
  try {
    await expect(admission.start(session, body("two"), signal(), authorize)).rejects.toMatchObject({ code: "session_busy" });
  } finally { release.resolve(); }
  const receipt = await first;
  expect(receipt).toEqual({ requestId: "one", messageId: expect.stringMatching(/^msg_/), state: "admitted" });
  expect(f.state.wire).toEqual([{ id: receipt.messageId, text, delivery: "queue", resume: true }]);
  // Use a separate SQLite handle and a separate adapter to check durable dedup,
  // not to establish new ownership of an engine session after a restart.
  const reopened = f.open();
  expect(await reopened.start(session, command, signal(), authorize)).toEqual(receipt);
  await expect(reopened.start(session, body("one", "edited"), signal(), authorize)).rejects.toMatchObject({ code: "request_conflict" });
  expect(f.state.wire).toHaveLength(1);
}));

test("a lost receipt or cross-session acknowledgement stays unconfirmed; a reopen only reconciles by reading", () => temporary(async dir => {
  const f = fixture(dir), first = f.open();
  f.state.lost = true;
  await expect(first.start(session, body("one"), signal(), authorize)).rejects.toMatchObject({ code: "outcome_unconfirmed" });
  const id = f.state.wire[0]!.id;
  const reopened = f.open();
  await expect(reopened.start(session, body("one"), signal(), authorize)).rejects.toMatchObject({ code: "outcome_unconfirmed" });
  expect(await first.observe(session, "one", signal())).toEqual({ requestId: "one", messageId: id, state: "unconfirmed" });
  f.state.rows = [user(id, "different input")];
  await expect(first.observe(session, "one", signal())).rejects.toMatchObject({ code: "candidate_run_read_unavailable" });
  f.state.rows = [user(id)];
  expect(await reopened.start(session, body("one"), signal(), authorize)).toEqual({ requestId: "one", messageId: id, state: "admitted" });
  expect(f.state.wire).toHaveLength(1);

  f.state.lost = false;
  f.state.crossScopeReceipt = true;
  await expect(reopened.start("ses_different", body("one"), signal(), authorize)).rejects.toMatchObject({ code: "outcome_unconfirmed" });
  expect(f.state.wire).toHaveLength(2);
  expect(f.state.wire[1]!.id).not.toBe(id);
}));

test("only a persisted, unambiguous turn outcome releases the session for the next ID", () => temporary(async dir => {
  const f = fixture(dir), a = f.open();
  const first = await a.start(session, body("one"), signal(), authorize);
  const observe = () => a.observe(session, "one", signal());
  const prior = idle("msg_prior_end", "succeeded");
  const assistant: V2HistoryMessage = { id: "msg_assistant", type: "assistant", time: { created: 1, completed: 2 }, finish: "stop" };
  const input = user(first.messageId);
  f.state.rows = [prior]; // Already idle upstream; this is the preceding turn's marker.
  expect((await observe()).state).toBe("admitted");
  f.state.rows = [assistant, input, prior];
  expect((await observe()).state).toBe("delivered");
  await expect(a.start(session, body("two"), signal(), authorize)).rejects.toMatchObject({ code: "session_busy" });
  f.state.rows = [idle("msg_turn", "succeeded"), assistant, user("msg_another"), input, prior];
  expect((await observe()).state).toBe("delivered");
  f.state.rows = [idle("msg_turn", "malformed"), assistant, input, prior];
  await expect(observe()).rejects.toMatchObject({ code: "candidate_run_read_unavailable" });
  f.state.rows = [idle("msg_turn", "succeeded"), assistant, input, prior];
  expect((await observe()).state).toBe("completed");
  for (const [id, outcome, expected] of [["two", "failed", "failed"], ["three", "interrupted", "aborted"]] as const) {
    const receipt = await a.start(session, body(id), signal(), authorize);
    f.state.rows.unshift(idle(`msg_end_${id}`, outcome), user(receipt.messageId));
    expect((await a.observe(session, id, signal())).state).toBe(expected);
  }
  expect((await observe()).state).toBe("completed");
  expect(f.state.wire).toHaveLength(3);
}));

const bin = process.env.JW_TEST_V2_MAIN_WINDOW_BINARY;
test.skipIf(!bin)("pinned v2: authorized exclusive root admits two real turns against a loopback synthetic model", () => temporary(async dir => {
  expect(Bun.CryptoHasher.hash("sha256", await Bun.file(bin!).arrayBuffer(), "hex")).toBe("52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815");
  const modelText = "A synthetic answer.";
  const requests: unknown[] = [];
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/chat/completions") return new Response(null, { status: 404 });
    requests.push(await req.json());
    if (requests.length === 1) { entered.resolve(); await release.promise; }
    const frame = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk",
      created: 1, model: "synthetic", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(frame({ role: "assistant", content: modelText }, null) + frame({}, "stop") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  } });
  const workspace: WorkspaceInfo = { id: "fixture", name: "Fixture", path: join(dir, "workspace"), workspaceType: "local", preset: "starter" };
  const roots = [workspace.path];
  let binding: Awaited<ReturnType<typeof bindV2Workspace>> | undefined;
  try {
    await mkdir(workspace.path);
    binding = await bindV2Workspace({ workspaceId: workspace.id, version: "2.5.0", bin: bin!, config: {
      model: "fixture/synthetic", enabled_providers: ["fixture"], provider: { fixture: {
        npm: "@opencode/ai/providers/openai-compatible", options: { baseURL: `${model.url.origin}/v1`, apiKey: "synthetic-only" },
        models: { synthetic: { name: "Synthetic", limit: { context: 64000, output: 1024 } } },
      } },
    } }, workspace, join(dir, "runtime.sqlite"), () => roots, {
      resolutions: createInteractionResolutionCoordinator(), async evaluatePermissionCeiling() { return { allowed: false }; },
    });
    const title = "Explicit synthetic test title";
    const ordinary = await binding.create(title, signal());
    await expect(binding.startMainWindow(ordinary.item.id, workspace, body("one"), signal())).rejects.toMatchObject({ code: "session_not_found" });
    const { item: { id } } = await binding.createMainWindowRoot(title, workspace, signal());
    await expect(binding.startMainWindow(id, { ...workspace, id: "other" }, body("one"), signal())).rejects.toMatchObject({ code: "workspace_unauthorized" });
    await expect(binding.admit(id, "other", { text, delivery: "steer" }, signal())).rejects.toMatchObject({ code: "candidate_input_exclusive" });
    await expect(binding.cancelPending(id, "one", signal())).rejects.toMatchObject({ code: "candidate_input_exclusive" });
    await expect(binding.interrupt(id, signal())).rejects.toMatchObject({ code: "candidate_input_exclusive" });
    const receipt = await binding.startMainWindow(id, workspace, body("one"), signal());
    expect(receipt.state).toBe("admitted");
    await Promise.race([entered.promise, new Promise<never>((_, reject) => signal().addEventListener("abort", () => reject(Error("model not called")), { once: true }))]);
    expect(await binding.startMainWindow(id, workspace, body("one"), signal())).toEqual(receipt);
    await expect(binding.startMainWindow(id, workspace, body("two"), signal())).rejects.toMatchObject({ code: "session_busy" });
    expect((await binding.observeMainWindow(id, workspace, "one", signal())).state).toBe("delivered");
    release.resolve();

    async function complete(requestId: string) {
      const deadline = signal();
      for (;;) {
        deadline.throwIfAborted();
        const status = await binding!.observeMainWindow(id, workspace, requestId, deadline);
        if (status.state === "completed") return status;
        await Bun.sleep(25);
      }
    }
    expect((await complete("one")).messageId).toBe(receipt.messageId);
    const second = await binding.startMainWindow(id, workspace, body("two", "A follow-up."), signal());
    expect((await complete("two")).messageId).toBe(second.messageId);
    expect(requests).toHaveLength(2);
    for (const request of requests) expect((request as { tools?: unknown[] }).tools ?? []).toEqual([]);
    const snapshot = await binding.snapshot(id, 10, signal());
    expect(snapshot.messages.filter(row => row.info.role === "user").map(row => row.info.id)).toEqual([receipt.messageId, second.messageId]);
    expect(snapshot.messages.filter(row => row.info.role === "assistant").flatMap(row => row.parts.map(part => part.text))).toEqual([modelText, modelText]);
    roots.length = 0;
    await expect(binding.startMainWindow(id, workspace, body("one"), signal())).rejects.toMatchObject({ code: "workspace_unauthorized" });
    expect(requests).toHaveLength(2);
  } finally {
    release.resolve();
    try { await binding?.close(); } finally { model.stop(true); }
  }
}), 20_000);
