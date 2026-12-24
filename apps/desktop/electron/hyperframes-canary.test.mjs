import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { canaryReadinessChannel, canarySessionChannel, readHyperframesCanaryConfig,
  referenceSha256, registerHyperframesCanary } from "./hyperframes-canary.mjs";
import { devReferenceBase64 } from "../scripts/hyperframes-dev-reference.mjs";

const scope = { workspaceId: "test-workspace", sessionId: "test-session" };
const appUrl = "file:///test/app-dist/index.html";
const setupEnv = (userData, referencePath = path.join(userData, "reference.mp4")) => ({
  JUGGLEWORK_ELECTRON_USERDATA: userData,
  JUGGLEWORK_HYPERFRAMES_CANARY: "1",
  JUGGLEWORK_HYPERFRAMES_CANARY_WORKSPACE_ID: scope.workspaceId,
  JUGGLEWORK_HYPERFRAMES_CANARY_SESSION_ID: scope.sessionId,
  JUGGLEWORK_HYPERFRAMES_CANARY_REFERENCE_MP4: referencePath,
});

/** @param {ReturnType<typeof readHyperframesCanaryConfig>} config
 * @param {(...args: any[]) => any} showSaveDialog */
function harness(config, showSaveDialog = () => assert.fail("unexpected save dialog")) {
  let intercept, serve;
  const senderFrame = { url: `${appUrl}#/session` };
  const sender = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, mainFrame: senderFrame,
    session: { protocol: { handle: (_scheme, handler) => { serve = handler; } },
      webRequest: { onBeforeRequest: (_filter, handler) => { intercept = handler; } } },
  });
  const owner = { isDestroyed: () => false, webContents: sender };
  const event = { sender, senderFrame };
  const handlers = new Map();
  registerHyperframesCanary({ config, appUrl, getOwner: () => owner,
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, showSaveDialog }).attach(owner);
  return {
    event,
    readiness: (from = event) => handlers.get(canaryReadinessChannel)(from),
    invoke: (args, from = /** @type {{sender: unknown, senderFrame: {url: string}}} */ (event)) => handlers.get(canarySessionChannel)(from, { ...scope, ...args }),
    permits: (url, changes = {}) => {
      let allowed;
      intercept({ webContents: sender, frame: senderFrame, resourceType: "media", method: "GET", url, ...changes },
        reply => { allowed = !reply.cancel; });
      return allowed;
    },
    serve: (url, range) => serve(new Request(url, { headers: range ? { range } : {} })),
    reload: () => sender.emit("did-start-navigation", {}, senderFrame.url, false, true),
  };
}

test("packaged test launch requires explicit fixed scope, isolated profile, and bundled entry", () => {
  const userData = path.join(os.tmpdir(), "hyperframes-canary-unit");
  const env = setupEnv(userData);
  const config = changes => readHyperframesCanaryConfig({ env, userData, isPackaged: true, ...changes });
  assert.ok(config());
  assert.equal(config({ isPackaged: false }), null);
  assert.equal(config({ env: {} }), null);
  assert.equal(config({ userData: os.tmpdir() }), null);
  assert.equal(config({ env: { ...env, ELECTRON_START_URL: "https://example.org/" } }), null);
  assert.equal(config({ env: { ...env, JUGGLEWORK_HYPERFRAMES_CANARY_SESSION_ID: "../wrong" } }), null);
  assert.equal(config({ env: { ...env, JUGGLEWORK_HYPERFRAMES_CANARY_SAVE_PATH: env.JUGGLEWORK_HYPERFRAMES_CANARY_REFERENCE_MP4 } }), null);
});

