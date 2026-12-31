import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createV2MainWindowRunAdmission } from "./opencode-v2-main-window.js";
import { mainWindowFingerprint, openV2MainWindowRunJournal } from "./opencode-v2-main-window-journal.js";
import type { V2HistoryMessage } from "./opencode-v2-history.js";
import { createSessionRunJournal } from "./session-run-journal.js";

const workspaceId = "fixture", sessionId = "ses_fixture";
const ready = () => AbortSignal.timeout(3_000);
const text = "Synthetic test question";
const request = (id: string, prompt = text) => ({ origin: "local-renderer", startCommandCorrelationId: id,
  prompt: { parts: [{ type: "text", text: prompt }] } });
const key = (requestId: string) => ({ sessionId, requestId });
const bindingForTest = () => ({ databaseId: randomUUID(), generation: 1, generationId: randomUUID() });

async function fixture(run: (path: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "jw-v2-main-window-ledger-"));
  try { await run(join(root, "host.sqlite")); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test("the reopen consumes the original send permit; exact-generation finish is a first-writer-wins CAS", () => fixture(async path => {
  const binding = bindingForTest(), fingerprint = mainWindowFingerprint(text);
  const ordinary = await createSessionRunJournal({ path });
  const before = ordinary.allocateGeneration();
  ordinary.close();
  const first = await openV2MainWindowRunJournal({ path, workspaceId, binding });
  const reservation = first.reserve(key("one"), fingerprint);
  first.close(); // Simulate exit before sending a single byte.
  expect(reservation.fresh).toBe(true);
  expect(reservation.run.generation).toBeGreaterThan(before);

  const reopened = await openV2MainWindowRunJournal({ path, workspaceId, binding });
  const contender = await openV2MainWindowRunJournal({ path, workspaceId, binding });
  try {
    const run = reservation.run;
    expect(reopened.reserve(key("one"), fingerprint)).toEqual({ fresh: false, run });
    expect(() => contender.reserve(key("one"), mainWindowFingerprint("edited"))).toThrow(expect.objectContaining({ code: "request_conflict" }));
    expect(() => contender.reserve(key("two"), fingerprint)).toThrow(expect.objectContaining({ code: "session_busy" }));
    for (const stale of [{ ...run, generation: run.generation + 1 }, { ...run, runId: randomUUID() }])
      expect(() => contender.finish(stale, "aborted")).toThrow(expect.objectContaining({ code: "candidate_run_conflict" }));
    expect(reopened.read(key("one"))).toMatchObject({ admitted: 0, terminal: null });
    expect(reopened.finish(run, "completed").terminal).toBe("completed");
    expect(contender.finish(run, "completed").terminal).toBe("completed");
    expect(() => contender.finish(run, "failed")).toThrow(expect.objectContaining({ code: "candidate_run_conflict" }));
    const next = contender.reserve(key("two"), fingerprint).run;
    expect(next.runId).not.toBe(run.runId);
    expect(next.generation).toBeGreaterThan(run.generation);
    expect(reopened.finish(run, "completed").terminal).toBe("completed");
    expect(reopened.read(key("two"))).toMatchObject({ runId: next.runId, terminal: null });
    const legacy = await createSessionRunJournal({ path });
    try {
      expect(legacy.allocateGeneration()).toBeGreaterThan(next.generation);
      expect(legacy.listActive()).toEqual([]);
      expect(legacy.listTerminals(workspaceId).items).toEqual([]);
      expect(legacy.listFeed("fixture").items).toEqual([]);
    } finally { legacy.close(); }
  } finally { reopened.close(); contender.close(); }
}));

test("lost receipt reopens read-only against the engine; terminal evidence survives a further reopen", () => fixture(async path => {
  const binding = bindingForTest();
  let sends = 0, reads = 0, messageId = "", rows: V2HistoryMessage[] = [], inInbox = false;
  const open = () => createV2MainWindowRunAdmission({ path, workspaceId, candidate: { binding, async verify() {} },
    async authorizeRoot(id) { expect(id).toBe(sessionId); },
    transport: {
      async status() { return { type: "idle" }; },
      async inbox() { return inInbox ? [{ id: messageId, sessionID: sessionId, type: "user", delivery: "queue", payload: { text } }] : []; },
      async prompt(_session, prompt) { sends++; messageId = prompt.id; throw Error("synthetic lost receipt"); },
    },
    history: { async list(_session, query) {
      reads++;
      return query?.cursor || !rows.length ? { data: [], cursor: {} } : { data: rows, cursor: { next: "end" } };
    } },
  });
  await expect(open().start(sessionId, request("one"), ready())).rejects.toMatchObject({ code: "outcome_unconfirmed" });
  const reopened = open();
  const reserved = await reopened.observe(sessionId, "one", ready());
  expect(reserved).toMatchObject({ state: "unconfirmed", messageId });
  await expect(reopened.start(sessionId, request("one", "changed"), ready())).rejects.toMatchObject({ code: "request_conflict" });
  await expect(reopened.start(sessionId, request("two"), ready())).rejects.toMatchObject({ code: "session_busy" });
  inInbox = true;
  const admitted = await reopened.start(sessionId, request("one"), ready());
  expect(admitted).toEqual({ ...reserved, state: "admitted", updatedAt: expect.any(Number), revision: 2 });
  expect(admitted.updatedAt).toBeGreaterThanOrEqual(reserved.updatedAt);
  inInbox = false;
  const delivered: V2HistoryMessage = { id: messageId, type: "user", time: { created: 1 }, text };
  rows = [delivered];
  expect(await reopened.observe(sessionId, "one", ready())).toEqual({ ...admitted, state: "delivered" });
  rows.unshift({ id: "msg_end", type: "idle", outcome: "succeeded", time: { created: 1 } });
  const finished = await reopened.observe(sessionId, "one", ready());
  expect(finished).toEqual({ ...admitted, state: "completed", updatedAt: expect.any(Number), revision: 3 });
  const readsAtFinish = reads;
  rows = [];
  expect(await open().observe(sessionId, "one", ready())).toEqual(finished);
  expect(await open().start(sessionId, request("one"), ready())).toEqual(finished);
  expect(reads).toBe(readsAtFinish);
  expect(sends).toBe(1);
}));

test("read-only observation can find uncached terminal evidence by run ID without updating the host journal", () => fixture(async path => {
  const binding = bindingForTest();
  const ledger = await openV2MainWindowRunJournal({ path, workspaceId, binding });
  const { run } = ledger.reserve(key("one"), mainWindowFingerprint(text));
  const before = ledger.readByRun(sessionId, run.runId);
  ledger.close();
  const reader = createV2MainWindowRunAdmission({ path, workspaceId, initializeJournal: false, readOnly: () => true,
    candidate: { binding, async verify() {} }, async authorizeRoot() {},
    transport: {
      async status() { throw Error("unexpected activity read"); }, async inbox() { throw Error("unexpected inbox read"); },
      async prompt() { throw Error("unexpected send"); },
    },
    history: { async list(_session, query) {
      return query?.cursor ? { data: [], cursor: {} } : { cursor: { next: "end" }, data: [
        { id: "msg_done", type: "idle", outcome: "succeeded", time: { created: 2 } },
        { id: run.messageId, type: "user", text, time: { created: 1 } },
      ] };
    } },
  });
  await expect(reader.start(sessionId, request("one"), ready())).rejects.toMatchObject({ code: "read_only" });
  expect(await reader.observeByRunId(sessionId, run.runId, ready())).toMatchObject({ runId: run.runId, state: "completed" });
  const after = await openV2MainWindowRunJournal({ path, workspaceId, binding, readOnly: true });
  try { expect(after.readByRun(sessionId, run.runId)).toEqual(before); }
  finally { after.close(); }
}));

test("replacement, higher generation, same-generation fork and lease revocation cannot adopt or settle the old run", () => fixture(async path => {
  const binding = bindingForTest();
  const original = await openV2MainWindowRunJournal({ path, workspaceId, binding });
  const { run } = original.reserve(key("one"), mainWindowFingerprint(text));
  original.close();
  let reads = 0, sends = 0;
  const candidate = (current = binding, revoked = false) => createV2MainWindowRunAdmission({ path, workspaceId,
    candidate: { binding: current, async verify() { if (revoked) throw Error("revoked"); } }, async authorizeRoot() {},
    transport: {
      async status() { reads++; return { type: "idle" }; }, async inbox() { reads++; return []; },
      async prompt() { sends++; throw Error("unexpected send"); },
    },
    history: { async list() { reads++; return { data: [], cursor: {} }; } },
  });
  for (const other of [bindingForTest(), { ...binding, generation: 2 }, { ...binding, generationId: randomUUID() }]) {
    const replacement = candidate(other);
    await expect(replacement.observe(sessionId, "one", ready())).rejects.toMatchObject({ code: "candidate_binding_changed" });
    await expect(replacement.start(sessionId, request("one"), ready())).rejects.toMatchObject({ code: "candidate_binding_changed" });
    const otherJournal = await openV2MainWindowRunJournal({ path, workspaceId, binding: other });
    try { expect(() => otherJournal.finish(run, "completed")).toThrow(expect.objectContaining({ code: "candidate_binding_changed" })); }
    finally { otherJournal.close(); }
  }
  await expect(candidate(binding, true).observe(sessionId, "one", ready())).rejects.toMatchObject({ code: "candidate_binding_changed" });
  expect([reads, sends]).toEqual([0, 0]);
  // Reservation from before dispatch remains unconfirmed; a retry cannot issue the POST.
  await expect(candidate().start(sessionId, request("one"), ready())).rejects.toMatchObject({ code: "outcome_unconfirmed" });
  expect(sends).toBe(0);
}));

test("concurrent adapters observe the reservation before POST; revocation during terminal read leaves it unresolved", () => fixture(async path => {
  const binding = bindingForTest();
  const sent = Promise.withResolvers<string>(), release = Promise.withResolvers<void>();
  let revoked = false, sends = 0, rows: V2HistoryMessage[] = [], revokeOnRead = false;
  const options: Parameters<typeof createV2MainWindowRunAdmission>[0] = { path, workspaceId,
    candidate: { binding, async verify() { if (revoked) throw Error("revoked"); } }, async authorizeRoot() {},
    transport: {
      async status() { return { type: "idle" }; }, async inbox() { return []; },
      async prompt(sessionID, prompt) {
        sends++;
        sent.resolve(prompt.id);
        await release.promise;
        return { id: prompt.id, sessionID, type: "user", delivery: prompt.delivery, payload: { text: prompt.text } };
      },
    },
    history: { async list(_session, q) {
      if (revokeOnRead) revoked = true;
      return q?.cursor || !rows.length ? { data: [], cursor: {} } : { data: rows, cursor: { next: "end" } };
    } },
  };
  expect(() => createV2MainWindowRunAdmission({ ...options, candidate: { ...options.candidate, binding: { ...binding, generation: 0 } } })).toThrow(TypeError);
  const first = createV2MainWindowRunAdmission(options), second = createV2MainWindowRunAdmission(options);
  const pending = first.start(sessionId, request("one"), ready());
  let messageId: string;
  try {
    messageId = await Promise.race([sent.promise, pending.then(() => { throw Error("expected an in-flight POST"); })]);
    const reserved = await second.observe(sessionId, "one", ready());
    expect(reserved).toMatchObject({ state: "unconfirmed", messageId });
    await expect(second.start(sessionId, request("one"), ready())).rejects.toMatchObject({ code: "outcome_unconfirmed" });
    await expect(second.start(sessionId, request("two"), ready())).rejects.toMatchObject({ code: "session_busy" });
  } finally { release.resolve(); }
  expect((await pending).state).toBe("admitted");
  rows = [{ id: "msg_done", type: "idle", outcome: "succeeded", time: { created: 2 } }, { id: messageId, type: "user", text, time: { created: 1 } }];
  revokeOnRead = true;
  await expect(second.observe(sessionId, "one", ready())).rejects.toMatchObject({ code: "candidate_binding_changed" });
  const ledger = await openV2MainWindowRunJournal({ path, workspaceId, binding });
  try { expect(ledger.read(key("one"))).toMatchObject({ admitted: 1, terminal: null }); }
  finally { ledger.close(); }
  expect(sends).toBe(1);
}));

test("stop fences later writes, rejects stale or ambiguous turns and waits for terminal history", () => fixture(async path => {
  const binding = bindingForTest();
  const ledger = await openV2MainWindowRunJournal({ path, workspaceId, binding });
  const run = ledger.acknowledge(ledger.reserve(key("one"), mainWindowFingerprint(text)).run);
  ledger.close();
  const user = { id: run.messageId, type: "user", text, time: { created: 1 } } as const;
  const rows: V2HistoryMessage[] = [user];
  const called = Promise.withResolvers<void>(), release = Promise.withResolvers<boolean>();
  let count = 0;
  const service = createV2MainWindowRunAdmission({ path, workspaceId, candidate: { binding, async verify() {} },
    async authorizeRoot() {}, transport: {
      async status() { return { type: "busy" }; }, async inbox() { return []; },
      async prompt() { throw Error("unexpected send"); },
      async interrupt(id) { expect(id).toBe(sessionId); count++; called.resolve(); return release.promise; },
    },
    history: { async list(_session, query) {
      return query?.cursor ? { data: [], cursor: {} } : { cursor: { next: "end" }, data: rows };
    } },
  });
  const stop = () => service.stop(sessionId, run.runId, ready());
  await expect(service.stop(sessionId, randomUUID(), ready())).rejects.toMatchObject({ code: "run_not_active" });
  rows.unshift({ ...user, id: "msg_foreign" });
  await expect(stop()).rejects.toMatchObject({ code: "run_not_active" });
  rows.shift();
  const pending = stop();
  await called.promise;
  await expect(service.start(sessionId, request("two"), ready())).rejects.toMatchObject({ code: "session_busy" });
  await expect(stop()).rejects.toMatchObject({ code: "session_busy" });
  release.resolve(true);
  expect(await pending).toEqual({ requested: true, runId: run.runId });
  expect((await service.observeByRunId(sessionId, run.runId, ready())).state).toBe("delivered");
  rows.unshift({ id: "msg_done", type: "idle", outcome: "interrupted", time: { created: 2 } });
  await expect(stop()).rejects.toMatchObject({ code: "run_not_active" });
  expect((await service.observeByRunId(sessionId, run.runId, ready())).state).toBe("aborted");
  expect(count).toBe(1);
}));

test("a lost interrupt receipt cannot be retried against a later input on this lease", () => fixture(async path => {
  const binding = bindingForTest();
  const ledger = await openV2MainWindowRunJournal({ path, workspaceId, binding });
  const run = ledger.acknowledge(ledger.reserve(key("one"), mainWindowFingerprint(text)).run);
  ledger.close();
  let attempts = 0;
  const service = createV2MainWindowRunAdmission({ path, workspaceId, candidate: { binding, async verify() {} },
    async authorizeRoot() {}, transport: {
      async status() { return { type: "busy" }; }, async inbox() { return []; },
      async prompt() { throw Error("unexpected send"); },
      async interrupt() { attempts++; throw Error("lost response"); },
    },
    history: { async list(_session, query) {
      return query?.cursor ? { data: [], cursor: {} } : { cursor: { next: "end" }, data: [
        { id: run.messageId, type: "user", text, time: { created: 1 } },
      ] };
    } },
  });
  await expect(service.stop(sessionId, run.runId, ready())).rejects.toMatchObject({code:"stop_unconfirmed"});
  await expect(service.stop(sessionId, run.runId, ready())).rejects.toMatchObject({code:"session_busy"});
  await expect(service.start(sessionId,request("two"),ready())).rejects.toMatchObject({code:"session_busy"});
  expect(attempts).toBe(1);
}));
