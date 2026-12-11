import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Database } from "bun:sqlite";

// bun --no-env-file run apps/desktop/scripts/probe-opencode-v2-migration.ts /absolute/v2/opencode [/absolute/v1/opencode]
const version = "2.5.0";
// Executable from the official darwin-arm64 ZIP pinned in the v2 evaluation.
const candidateHash = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
// Member `opencode` of the macOS arm64 ZIP pinned in opencode-v1.19.6.json.
const legacyHash = "caf965f08f58574a79a9b5b579856d1cf443e8ed55d310e3529ddd5ae8cf5698";
const importedID = `ses_${"4".repeat(26)}`;
const sessionID = `ses_${"1".repeat(26)}`;
const userID = `msg_${"2".repeat(26)}`;
const assistantID = `msg_${"3".repeat(26)}`;
const title = "Synthetic v1 migration session";
const question = "合成历史：检查迁移。";
const answer = "合成历史：迁移完成。";
const toolOutput = "Synthetic historical tool result";
const attachment = Buffer.from("Synthetic attachment").toString("base64");
const timestamp = 1_750_000_000_000;
const tokens = { input: 12, output: 7, reasoning: 1, cache: { read: 2, write: 3 } };

function createFixture(path: string, workspace: string) {
  const db = new Database(path, { create: true, strict: true });
  try {
    // Synthetic legacy baseline from OpenCode's first SQLite migration
    // (20260127222353_familiar_lady_ursula), not a dump from an installed v1.
    // Keep its Drizzle marker so v2 applies the subsequent schema migrations.
    db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA foreign_keys = ON;
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, vcs TEXT, name TEXT,
        icon_url TEXT, icon_color TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
        time_initialized INTEGER, sandboxes TEXT NOT NULL);
      CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
        parent_id TEXT, slug TEXT NOT NULL, directory TEXT NOT NULL, title TEXT NOT NULL, version TEXT NOT NULL,
        share_url TEXT, summary_additions INTEGER, summary_deletions INTEGER, summary_files INTEGER,
        summary_diffs TEXT, revert TEXT, permission TEXT, time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL, time_compacting INTEGER, time_archived INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE permission (project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE todo (session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
        content TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL, position INTEGER NOT NULL,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, PRIMARY KEY (session_id, position));
      CREATE TABLE session_share (session_id TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
        id TEXT NOT NULL, secret TEXT NOT NULL, url TEXT NOT NULL, time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL);
      CREATE INDEX message_session_idx ON message(session_id);
      CREATE INDEX part_message_idx ON part(message_id);
      CREATE INDEX part_session_idx ON part(session_id);
      CREATE INDEX session_project_idx ON session(project_id);
      CREATE INDEX session_parent_idx ON session(parent_id);
      CREATE INDEX todo_session_idx ON todo(session_id);
      CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);
      INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('synthetic', 1769552633000);
    `);
    db.transaction(() => {
      db.run("INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, '[]')",
        "global", workspace, timestamp, timestamp);
      db.run(`INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated)
        VALUES (?, 'global', 'migration-probe', ?, ?, '1.19.6', ?, ?)`, sessionID, workspace, "Before WAL commit", timestamp, timestamp + 2);
      const message = (id: string, created: number, updated: number, data: object) =>
        db.run("INSERT INTO message VALUES (?, ?, ?, ?, ?)", id, sessionID, created, updated, JSON.stringify(data));
      const part = (seq: number, id: string, data: object) =>
        db.run("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)", `prt_${String(seq).padStart(26, "0")}`, id,
          sessionID, timestamp + seq, timestamp + seq, JSON.stringify(data));
      message(userID, timestamp, timestamp, {
        role: "user", time: { created: timestamp }, agent: "build", model: { providerID: "fixture", modelID: "synthetic" },
      });
      message(assistantID, timestamp + 1, timestamp + 2, {
        role: "assistant", time: { created: timestamp + 1, completed: timestamp + 2 }, parentID: userID,
        providerID: "fixture", modelID: "synthetic", mode: "build", agent: "build", path: { cwd: workspace, root: workspace },
        cost: 0.25, tokens, finish: "stop",
      });
      part(1, userID, { type: "text", text: question });
      part(2, userID, { type: "file", mime: "text/plain", filename: "inline.txt", url: `data:text/plain;base64,${attachment}` });
      part(3, userID, { type: "file", mime: "text/plain", filename: "missing.txt", url: "file:///nonexistent/missing.txt" });
      part(4, assistantID, { type: "text", text: answer });
      part(5, assistantID, { type: "tool", tool: "read", callID: "fixture-call", state: {
        status: "completed", input: { filePath: join(workspace, "fixture.txt") }, output: toolOutput,
        title: "Historical read", metadata: {}, time: { start: timestamp + 1, end: timestamp + 2 },
      } });
    })();
    checkIntegrity(db);
  } finally { db.close(); }
}

function checkIntegrity(db: Database) {
  assert.deepEqual(db.query("PRAGMA integrity_check").values(), [["ok"]]);
  assert.deepEqual(db.query("PRAGMA foreign_key_check").values(), []);
}

async function sha256(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function fingerprints(dir: string, prefix: string) {
  return Promise.all((await readdir(dir)).filter(f => f.startsWith(prefix)).sort()
    .map(async f => [f, await sha256(join(dir, f))]));
}

function sandbox(bin: string, runtime: string, listener: boolean) {
  const path = (value: string) => JSON.stringify(value);
  // Only synthetic runtime files are readable/writable; even the sibling source
  // directory is excluded. No outbound connections, only a loopback listener.
  return `(version 1)
    (allow default)
    (deny file-read* (regex #"^/"))
    (deny file-write*)
    (allow file-read* (literal "/") (literal ${path(bin)}) (subpath ${path(runtime)})
      (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu")
      (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
    (allow file-write* (subpath ${path(runtime)}) (literal "/dev/null"))
    (deny network*)
    ${listener ? '(allow network-bind network-inbound (local ip "localhost:*"))' : ''}`;
}

function engineEnv(runtime: string, database: string) {
  const home = join(runtime, "home");
  return {
    PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", HOME: home, OPENCODE_TEST_HOME: home, TMPDIR: join(runtime, "tmp"),
    XDG_DATA_HOME: join(runtime, "data"), XDG_CACHE_HOME: join(runtime, "cache"),
    XDG_CONFIG_HOME: join(runtime, "config"), XDG_STATE_HOME: join(runtime, "state"), XDG_RUNTIME_DIR: join(runtime, "run"),
    OPENCODE_CONFIG_DIR: join(runtime, "config"), OPENCODE_DB: database,
    OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_FILEWATCHER: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: runtime,
  };
}

async function verifyThroughCandidate(bin: string, runtime: string, workspace: string, database: string, restart: boolean) {
  const password = randomBytes(24).toString("hex");
  const child = spawn("/usr/bin/sandbox-exec", ["-p", sandbox(bin, runtime, true), bin, "serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: workspace,
    env: { ...engineEnv(runtime, database), OPENCODE_PASSWORD: password },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let failure: Error | undefined;
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.on("error", (error) => { failure = error; });
  child.stdin.on("error", (error) => { failure ??= error; });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout = (stdout + chunk).slice(-65_536); });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr = (stderr + chunk).slice(-65_536); });
  const deadline = Date.now() + 30_000;
  const wait = async <T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> => {
    while (Date.now() < deadline) {
      if (failure) throw failure;
      assert.ok(child.exitCode === null && child.signalCode === null, `Candidate exited (${child.exitCode ?? child.signalCode})`);
      const result = await read();
      if (result !== undefined) return result;
      await Bun.sleep(50);
    }
    throw new Error("Timed out waiting for the isolated candidate or migration");
  };
  try {
    const base = await wait(() => stdout.match(/^\{"url":"(http:\/\/127\.0\.0\.1:\d+)"\}\r?$/m)?.[1]);
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const get = async (route: string) => {
      const response = await fetch(`${base}${route}`, {
        headers: { authorization }, redirect: "error", proxy: "", signal: AbortSignal.timeout(3000),
      });
      assert.ok(response.ok, `GET ${route}: HTTP ${response.status}`);
      return response.json();
    };
    const info = await get("/api/info");
    assert.equal(info.version, version);
    assert.equal(info.pid, child.pid);
    await wait(async () => {
      const state = await get("/api/experimental/migration/v1");
      if (state.status === "completed") return true;
      assert.ok(state.status === "required" || state.status === "running", `Migration status: ${JSON.stringify(state)}`);
    });
    const { data: session } = await get(`/api/session/${sessionID}`);
    assert.equal(session.id, sessionID);
    assert.equal(session.title, title);
    assert.equal(session.location.directory, workspace);
    const history = await get(`/api/session/${sessionID}/message?order=asc`);
    const [user, assistant] = history.data;
    assert.deepEqual([user.id, user.type, assistant.id, assistant.type], [userID, "user", assistantID, "assistant"]);
    assert.equal(user.text, `${question}\n\n[Attachment unavailable after migration: missing.txt (text/plain)]`);
    assert.deepEqual(user.files, [{ data: attachment, mime: "text/plain", name: "inline.txt", source: { type: "inline" } }]);
    assert.deepEqual(assistant.content[0], { type: "text", text: answer });
    const tool = assistant.content[1];
    assert.deepEqual([tool.type, tool.id, tool.name, tool.state.status], ["tool", "fixture-call", "read", "completed"]);
    assert.deepEqual(tool.state.content, [{ type: "text", text: toolOutput }]);
    assert.deepEqual(assistant.tokens, tokens);
    if (!restart) {
      // Probe the public experimental format, not JuggleWork template materialization.
      const { data: exported } = await get(`/api/experimental/session/${sessionID}/export`);
      const post = (body: unknown) => fetch(`${base}/api/experimental/session/import`, {
        method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body),
        redirect: "error", proxy: "", signal: AbortSignal.timeout(3000),
      });
      assert.equal((await post({ title: "Synthetic template", messages: [{ role: "user", text: question }] })).status, 400);
      const body = { info: { ...exported.info, id: importedID, title: "Candidate-only import" },
        messages: exported.messages.map((m: { id: string }, i: number) => ({ ...m, id: `msg_${String(i + 5).repeat(26)}` })) };
      const response = await post(body);
      assert.equal(response.status, 200, await response.text());
      assert.equal((await post(body)).status, 409);
    }
    const imported = await get(`/api/session/${importedID}`);
    assert.equal(imported.data.title, "Candidate-only import");
    const importedHistory = await get(`/api/session/${importedID}/message?order=asc`);
    assert.deepEqual(importedHistory.data.map((m: { type: string }) => m.type), ["user", "assistant", "system"]);
    assert.equal(importedHistory.data[0].text, user.text);
    assert.deepEqual(importedHistory.data[0].files, user.files);
    assert.deepEqual(importedHistory.data[1].content, assistant.content);
    return history.data;
  } catch (cause) {
    throw new Error(`Isolated candidate verification failed: ${stderr.slice(-8000)}\n${stdout.slice(-4000)}`, { cause });
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    try { await closed; } finally { clearTimeout(timer); }
  }
}

const input = process.argv[2];
const legacyInput = process.argv[3];
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 and sandbox-exec");
assert.ok((process.argv.length === 3 || process.argv.length === 4) && isAbsolute(input) && (!legacyInput || isAbsolute(legacyInput)),
  "Pass absolute executable paths: v2.5.0 [v1.19.6]");
const bin = await realpath(input);
assert.equal(await sha256(bin), candidateHash, "Unexpected candidate executable SHA-256");
const oldBin = legacyInput ? await realpath(legacyInput) : undefined;
if (oldBin) assert.equal(await sha256(oldBin), legacyHash, "Unexpected legacy executable SHA-256");
const temp = await realpath(tmpdir());
assert.ok(temp === "/private/tmp" || temp.startsWith("/private/var/folders/"), "TMPDIR must be in a macOS temporary tree");
const root = await mkdtemp(join(temp, "jugglework-opencode-v2-migration-"));
try {
  const sourceDir = join(root, "source");
  const runtime = join(root, "runtime");
  const workspace = join(runtime, "workspace");
  const home = join(runtime, "home");
  const backupDir = join(root, "backup");
  for (const dir of [sourceDir, backupDir, workspace, home, join(runtime, "tmp"), join(runtime, "run")]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  const source = join(sourceDir, "v1.db");
  const target = join(runtime, "candidate.db");
  const backup = join(backupDir, "snapshot.db");
  createFixture(source, workspace);
  const writer = new Database(source);
  try {
    assert.deepEqual(writer.query("PRAGMA journal_mode=WAL").values(), [["wal"]]);
    writer.exec("PRAGMA wal_autocheckpoint=0");
    const mainHash = await sha256(source);
    writer.run("UPDATE session SET title=? WHERE id=?", title, sessionID);
    assert.equal(await sha256(source), mainHash, "Committed title must still be WAL-only");
    const walBytes = (await stat(`${source}-wal`)).size;
    assert.ok(walBytes > 32);
    writer.exec("BEGIN IMMEDIATE; UPDATE session SET title='Uncommitted title'");
    const reader = new Database(source, { readonly: true });
    try { reader.run("VACUUM INTO ?", backup); } finally { reader.close(); }
    writer.exec("ROLLBACK");
    console.log(`VACUUM INTO from independent reader with ${walBytes} WAL bytes and active write transaction`);
  } finally { writer.close(); }
  const snapshotHash = await sha256(backup);
  await chmod(backup, 0o400);
  const before = await sha256(source);
  const sourceFiles = await fingerprints(sourceDir, "");
  assert.deepEqual(await readdir(backupDir), ["snapshot.db"]);
  await copyFile(backup, target, constants.COPYFILE_EXCL);
  await chmod(target, 0o600);
  await chmod(source, 0o400);
  assert.equal(await sha256(target), snapshotHash);
  try {
    const history = await verifyThroughCandidate(bin, runtime, workspace, target, false);
    assert.deepEqual(await verifyThroughCandidate(bin, runtime, workspace, target, true), history,
      "Migrated history must persist without duplication on restart");
    assert.notEqual(await sha256(target), snapshotHash, "Candidate did not change the cloned database");
    const migrated = new Database(target, { readonly: true, strict: true });
    try {
      checkIntegrity(migrated);
      assert.deepEqual(migrated.query("SELECT id FROM session_v2 ORDER BY id").values(), [[sessionID], [importedID]]);
      const rows = migrated.query("SELECT id, type, seq FROM session_message WHERE session_id = ? ORDER BY seq").values(sessionID);
      assert.deepEqual(rows, history.map((item: { id: string; type: string }, seq: number) => [item.id, item.type, seq]));
    } finally { migrated.close(); }
    const candidateFiles = () => fingerprints(runtime, "candidate.db");
    const retained = await candidateFiles();
    const restore = async (file: string) => {
      // Copy *only* our sealed single-file snapshot into a new, sidecar-free namespace.
      assert.equal(await sha256(file), snapshotHash, "Not the pre-migration snapshot");
      assert.deepEqual(await readdir(backupDir), ["snapshot.db"]);
      assert.equal(file, backup);
      const dir = join(root, "rollback");
      await mkdir(dir, { mode: 0o700 });
      const restored = join(dir, "restored.db");
      await copyFile(file, restored, constants.COPYFILE_EXCL);
      await chmod(restored, 0o600);
      assert.equal(await sha256(restored), snapshotHash);
      const db = new Database(restored, { readonly: true });
      try {
        checkIntegrity(db);
        assert.deepEqual(db.query("SELECT id,title FROM session").values(), [[sessionID, title]]);
        assert.deepEqual(db.query("SELECT name FROM sqlite_schema WHERE name IN ('session_v2','session_message')").values(), []);
      } finally { db.close(); }
      return { dir, restored };
    };
    await assert.rejects(restore(target), /Not the pre-migration snapshot/);
    const { dir, restored } = await restore(backup);
    await assert.rejects(restore(backup), { code: "EEXIST" });
    if (oldBin) {
      for (const name of ["tmp", "run", "home", "workspace"]) await mkdir(join(dir, name));
      const legacy = (...args: string[]) => execFileSync("/usr/bin/sandbox-exec", ["-p", sandbox(oldBin, dir, false), oldBin, ...args], {
        cwd: join(dir, "workspace"), env: engineEnv(dir, restored), encoding: "utf8", timeout: 15000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      assert.equal(legacy("--version").trim(), "1.19.6");
      const result = JSON.parse(legacy("export", sessionID));
      assert.deepEqual([result.info.id, result.info.title, result.info.directory], [sessionID, title, workspace]);
      const [user, assistant] = result.messages;
      assert.deepEqual(result.messages.map((m: { info: { id: string } }) => m.info.id), [userID, assistantID]);
      assert.deepEqual(user.parts.map((p: { type: string }) => p.type), ["text", "file", "file"]);
      assert.equal(user.parts[0].text, question);
      assert.equal(user.parts[1].url, `data:text/plain;base64,${attachment}`);
      assert.equal(user.parts[2].url, "file:///nonexistent/missing.txt");
      assert.deepEqual(assistant.parts.map((p: { type: string }) => p.type), ["text", "tool"]);
      assert.equal(assistant.parts[0].text, answer);
      assert.equal(assistant.parts[1].state.output, toolOutput);
      assert.deepEqual(assistant.info.tokens, tokens);
      console.log("v1.19.6 export from restored database: 2 messages, 5 parts, attachment URLs, tool output and tokens verified");
    } else console.log("SKIP old-engine export: no independent v1 executable supplied");
    assert.deepEqual(await candidateFiles(), retained, "Rollback changed candidate database or sidecars");
    assert.equal(await sha256(backup), snapshotHash);
    console.log(`Restored snapshot ${snapshotHash}; wrong candidate and existing destination refused`);
  } finally {
    assert.equal(await sha256(source), before, "Original synthetic v1 database changed");
    assert.deepEqual(await fingerprints(sourceDir, ""), sourceFiles, "Original synthetic v1 files changed");
  }
  // Both engines are stopped. Keep just the qualified candidate DB family, not
  // the runtime's config or credentials. Never copy a running WAL database this way.
  const kept = await mkdtemp(join(temp, "jugglework-retained-candidate-"));
  try {
    const files = await fingerprints(runtime, "candidate.db");
    for (const [name] of files) {
      assert.ok(["candidate.db", "candidate.db-wal", "candidate.db-shm"].includes(name));
      await copyFile(join(runtime, name), join(kept, name), constants.COPYFILE_EXCL);
    }
    assert.deepEqual(await fingerprints(kept, ""), files);
    console.log(`Preserved stopped candidate at ${kept}: ${JSON.stringify(files)}`);
  } catch (cause) { await rm(kept, { recursive: true, force: true }); throw cause; }
  console.log(`OpenCode v${version}: real isolated migration, persisted session/history, SQLite integrity, and unchanged synthetic v1 source (SHA-256 ${before}) verified.`);
} finally {
  await rm(root, { recursive: true, force: true });
}