test("development opt-in accepts only the designated local Vite document and requires CDP off", () => {
  const userData = path.join(os.tmpdir(), "hyperframes-canary-unit");
  const env = {
    ...setupEnv(userData), JUGGLEWORK_HYPERFRAMES_CANARY: undefined,
    JUGGLEWORK_HYPERFRAMES_DEV_CANARY: "1", JUGGLEWORK_DEV_MODE: "1",
    JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: "0", JUGGLEWORK_ELECTRON_START_URL: "http://localhost:5173",
  };
  const config = changes => readHyperframesCanaryConfig({ env: { ...env, ...changes }, userData, isPackaged: false });
  assert.equal(config({})?.devAppUrl, "http://localhost:5173/");
  assert.equal(config({ JUGGLEWORK_ELECTRON_START_URL: "http://127.0.0.1:5174/" })?.devAppUrl, "http://127.0.0.1:5174/");
  for (const url of ["https://localhost:5173", "http://example.org:5173", "http://localhost:5173/other", "http://localhost:5173/?other", "http://user@localhost:5173", "http://localhost:5173/#/session"]) {
    assert.equal(config({ JUGGLEWORK_ELECTRON_START_URL: url }), null);
  }
  assert.equal(config({ JUGGLEWORK_HYPERFRAMES_DEV_CANARY: undefined }), null);
  assert.equal(config({ JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: "9823" }), null);
  assert.equal(readHyperframesCanaryConfig({ env, userData, isPackaged: true }), null);
});

test("default dev sample follows the current session, restores per-session state and saves the same bytes", async t => {
  const userData = await mkdtemp(path.join(os.tmpdir(), "jugglework-dev-"));
  t.after(() => rm(userData, { recursive: true, force: true }));
  const env = { JUGGLEWORK_DEV_MODE: "1", JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: "0",
    JUGGLEWORK_ELECTRON_START_URL: "http://localhost:5173/", JUGGLEWORK_HYPERFRAMES_DEV_REFERENCE: devReferenceBase64 };
  const read = (isPackaged = false) => readHyperframesCanaryConfig({ env, isPackaged, userData });
  const config = read();
  assert.ok(config);
  assert.equal(read(true), null);
  const output = path.join(userData, "confirmed.mp4");
  const h = harness(config, async () => output);
  const route = ({ workspaceId, sessionId }) => `${appUrl}#/workspace/${workspaceId}/session/${sessionId}`;
  assert.deepEqual(await h.readiness(), { ready: false });
  h.event.senderFrame.url = route(scope);
  assert.deepEqual(await h.readiness(), { ready: true, mode: "local-dev-canary", ...scope, sha256: referenceSha256, projectType: null });
  await assert.rejects(h.invoke({ action: "restore" }), /RESTORE_FAILED/);
  assert.deepEqual(await h.invoke({ action: "create" }), { projectType: "hyperframes" });
  assert.equal((await h.readiness()).projectType, "hyperframes");
  const a = await h.invoke({ action: "restore" });
  const save = { action: "save", proofId: a.proofId, sha256: a.sha256 };
  h.serve(a.previewUrl);
  const other = { ...scope, sessionId: "session-b" };
  h.event.senderFrame.url = route(other);
  assert.equal(h.permits(a.previewUrl), false);
  await assert.rejects(h.invoke(save), /SCOPE_DENIED/);
  await assert.rejects(h.invoke({ ...other, ...save }), /PREVIEW_PROOF_REQUIRED/);
  assert.equal((await h.readiness()).projectType, null);
  await h.invoke({ ...other, action: "create" });
  const b = await h.invoke({ ...other, action: "restore" });
  assert.notEqual(b.projectId, a.projectId);
  h.event.senderFrame.url = route(scope);
  await h.invoke({ action: "create" });
  const reopened = await h.invoke({ action: "restore" });
  assert.equal(reopened.projectId, a.projectId);
  assert.equal(reopened.revision, a.revision);
  assert.notEqual(reopened.proofId, a.proofId);
  await assert.rejects(h.invoke(save), /PREVIEW_PROOF_REQUIRED/);
  h.serve(reopened.previewUrl);
  assert.deepEqual(await h.invoke({ ...save, proofId: reopened.proofId }), { saved: true, sha256: referenceSha256 });
  assert.deepEqual(await readFile(output), Buffer.from(devReferenceBase64, "base64"));
});

