import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { registerV2MainWindowSessionIpc } from "./v2-main-window-session-ipc.mjs";
import { v2MainWindowBind, v2MainWindowRevoked } from "./v2-main-window-channels.mjs";

test("the main-window session bridge checks frame, document, operation and lease before dispatch", async () => {
  const rendererUrl = "file:///fixture/index.html";
  const events = [];
  const frame = { url: rendererUrl + "#/session", send: channel => events.push(channel) };
  const webContents = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false });
  const controller = new AbortController();
  const response = /** @type {PromiseConstructor & {withResolvers(): {promise: Promise<unknown>, resolve(value: unknown): void}}} */ (Promise).withResolvers();
  const calls = [];
  /** @type {((event: object, operation: string, args: unknown[]) => Promise<unknown>) | undefined} */
  let invoke;
  let removed = false;
  const ipcMain = Object.assign(new EventEmitter(), {
    handle(name, fn) { assert.equal(name, "jugglework:v2-main-window:session"); invoke = fn; },
    removeHandler() { removed = true; },
  });
  const binding = registerV2MainWindowSessionIpc({ rendererUrl, webContents, runtime: {
    workspaceId: "v2-main-window", version: "2.5.0", signal: controller.signal,
    getSessionSnapshot: id => { calls.push(id); return response.promise; },
  }, ipcMain, activate: undefined });
  assert.ok(invoke);
  const event = { sender: webContents, senderFrame: frame };
  await assert.rejects(invoke(event, "getSessionSnapshot", ["ses_fixture"]), /denied/);
  const other = { ...event, senderFrame: { url: frame.url }, returnValue: undefined };
  ipcMain.emit(v2MainWindowBind, other);
  assert.equal(other.returnValue, false);
  ipcMain.emit(v2MainWindowBind, event);
  assert.equal(event.returnValue, true);
  assert.equal(binding.isBound(), true);
  await assert.rejects(invoke({ ...event, senderFrame: { url: frame.url } }, "getSessionSnapshot", ["ses_fixture"]), /denied/);
  await assert.rejects(invoke(event, "close", []), /denied/);
  await assert.rejects(invoke(event, "getSessionSnapshot", [{}]), /denied/);
  frame.url = "file:///fixture/other.html";
  await assert.rejects(invoke(event, "getSessionSnapshot", ["ses_fixture"]), /denied/);
  frame.url = rendererUrl;
  assert.deepEqual(calls, []);
  const pending = invoke(event, "getSessionSnapshot", ["ses_fixture"]);
  assert.deepEqual(calls, ["ses_fixture"]);
  controller.abort();
  response.resolve({ status: 200, body: {} });
  await assert.rejects(pending, /revoked/);
  assert.ok(removed);
  assert.equal(binding.isBound(), false);
  assert.deepEqual(events, [v2MainWindowRevoked]);
});
