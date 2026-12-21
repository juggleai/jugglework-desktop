import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { bindCodeReviewPluginTransport } from "./codeReviewPluginTransport.mjs";

function setup(dispatch) {
  const entryUrl = "https://fixture.desktop-plugin.invalid/index.html";
  const contents = new EventEmitter();
  const handlers = new Map();
  const frame = { url: entryUrl, isDestroyed: () => false };
  Object.assign(contents, {
    ipc: { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => handlers.delete(name) },
    mainFrame: frame, isDestroyed: () => false,
  });
  const close = bindCodeReviewPluginTransport({ contents, entryUrl, dispatch });
  const [invoke] = handlers.values();
  return { close, invoke, handlers, contents, event: { sender: contents, senderFrame: frame } };
}

test("only the installed workbench's main frame can call the scoped transport", async () => {
  let calls = 0;
  const { event, invoke, close } = setup(async request => { calls++; return request.method; });
  const request = JSON.stringify({ method: "inbox" });
  await assert.rejects(invoke({ ...event, sender: {} }, request), /CONTEXT_REVOKED/);
  await assert.rejects(invoke({ ...event, senderFrame: { ...event.senderFrame } }, request), /CONTEXT_REVOKED/);
  await assert.rejects(invoke(event, "x".repeat(641 * 1024)), /REQUEST_REJECTED/);
  assert.equal(await invoke(event, request), "inbox");
  assert.equal(calls, 1);
  close();
});

test("renderer exit revokes the transport and suppresses in-flight responses", async () => {
  /** @type {{ finish?: (value: string) => void, signal?: AbortSignal }} */
  const pending = {};
  const { event, contents, handlers, invoke } = setup(async (_request, context) => {
    pending.signal = context.signal;
    return new Promise(resolve => { pending.finish = resolve; });
  });
  const response = invoke(event, '{"method":"inbox"}');
  contents.emit("render-process-gone");
  const { signal, finish } = pending;
  assert.ok(signal);
  assert.ok(finish);
  assert.equal(signal.aborted, true);
  assert.equal(handlers.size, 0);
  finish("stale data");
  await assert.rejects(response, /CONTEXT_REVOKED/);
});
