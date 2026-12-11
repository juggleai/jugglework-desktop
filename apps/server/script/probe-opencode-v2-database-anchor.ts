import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  canResumeOpencodeV2DatabaseBinding as canResume,
  initializeOpencodeV2DatabaseAnchor as initializeAnchor,
  publishOpencodeV2DatabaseAnchorAfterRestore as publish,
  revokeOpencodeV2DatabaseAnchorForRestore as revoke,
} from "../src/opencode-v2-database-anchor.js";
import {
  advanceOpencodeV2DatabaseGeneration as advance,
  initializeFreshOpencodeV2DatabaseIdentity as initializeIdentity,
  verifyOpencodeV2DatabaseIdentity as verify,
  type OpencodeV2DatabaseAnchor as Anchor,
} from "../src/opencode-v2-database-identity.js";

// bun --no-env-file --no-install apps/server/script/probe-opencode-v2-database-anchor.ts /absolute/v2/opencode
const version = "2.5.0";
const executableSha256 = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
const [input, mode, ...extra] = process.argv.slice(2);
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 and sandbox-exec");
assert.ok(input && isAbsolute(input) && !extra.length && (mode === undefined || mode === "--engine-first-control"),
  "Pass the absolute path to the pinned candidate [--engine-first-control]");
const bin = await realpath(input);
assert.equal(await sha256(bin), executableSha256, "Unexpected candidate executable SHA-256");
const temp = await realpath(tmpdir());
assert.ok(temp === "/private/tmp" || temp.startsWith("/private/var/folders/"), "TMPDIR must be a macOS temporary directory");
const root = await mkdtemp(join(temp, "jugglework-opencode-v2-database-anchor-"));
const runtime = join(root, "runtime");
const workspace = join(runtime, "workspace");
const dbDir = join(runtime, "db");
const candidate = join(dbDir, "candidate.db");
// The candidate can neither read nor write its backup or the host anchor.
const host = join(root, "host", "anchor.db");
const backup = join(root, "backup.db");