test("rejects wrong sender, top-level document, scope, path fields and unverified reference", async t => {
  const userData = await mkdtemp(path.join(os.tmpdir(), "hyperframes-canary-"));
  t.after(() => rm(userData, { recursive: true, force: true }));
  const env = setupEnv(userData);
  await writeFile(env.JUGGLEWORK_HYPERFRAMES_CANARY_REFERENCE_MP4, Buffer.alloc(7481));
  const h = harness(readHyperframesCanaryConfig({ env, userData, isPackaged: true }));
  const restore = { action: "restore" };
  await assert.rejects(h.invoke(restore, { ...h.event, sender: {} }), /SENDER_DENIED/);
  await assert.rejects(h.invoke(restore, { ...h.event, senderFrame: { url: appUrl } }), /SENDER_DENIED/);
  h.event.senderFrame.url = `${appUrl}?different=1`;
  await assert.rejects(h.readiness(), /SENDER_DENIED/);
  h.event.senderFrame.url = appUrl;
  await assert.rejects(h.invoke({ ...restore, workspaceId: "different" }), /SCOPE_DENIED/);
  await assert.rejects(h.invoke({ ...restore, sessionId: "different" }), /SCOPE_DENIED/);
  await assert.rejects(h.invoke({ ...restore, filePath: "/tmp/some.mp4" }), /SCOPE_DENIED/);
  assert.deepEqual(await h.readiness(), { ready: false });
  await assert.rejects(h.invoke(restore), /RESTORE_FAILED/);
});

const reference = process.env.JUGGLEWORK_HYPERFRAMES_CANARY_REFERENCE_MP4;
test("verified preview ranges gate byte-identical save and project survives restart", { skip: !reference }, async t => {
  const userData = await mkdtemp(path.join(os.tmpdir(), "hyperframes-canary-"));
  t.after(() => rm(userData, { recursive: true, force: true }));
  const target = path.join(userData, "saved.mp4");
  const env = { ...setupEnv(userData, reference), JUGGLEWORK_HYPERFRAMES_CANARY_SAVE_PATH: target };
  const config = readHyperframesCanaryConfig({ env, userData, isPackaged: true });
  const h = harness(config);
  assert.deepEqual(await h.readiness(), { ready: true, mode: "local-packaged-canary", ...scope, sha256: referenceSha256 });
  const restore = { action: "restore" };
  const first = await h.invoke(restore);
  assert.match(first.projectId, /^hyperframes-canary-/);
  const save = { action: "save", proofId: first.proofId, sha256: first.sha256 };
  await assert.rejects(h.invoke(save), /PREVIEW_PROOF_REQUIRED/);
  assert.equal(h.permits(first.previewUrl), true);
  assert.equal(h.permits(first.previewUrl, { webContents: {} }), false);
  assert.equal(h.permits(first.previewUrl, { frame: {} }), false);
  assert.equal(h.permits(first.previewUrl, { resourceType: "mainFrame" }), false);
  assert.equal(h.permits(`${first.previewUrl}?extra=1`), false);
  assert.equal(h.serve(first.previewUrl, "bytes=7481-").status, 416);
  const partial = h.serve(first.previewUrl, "bytes=0-19");
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), "bytes 0-19/7481");
  await assert.rejects(h.invoke(save), /PREVIEW_PROOF_REQUIRED/);
  h.serve(first.previewUrl, "bytes=20-");
  await assert.rejects(h.invoke({ ...save, sha256: "0".repeat(64) }), /PREVIEW_PROOF_REQUIRED/);
  assert.deepEqual(await h.invoke(save), { saved: true, sha256: referenceSha256 });
  assert.deepEqual(await readFile(target), await readFile(reference));
  h.reload();
  assert.equal(h.permits(first.previewUrl), false);
  await assert.rejects(h.invoke(save), /PREVIEW_PROOF_REQUIRED/);
  const restarted = harness({ ...config, savePath: undefined }, async () => undefined);
  const second = await restarted.invoke(restore);
  assert.equal(second.projectId, first.projectId);
  assert.equal(second.revision, first.revision);
  assert.notEqual(second.proofId, first.proofId);
  restarted.serve(second.previewUrl);
  assert.deepEqual(await restarted.invoke({ ...save, proofId: second.proofId }), { saved: false });
});
