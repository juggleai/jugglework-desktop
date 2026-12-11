import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { chmod, link, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { revokeOpencodeV2DatabaseAnchorForRestore } from "./opencode-v2-database-anchor.js";
import { createOpencodeV2HistoryTransport } from "./opencode-v2-history.js";
import { startVerifiedOpencodeV2Candidate as start, type VerifiedOpencodeV2Candidate } from "./opencode-v2-managed-candidate.js";
import { createOpencodeV2SessionTransport } from "./opencode-v2-session.js";

const supported = process.platform === "darwin" && process.arch === "arm64";
const realBin = process.env.JUGGLEWORK_TEST_V2_MANAGED_BIN;
const slot = "opencode-v2-managed";
const lock = `${slot}.lock`;
const startAt = (hostStateDir: string, action: "provision" | "reopen", bin = realBin ?? "/unused") => start({ hostStateDir, action, bin });
const entries = async (dir: string) => (await readdir(dir)).sort();

async function fixture(run: (state: string, db: string, host: string) => Promise<void>) {
  const tmp = await realpath(tmpdir());
  // The caller cannot use this suite to touch non-temporary state.
  if (!tmp.startsWith("/private/var/folders/")) throw new Error("Requires a trusted macOS temporary directory");
  const state = await mkdtemp(join(tmp, "jw-v2-managed-test-"));
  try {
    await run(state, join(state, slot, "runtime", "db", "candidate.db"), join(state, slot, "host", "anchor.db"));
  } finally {
    await rm(state, { recursive: true, force: true });
  }
}

function withDb<T>(path: string, action: (db: Database) => T, readOnly = false): T {
  const db = new Database(path, readOnly ? { readonly: true } : { readwrite: true, create: false });
  try { return action(db); } finally { db.close(); }
}

test.skipIf(!supported)("requires a private canonical state directory and a pinned binary", () => fixture(async (state) => {
  const linkPath = join(state, "state-link");
  await symlink(state, linkPath);
  await expect(startAt(linkPath, "provision")).rejects.toThrow("canonical");
  await chmod(state, 0o755);
  await expect(startAt(state, "provision")).rejects.toThrow("private host directories");
  await chmod(state, 0o700);
  const fake = join(state, "fake-bin");
  await writeFile(fake, "not the pinned executable", { mode: 0o700 });
  await expect(startAt(state, "provision", fake)).rejects.toThrow("SHA-256");
  expect(await entries(state)).toEqual(["fake-bin", "state-link"]);
}));

test.skipIf(!supported)("absent slot is not built on reopen; partial slots and interrupted locks are never rehabilitated", () => fixture(async (state) => {
  await expect(startAt(state, "reopen")).rejects.toThrow("ENOENT");
  expect(await entries(state)).toEqual([]);
  await mkdir(join(state, slot), { mode: 0o700 });
  await expect(startAt(state, "provision")).rejects.toThrow("slot already exists");
  expect(await entries(join(state, slot))).toEqual([]);
  await expect(startAt(state, "reopen")).rejects.toThrow("ENOENT");
  expect(await entries(state)).toEqual([slot, lock]);
  await expect(startAt(state, "provision")).rejects.toThrow("lock will not be reclaimed");
  await expect(startAt(state, "reopen")).rejects.toThrow("lock will not be reclaimed");
}));

function request(engine: VerifiedOpencodeV2Candidate, path: string, body?: unknown, auth = true) {
  return fetch(engine.url + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(auth ? { authorization: `Basic ${Buffer.from(`${engine.username}:${engine.password}`).toString("base64")}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error", proxy: "", keepalive: false, signal: AbortSignal.timeout(5000),
  });
}

const liveTest = test.skipIf(!supported || !realBin);
const adapterUrl = new URL("./opencode-v2-managed-candidate.ts", import.meta.url).href;

liveTest("real engine provisions, persists a session, and reopens with the same verified binding under exclusive ownership", () => fixture(async (state, db, host) => {
  const results = await Promise.allSettled([startAt(state, "provision"), startAt(state, "provision")]);
  const active = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  let session!: { id: string; title: string };
  try {
    expect(active).toHaveLength(1);
    const loser = results.find((result) => result.status === "rejected");
    expect(loser?.reason.message).toContain("locked");
    const [engine] = active;
    expect(engine.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(engine.binding.generation).toBe(1);
    const anonymous = await request(engine, "/api/info", undefined, false);
    expect(anonymous.status).toBe(401);
    await anonymous.body?.cancel();
    const wrongPassword = await request({ ...engine, password: "synthetic-wrong-password" }, "/api/info");
    expect(wrongPassword.status).toBe(401);
    await wrongPassword.body?.cancel();
    await expect(startAt(state, "reopen")).rejects.toThrow("locked");
    expect(withDb(db, (db) => db.query("SELECT id FROM main.session_v2").all(), true)).toEqual([]);
    expect(withDb(host, (db) => db.query("SELECT database_id FROM main.jugglework_v2_host_anchor").values(), true))
      .toEqual([[engine.binding.databaseId]]);
    const created = await request(engine, "/api/session", { title: "Synthetic managed candidate" });
    expect(created.status).toBe(200);
    session = (await created.json()).data;
    expect(session.id).toMatch(/^ses_/);
  } finally { await Promise.all(active.map((engine) => engine.close())); }
  await expect(request(active[0], "/api/info", undefined, false)).rejects.toThrow();
  expect(await entries(state)).toEqual([slot]);
  expect(withDb(db, (db) => db.query("SELECT id, title FROM main.session_v2 WHERE id = ?").get(session.id), true))
    .toEqual({ id: session.id, title: session.title });
  await expect(startAt(state, "provision")).rejects.toThrow("slot already exists");
  const reopened = await startAt(state, "reopen");
  try {
    expect(reopened.binding).toEqual(active[0].binding);
    expect(reopened.password === active[0].password).toBe(false);
    const saved = await request(reopened, `/api/session/${session.id}`);
    expect(saved.status).toBe(200);
    const { id, title } = (await saved.json()).data;
    expect({ id, title }).toEqual({ id: session.id, title: session.title });
  } finally { await reopened.close(); }
  expect(await entries(state)).toEqual([slot]);

  const receipt = withDb(host, (db) => revokeOpencodeV2DatabaseAnchorForRestore(db, reopened.binding));
  expect(receipt).not.toBeNull();
  // The real engine is not launched when the host says no, even with the intact candidate marker.
  await expect(startAt(state, "reopen", "/no-engine-should-be-launched")).rejects.toThrow("active host anchor");
  expect(await entries(state)).toEqual([slot, lock]);
}), 30_000);

liveTest("mismatched marker is quarantined without repairing either store", () => fixture(async (state, db, host) => {
  const engine = await startAt(state, "provision");
  await engine.close();
  const different = randomUUID();
  withDb(db, (db) => db.query("UPDATE main.jugglework_v2_candidate_identity SET generation_id = ?").run(different));
  await expect(startAt(state, "reopen", "/no-engine-should-be-launched")).rejects.toThrow("active host anchor");
  expect(withDb(db, (db) => db.query("SELECT generation_id FROM main.jugglework_v2_candidate_identity").values(), true)).toEqual([[different]]);
  expect(withDb(host, (db) => db.query("SELECT generation_id FROM main.jugglework_v2_host_anchor").values(), true))
    .toEqual([[engine.binding.generationId]]);
}), 30_000);

liveTest("pinned interrupt is session-wide: stale turn selectors do not protect the next delivered turn", () => fixture(async (state) => {
  const release = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let calls = 0;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const turn = calls++;
    if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/chat/completions" || turn >= release.length)
      return new Response(null, { status: 400 });
    await req.json();
    await release[turn].promise;
    const event = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: `chatcmpl-${turn}`, model: "text", created: 1,
      object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: "assistant", content: "Synthetic reply" }, null) + event({}, "stop") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  } });
  let engine: VerifiedOpencodeV2Candidate | undefined;
  try {
    const live = engine = await start({ hostStateDir: state, action: "provision", bin: realBin!, localModelPort: model.port! });
    const connection = { ...live, fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, proxy: "", keepalive: false }) };
    const sessions = createOpencodeV2SessionTransport(connection);
    const history = createOpencodeV2HistoryTransport(connection);
    const { id } = await sessions.create("Synthetic interrupt scope");
    const ids = ["msg_" + "a".repeat(64), "msg_" + "b".repeat(64)];
    const signal = AbortSignal.timeout(12_000);
    const wait = async (ready: () => boolean | Promise<boolean>) => {
      while (!await ready()) { signal.throwIfAborted(); await Bun.sleep(25); }
    };
    const active = async () => {
      const response = await request(live, "/api/session/active");
      expect(response.status).toBe(200);
      return (await response.json()).data[id];
    };
    const outcomes = async () => (await history.list(id, { order: "asc", limit: 50 }, signal)).data
      .filter(row => row.type === "idle").map(row => row.outcome);
    for (const [turn, messageId] of ids.entries()) {
      const text = `Synthetic input ${turn + 1}`;
      await sessions.prompt(id, { id: messageId, text, delivery: "queue", resume: true }, signal);
      await wait(() => calls > turn);
      expect(await history.lookupMessage(id, messageId, signal)).toMatchObject({ id: messageId, type: "user", text });
      expect(await active()).toEqual({ type: "running" });
      if (turn === 0) {
        release[turn].resolve();
        await wait(async () => (await outcomes()).length === 1 && await active() === undefined);
        expect(await outcomes()).toEqual(["succeeded"]);
      }
    }
    // Private engine qualification, not a product route. A delayed request
    // cannot make this endpoint compare an expected run/message before stopping.
    const stale = await request(live, `/api/session/${id}/interrupt`, { messageID: ids[0], runId: randomUUID(), generation: 1 });
    expect(stale.status).toBe(200);
    expect(await stale.json()).toEqual({ interrupted: true });
    await wait(async () => (await outcomes()).length === 2);
    expect(await outcomes()).toEqual(["succeeded", "interrupted"]);
    expect(calls).toBe(2);
  } finally {
    for (const gate of release) gate.resolve();
    try { await engine?.close(); } finally { model.stop(true); }
  }
}), 30_000);

liveTest("an unexpected real engine exit keeps the lease quarantined across another host process", () => fixture(async (state) => {
  const engine = await startAt(state, "provision");
  try {
    process.kill(engine.pid, "SIGKILL");
    for (let attempt = 0; engine.isAlive() && attempt < 200; attempt++) await Bun.sleep(10);
    expect(engine.isAlive()).toBe(false);
  } finally { await expect(engine.close()).rejects.toThrow("clean stdin-EOF shutdown"); }
  const child = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e", `
    import { startVerifiedOpencodeV2Candidate as start } from ${JSON.stringify(adapterUrl)};
    try {
      const engine = await start({ action: "reopen", hostStateDir: ${JSON.stringify(state)}, bin: "/unused" });
      await engine.close();
      process.exitCode = 1;
    } catch (error) {
      if (!error.message.includes("lock will not be reclaimed")) throw error;
    }
  `], { stdin: "ignore", stdout: "ignore", stderr: "inherit" });
  expect(await child.exited).toBe(0);
  expect(await entries(state)).toEqual([slot, lock]);
}), 30_000);

liveTest("killing the host leaves a matching pair of stores quarantined", () => fixture(async (state, db, host) => {
  const owner = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e", `
    import { startVerifiedOpencodeV2Candidate as start } from ${JSON.stringify(adapterUrl)};
    const engine = await start({ action: "provision", hostStateDir: ${JSON.stringify(state)}, bin: ${JSON.stringify(realBin)} });
    console.log(engine.pid);
    setInterval(() => {}, 1000);
  `], { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  const reader = owner.stdout.getReader();
  let pid: number | undefined;
  try {
    const first = await reader.read();
    pid = Number(new TextDecoder().decode(first.value).trim());
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
    owner.kill("SIGKILL");
    await owner.exited;
    await expect(startAt(state, "reopen")).rejects.toThrow("lock will not be reclaimed");
    expect(await entries(state)).toEqual([slot, lock]);
    const cols = "database_id, generation, generation_id";
    const candidate = withDb(db, (db) => db.query(`SELECT ${cols} FROM main.jugglework_v2_candidate_identity`).values(), true);
    const anchor = withDb(host, (db) => db.query(`SELECT ${cols} FROM main.jugglework_v2_host_anchor WHERE restore_token IS NULL`).values(), true);
    expect(anchor).toHaveLength(1);
    expect(candidate).toEqual(anchor);
  } finally {
    owner.kill("SIGKILL");
    await owner.exited;
    await reader.cancel();
    // Host death closes stdin; if the engine is still handling EOF, stop it before cleaning the fixture.
    if (pid && pid > 0) {
      try { process.kill(pid, "SIGKILL"); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
  }
}), 30_000);

test.skipIf(!supported)("does not follow SQLite main or sidecar links or accept hard-linked databases", async () => {
  for (const kind of ["symlink", "sidecar", "hardlink"] as const) {
    await fixture(async (state, db, host) => {
      const root = join(state, slot);
      const runtime = join(root, "runtime");
      for (const dir of [root, join(root, "host"), runtime, ...["workspace", "db", "home", "tmp", "data", "cache", "config", "state", "run"].map((name) => join(runtime, name))]) {
        await mkdir(dir, { mode: 0o700 });
      }
      const outside = join(state, "outside.db");
      await writeFile(outside, "outside", { mode: 0o600 });
      if (kind === "symlink") await symlink(outside, db);
      else if (kind === "hardlink") await link(outside, db);
      else {
        await writeFile(db, "", { mode: 0o600 });
        await symlink(outside, `${db}-wal`);
      }
      // An invalid anchor would also block later; the links must be rejected before SQLite opens anything.
      await writeFile(host, "", { mode: 0o600 });
      await expect(startAt(state, "reopen")).rejects.toThrow("without links");
      expect(await Bun.file(outside).text()).toBe("outside");
    });
  }
});