async function sha256(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function withDb<T>(path: string, options: { readonly?: boolean; create?: boolean }, run: (db: Database) => T): T {
  const db = new Database(path, options.readonly ? { readonly: true } : { readwrite: true, create: options.create ?? false });
  try { return run(db); } finally { db.close(); }
}

function readStores<T>(run: (hostDb: Database, candidateDb: Database) => T): T {
  return withDb(host, { readonly: true }, (hostDb) => withDb(candidate, { readonly: true }, (candidateDb) => run(hostDb, candidateDb)));
}

function expectBinding(stage: string, expected: Anchor, eligible: boolean) {
  readStores((hostDb, candidateDb) => {
    const identity = verify(candidateDb, expected).status;
    const allowed = canResume(hostDb, candidateDb, expected);
    assert.equal(allowed, eligible, `${stage}: host eligibility (candidate identity: ${identity})`);
    assert.equal(identity, "verified", `${stage}: candidate must preserve the exact marker`);
  });
}

type Session = { id: string; title: string };
function expectDiskSessions(path: string, present: Session[], absent: Session[] = []) {
  withDb(path, { readonly: true }, (db) => {
    assert.deepEqual(db.query("PRAGMA main.integrity_check").values(), [["ok"]]);
    const find = db.query<Session, [string]>("SELECT id, title FROM main.session_v2 WHERE id = ?");
    for (const session of present) assert.deepEqual(find.get(session.id), session);
    for (const session of absent) assert.equal(find.get(session.id), null);
  });
}

type Engine = {
  expectSession: (session: Session, present?: boolean) => Promise<void>;
  createSession: (title: string) => Promise<Session>;
};

async function withEngine<T>(stage: string, expected: Anchor | null, eligible: boolean, run: (engine: Engine) => Promise<T>): Promise<T> {
  if (expected) expectBinding(`${stage} before launch`, expected, eligible);
  const path = JSON.stringify;
  const sandbox = `(version 1)
    (allow default)
    (deny file-read* (regex #"^/"))
    (deny file-write*)
    (allow file-read* (literal "/") (literal ${path(bin)}) (subpath ${path(runtime)})
      (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu")
      (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
    (allow file-write* (subpath ${path(runtime)}) (literal "/dev/null"))
    (deny network*)
    (allow network-bind network-inbound (local ip "localhost:*"))`;
  const password = randomBytes(24).toString("hex");
  const home = join(runtime, "home");
  const child = spawn("/usr/bin/sandbox-exec", ["-p", sandbox, bin, "serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: workspace,
    env: {
      PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", HOME: home, OPENCODE_TEST_HOME: home, TMPDIR: join(runtime, "tmp"),
      XDG_DATA_HOME: join(runtime, "data"), XDG_CACHE_HOME: join(runtime, "cache"), XDG_CONFIG_HOME: join(runtime, "config"),
      XDG_STATE_HOME: join(runtime, "state"), XDG_RUNTIME_DIR: join(runtime, "run"), OPENCODE_CONFIG_DIR: join(runtime, "config"),
      OPENCODE_DB: candidate, OPENCODE_PASSWORD: password,
      OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_FILEWATCHER: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: runtime,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let failure: Error | undefined;
  let stdout = "";
  let stderr = "";
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  child.on("error", (error) => { failure = error; });
  child.stdin.on("error", (error) => { failure ??= error; });
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout = (stdout + chunk).slice(-8192); });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr = (stderr + chunk).slice(-8192); });
  let exit: Awaited<typeof closed>;
  const diagnostic = () => `stdout:\n${stdout}\nstderr:\n${stderr}`;
  let probeFailure: { cause: unknown } | undefined;
  let result!: T;
  try {
    let base: string | undefined;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !base) {
      if (failure) throw failure;
      assert.ok(child.exitCode === null && child.signalCode === null, `Candidate stopped (${child.exitCode ?? child.signalCode})`);
      base = stdout.match(/^\{"url":"(http:\/\/127\.0\.0\.1:\d+)"\}\r?$/m)?.[1];
      if (!base) await Bun.sleep(50);
    }
    assert.ok(base, "Timed out waiting for the candidate listener");
    const options = () => ({ redirect: "error" as const, proxy: "", signal: AbortSignal.timeout(5000), keepalive: false });
    const unauthenticated = await fetch(`${base}/api/info`, options());
    assert.equal(unauthenticated.status, 401);
    await unauthenticated.body?.cancel();
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const request = (route: string, body?: { title: string }) => fetch(`${base}${route}`, {
      ...options(), method: body ? "POST" : "GET",
      headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const info = await request("/api/info");
    assert.equal(info.status, 200);
    const identity = await info.json();
    assert.equal(identity.version, version);
    assert.equal(identity.pid, child.pid);
    if (expected) expectBinding(`${stage} after authenticated readiness`, expected, eligible);

    const checkSession = ({ id, title, location }: Session & { location: { directory: string } }, session: Session) => {
      assert.deepEqual({ id, title }, session);
      assert.equal(location.directory, workspace);
    };
    result = await run({
      async expectSession(session, present = true) {
        const response = await request(`/api/session/${session.id}`);
        const text = await response.text();
        assert.equal(response.status, present ? 200 : 404, `GET session: ${text}`);
        if (present) checkSession(JSON.parse(text).data, session);
      },
      async createSession(title) {
        // Revoked launches are read-only diagnostics, not a product claim path.
        assert.ok(expected && eligible, "Probe cannot write without an eligible host binding");
        expectBinding(`${stage} before session write`, expected, true);
        const response = await request("/api/session", { title });
        const text = await response.text();
        assert.equal(response.status, 200, `POST session: ${text}`);
        const data = JSON.parse(text).data;
        assert.match(data.id, /^ses_[a-zA-Z0-9]+$/);
        const session = { id: data.id, title };
        checkSession(data, session);
        return session;
      },
    });
  } catch (cause) {
    probeFailure = { cause };
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    try { exit = await closed; } finally { clearTimeout(timer); }
  }
  if (probeFailure) {
    throw new Error(`${stage}: isolated candidate failed (exit ${exit.code ?? exit.signal}; no fallback or marker repair)\n${diagnostic()}`, probeFailure);
  }
  assert.deepEqual(exit, { code: 0, signal: null }, `${stage}: expected clean stdin-EOF shutdown\n${diagnostic()}`);
  if (expected) expectBinding(`${stage} after shutdown`, expected, eligible);
  return result;
}

function provisionMarkerFirst() {
  return withDb(candidate, { create: true }, (candidateDb) => {
    candidateDb.exec("PRAGMA main.synchronous = EXTRA");
    const anchor = initializeIdentity(candidateDb);
    assert.deepEqual(candidateDb.query("SELECT name FROM main.sqlite_schema").values(), [["jugglework_v2_candidate_identity"]]);
    withDb(host, { create: true }, (hostDb) => initializeAnchor(hostDb, candidateDb, anchor));
    return anchor;
  });
}

async function provisionEngineFirstControl() {
  // Independent control: the engine creates its own schema on an empty SQLite
  // file. Do not repair/retry a failed marker-first candidate. The marker
  // transfer below is a fixture operation, not a supported provisioning path.
  withDb(candidate, { create: true }, (candidateDb) => {
    candidateDb.exec("PRAGMA main.synchronous = EXTRA");
    assert.deepEqual(candidateDb.query("SELECT name FROM main.sqlite_schema").values(), []);
  });
  await withEngine("control: unmarked empty boot", null, false, async () => {});
  expectDiskSessions(candidate, []);
  return withDb(join(root, "marker-seed.db"), { create: true }, (seed) => {
    const anchor = initializeIdentity(seed);
    const schema = seed.query<{ sql: string }, []>(`SELECT sql FROM main.sqlite_schema
      WHERE type = 'table' AND name = 'jugglework_v2_candidate_identity'`).get();
    assert.ok(schema);
    withDb(candidate, {}, (candidateDb) => {
      assert.equal(verify(candidateDb, anchor).status, "missing_identity");
      candidateDb.exec("PRAGMA main.synchronous = EXTRA");
      candidateDb.transaction(() => {
        candidateDb.exec(schema.sql);
        candidateDb.run("INSERT INTO main.jugglework_v2_candidate_identity VALUES (1, ?, ?, ?)",
          [anchor.databaseId, anchor.generation, anchor.generationId]);
      }).immediate();
      withDb(host, { create: true }, (hostDb) => initializeAnchor(hostDb, candidateDb, anchor));
    });
    return anchor;
  });
}

try {
  for (const dir of [dbDir, workspace, join(runtime, "home"), join(runtime, "run"), join(runtime, "tmp"), join(root, "host")]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  const control = mode === "--engine-first-control";
  const first = control ? await provisionEngineFirstControl() : provisionMarkerFirst();
  const firstBoot = control ? "control: first boot with marker on engine-initialized schema" : "first boot with marker-only schema";

  const saved = await withEngine(firstBoot, first, true, (engine) => engine.createSession("Synthetic before backup"));
  expectDiskSessions(candidate, [saved]);
  // Take a consistent single-file backup after shutdown; do not copy a live WAL database's main file.
  withDb(candidate, { readonly: true }, (db) => db.run("VACUUM INTO ?", [backup]));
  const backupHash = await sha256(backup);
  expectDiskSessions(backup, [saved]);
  withDb(backup, { readonly: true }, (db) => assert.equal(verify(db, first).status, "verified"));

  const later = await withEngine("normal reopen", first, true, async (engine) => {
    await engine.expectSession(saved);
    return engine.createSession("Synthetic after backup");
  });
  assert.notEqual(later.id, saved.id);
  expectDiskSessions(candidate, [saved, later]);
  console.log(`Pinned OpenCode v${version} (${executableSha256}), ${control ? "engine-first control" : "marker-first"}: generation 1 survived real startup, writes, clean shutdown and reopen.`);

  const receipt = withDb(host, {}, (hostDb) => revoke(hostDb, first));
  assert.ok(receipt, "Require a committed revocation before replacing anything");
  assert.deepEqual(receipt.previous, first);
  await withEngine("revoked restart before replacement", first, false, async (engine) => {
    await engine.expectSession(saved);
    await engine.expectSession(later);
  });
  withDb(host, {}, (hostDb) => assert.equal(revoke(hostDb, first), null, "Revocation must not be reissued on reopen"));
  console.log("Before any replacement: reopened host/candidate stores and a real engine restart still deny generation 1, although the marker and both sessions match.");

  // Replace the whole candidate DB namespace while stopped, including any old WAL/SHM.
  // Keep both the original and staged restore outside the sandbox until the swap.
  const staged = join(root, "staged-restore");
  await mkdir(staged, { mode: 0o700 });
  const restored = join(staged, "candidate.db");
  await copyFile(backup, restored, constants.COPYFILE_EXCL);
  assert.equal(await sha256(restored), backupHash);
  assert.deepEqual(await readdir(staged), ["candidate.db"]);
  await rename(dbDir, join(root, "superseded-db"));
  await rename(staged, dbDir);
  expectDiskSessions(candidate, [saved], [later]);
  await withEngine("revoked restart from same-generation backup", first, false, async (engine) => {
    await engine.expectSession(saved);
    await engine.expectSession(later, false);
  });
  console.log("Same-generation replacement: the backup's session survived, the later session returned 404, and the matching generation 1 marker still could not be claimed.");

  const next = withDb(candidate, {}, (candidateDb) => {
    withDb(host, {}, (hostDb) => {
      assert.equal(publish(hostDb, candidateDb, receipt, first), false, "Cannot publish the revoked tuple");
      const unwritten = { ...first, generation: first.generation + 1, generationId: randomUUID() };
      assert.equal(publish(hostDb, candidateDb, receipt, unwritten), false, "Cannot publish an uncommitted successor");
    });
    candidateDb.exec("PRAGMA main.synchronous = EXTRA");
    return advance(candidateDb, first);
  });
  assert.equal(next.databaseId, first.databaseId);
  assert.equal(next.generation, first.generation + 1);
  assert.notEqual(next.generationId, first.generationId);
  expectBinding("committed generation 2 before CAS", next, false);
  withDb(candidate, { readonly: true }, (candidateDb) => withDb(host, {}, (hostDb) => {
    assert.equal(publish(hostDb, candidateDb, { ...receipt, token: randomUUID() }, next), false, "Wrong receipt must fail CAS");
    assert.equal(canResume(hostDb, candidateDb, next), false);
    assert.equal(publish(hostDb, candidateDb, receipt, next), true);
  }));

  const expectOldDenied = () => readStores((hostDb, candidateDb) => {
    assert.equal(verify(candidateDb, first).status, "newer_generation");
    assert.equal(canResume(hostDb, candidateDb, first), false);
  });
  const successor = await withEngine("restart with published successor", next, true, async (engine) => {
    expectOldDenied();
    await engine.expectSession(saved);
    await engine.expectSession(later, false);
    return engine.createSession("Synthetic after generation 2 CAS");
  });
  expectDiskSessions(candidate, [saved, successor], [later]);
  expectOldDenied();
  withDb(candidate, { readonly: true }, (candidateDb) => withDb(host, {}, (hostDb) => {
    assert.equal(publish(hostDb, candidateDb, receipt, next), false, "Committed CAS receipt must be one-shot");
  }));
  expectBinding("generation 2 after rejected CAS replay", next, true);
  console.log("Generation 2: only a verified successor with the current receipt published via CAS; new binding survived engine restart and a write. Old binding and CAS replay denied.");
} finally {
  await rm(root, { recursive: true, force: true });
}
