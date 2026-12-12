import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const servicePath = fileURLToPath(new URL("./service.mjs", import.meta.url));

async function workspace() {
  return mkdtemp(path.join(tmpdir(), "jugglegame-service-"));
}

/** Wraps the child as a line-oriented request/response client. */
function connect(root) {
  const child = spawn(process.execPath, [servicePath, root], { stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map();
  let buffer = "";
  const closed = new Promise(resolve => child.on("exit", code => resolve(code)));
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  return {
    send(id, input) {
      return new Promise(resolve => {
        waiting.set(id, resolve);
        child.stdin.write(JSON.stringify({ id, input }) + "\n");
      });
    },
    close() {
      child.stdin.end();
      return closed;
    },
  };
}

test("the stdio transport answers one line per request and reports codes", async () => {
  const root = await workspace();
  const client = connect(root);
  try {
    const listed = await client.send("one", { kind: "list" });
    assert.equal(listed.id, "one");
    assert.deepEqual(listed.result.projects, []);
    assert.equal(listed.result.legacyDirectory, false);

    const templates = await client.send("two", { kind: "templates" });
    assert.equal(templates.result.templates.length, 4);

    const created = await client.send("three", { kind: "create", brief: "做一个接苹果的小游戏" });
    assert.equal(created.result.project.status, "draft");
    assert.equal(created.result.project.brief, "做一个接苹果的小游戏");

    // Order is preserved inside one queue, so "four" sees the project "three" made.
    const reread = await client.send("four", { kind: "list" });
    assert.equal(reread.result.projects.length, 1);

    const failed = await client.send("five", { kind: "write", id: created.result.project.id, revision: "stale", files: [{ name: "a.js", content: "x" }] });
    assert.equal(failed.code, "GAME_REVISION_CONFLICT");
    assert.match(failed.error, /重新打开/);

    const unknown = await client.send("six", { kind: "publish" });
    assert.equal(unknown.code, "GAME_UNKNOWN_ACTION");
  } finally {
    assert.equal(await client.close(), 0, "the process exits after stdin closes");
    await rm(root, { recursive: true, force: true });
  }
});

test("the stdio transport ignores malformed lines instead of dying", async () => {
  const root = await workspace();
  const child = spawn(process.execPath, [servicePath, root], { stdio: ["pipe", "pipe", "pipe"] });
  const chunks = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => chunks.push(chunk));
  const exited = new Promise(resolve => child.on("exit", code => resolve(code)));
  child.stdin.write("not json\n");
  child.stdin.write("\n");
  child.stdin.write(JSON.stringify({ id: "ok", input: { kind: "list" } }) + "\n");
  child.stdin.end();
  assert.equal(await exited, 0);
  const lines = chunks.join("").split("\n").filter(Boolean);
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).id, "ok");
  await rm(root, { recursive: true, force: true });
});
