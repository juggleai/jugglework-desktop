import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { normalizeBlueprintSessionTemplates } from "../src/blueprint-sessions.js";
import { prepareOpencodeV2BlueprintImport, type V2BlueprintRequest } from "../src/opencode-v2-blueprint.js";
import { projectOpencodeV2HistoryMessage } from "../src/opencode-v2-history-projection.js";

// bun --no-env-file --no-install apps/server/script/probe-opencode-v2-blueprint.ts /absolute/v2/opencode
const version = "2.5.0";
const executableSha256 = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
const args = process.argv.slice(2);
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 and sandbox-exec");
assert.ok(args.length === 1 && isAbsolute(args[0]!), "Pass the absolute path to the pinned candidate");
const bin = await realpath(args[0]!);
const hash = createHash("sha256");
for await (const chunk of createReadStream(bin)) hash.update(chunk);
assert.equal(hash.digest("hex"), executableSha256, "Unexpected candidate executable SHA-256");
const temp = await realpath(tmpdir());
assert.ok(temp === "/private/tmp" || temp.startsWith("/private/var/folders/"), "TMPDIR must be a macOS temporary directory");
const runtime = await mkdtemp(join(temp, "jugglework-opencode-v2-blueprint-"));
const workspace = join(runtime, "workspace");

async function withEngine<T>(run: (request: V2BlueprintRequest) => Promise<T>): Promise<T> {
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
      OPENCODE_DB: join(runtime, "candidate.db"), OPENCODE_PASSWORD: password,
      OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_FILEWATCHER: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: runtime,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let failure: Error | undefined;
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.on("error", (error) => { failure = error; });
  child.stdin.on("error", (error) => { failure ??= error; });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout = (stdout + chunk).slice(-8192); });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr = (stderr + chunk).slice(-8192); });
  try {
    let base: string | undefined;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !base) {
      if (failure) throw failure;
      assert.ok(child.exitCode === null && child.signalCode === null, `Candidate stopped (${child.exitCode ?? child.signalCode})`);
      base = stdout.match(/^\{"url":"(http:\/\/127\.0\.0\.1:\d+)"\}\r?$/m)?.[1];
      if (!base) await Bun.sleep(50);
    }
    assert.ok(base, "Timed out waiting for isolated engine");
    const unauthenticated = await fetch(`${base}/api/info`, { redirect: "error", proxy: "", signal: AbortSignal.timeout(5000) });
    assert.equal(unauthenticated.status, 401);
    await unauthenticated.body?.cancel();
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const request: V2BlueprintRequest = (route, init) => fetch(`${base}${route}`, {
      method: init.method,
      headers: { authorization, ...(init.method === "POST" ? { "content-type": "application/json" } : {}) },
      body: init.method === "POST" ? init.body : undefined,
      redirect: "error", proxy: "", signal: AbortSignal.timeout(5000), keepalive: false,
    });
    const info = await request("/api/info", { method: "GET" });
    assert.equal(info.status, 200);
    const identity = await info.json();
    assert.equal(identity.version, version);
    assert.equal(identity.pid, child.pid);
    return await run(request);
  } catch (cause) {
    throw new Error(`Isolated candidate probe failed: ${stderr}`, { cause });
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    try { await closed; } finally { clearTimeout(timer); }
  }
}

async function read(request: V2BlueprintRequest, path: string) {
  const response = await request(path, { method: "GET" });
  assert.equal(response.status, 200, `GET ${path}`);
  return (await response.json()).data;
}

const starters = normalizeBlueprintSessionTemplates({ blueprint: { sessions: [
  { id: "welcome", title: "合成欢迎", openOnFirstLoad: true, messages: [{ role: "assistant", text: " 欢迎 🌱\n开始吧 " }] },
  { id: "playbook", title: "合成示例", messages: [
    { role: "assistant", text: "先看说明" }, { role: "user", text: "第一步\n第二步" }, { role: "assistant", text: "收到" },
  ] },
  { id: "title-only", title: "合成空会话" },
] } });
const starterCreatedAt = 1_750_000_000_000;

type Attempt = ReturnType<typeof prepareOpencodeV2BlueprintImport>;
async function checkVisibleTranscript(request: V2BlueprintRequest, attempt: Attempt, template: typeof starters[number]) {
  const sessionPath = `/api/session/${attempt.sessionId}`;
  const messages: unknown[] = await read(request, `${sessionPath}/message?order=asc`);
  const projected = messages.map((row) => projectOpencodeV2HistoryMessage(attempt.sessionId, row));
  assert.deepEqual(projected.map(({ issues }) => issues), template.messages.map(() => []));
  assert.deepEqual(projected.map(({ message }) => {
    assert.ok(message);
    assert.equal(message.parts.length, 1);
    assert.equal(message.parts[0]?.type, "text");
    return { role: message.info.role, text: message.parts[0]?.text };
  }), template.messages);
  assert.deepEqual(await read(request, `${sessionPath}/inbox`), []);
  return messages;
}

try {
  for (const dir of [workspace, join(runtime, "home"), join(runtime, "run"), join(runtime, "tmp")]) await mkdir(dir, { mode: 0o700 });
  const verified = await withEngine(async (request) => {
    // Establish project identity from a host-created, empty session on this private engine.
    const created = await request("/api/session", { method: "POST", body: JSON.stringify({ title: "Synthetic shape anchor" }) });
    assert.equal(created.status, 200);
    const { data: { id } } = await created.json();
    assert.match(id, /^ses_[a-zA-Z0-9]+$/);
    const anchor = await read(request, `/api/session/${id}`);
    assert.equal(anchor.id, id);
    assert.equal(anchor.location.directory, workspace);
    assert.equal(anchor.parentID, undefined);
    const exported = await read(request, `/api/experimental/session/${id}/export`);
    assert.deepEqual(exported.info, anchor);
    assert.deepEqual(exported.messages, []);
    const trustedWorkspace = { projectID: anchor.projectID, directory: workspace };
    const prepare = (template: typeof starters[number]) => prepareOpencodeV2BlueprintImport({
      template, workspace: trustedWorkspace, now: starterCreatedAt,
    });

    const saved = [];
    for (const template of starters) {
      const attempt = prepare(template);
      assert.equal(attempt.openOnFirstLoad, template.openOnFirstLoad);
      assert.deepEqual(await attempt.submit(request), { status: "confirmed", sessionId: attempt.sessionId, templateId: template.id });
      const snapshot = await read(request, `/api/experimental/session/${attempt.sessionId}/export`);
      assert.notEqual(snapshot.info.time.updated, starterCreatedAt + template.messages.length);
      assert.deepEqual(await checkVisibleTranscript(request, attempt, template), snapshot.messages);
      saved.push({ attempt, template, messages: snapshot.messages });
    }
    console.log("Confirmed 3 starters via receipt, session detail and export: assistant-only, assistant/user/assistant, title-only; history text and empty inboxes verified.");

    const lost = prepare(starters[1]!);
    let posts = 0;
    let lostStatus: number | undefined;
    const dropReceipt: V2BlueprintRequest = async (path, init) => {
      const response = await request(path, init);
      if (init.method === "POST") {
        posts++;
        lostStatus = response.status;
        await response.text();
        throw new Error("Synthetic lost response after real import");
      }
      return response;
    };
    assert.deepEqual(await lost.submit(dropReceipt), { status: "unknown", reason: "receipt_unconfirmed" });
    assert.equal(lostStatus, 200);
    assert.equal(await lost.inspect(dropReceipt), "matching_snapshot");
    assert.deepEqual(await lost.submit(dropReceipt), { status: "not_sent", reason: "attempt_consumed" });
    assert.equal(posts, 1);

    const collision = prepare(starters[0]!);
    let competingStatus: number | undefined;
    const competingWriter: V2BlueprintRequest = async (path, init) => {
      if (init.method === "POST") {
        // Deliberately inject a distinct writer after the absence check. This is
        // a collision test, not retry logic in the import adapter.
        const competitor = await request(path, init);
        competingStatus = competitor.status;
        await competitor.text();
      }
      return request(path, init);
    };
    assert.deepEqual(await collision.submit(competingWriter), { status: "conflict" });
    assert.equal(competingStatus, 200);
    assert.equal(await collision.inspect(request), "matching_snapshot");
    assert.deepEqual(await collision.submit(request), { status: "not_sent", reason: "attempt_consumed" });
    assert.deepEqual(await read(request, "/api/session/active"), {});
    console.log("Lost receipt stays unknown after matching read-only inspection (1 POST); real 409 with an identical snapshot stays a conflict.");
    return saved;
  });
  await withEngine(async (request) => {
    const readOnly: V2BlueprintRequest = (path, init) => {
      assert.equal(init.method, "GET");
      return request(path, init);
    };
    for (const { attempt, template, messages } of verified) {
      assert.equal(await attempt.inspect(readOnly), "matching_snapshot");
      assert.deepEqual(await checkVisibleTranscript(readOnly, attempt, template), messages);
    }
    assert.deepEqual(await read(readOnly, "/api/session/active"), {});
  });
  console.log(`Pinned OpenCode v${version} (${executableSha256}): restart/read-only transcript equality verified in a no-outbound-network sandbox.`);
} finally {
  await rm(runtime, { recursive: true, force: true });
}
