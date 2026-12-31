import assert from "node:assert/strict";
import { Server } from "node:http";
import { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";
import test from "node:test";
import { startV2TestCloudRelay } from "./v2-test-cloud-relay.mjs";

test("the relay snapshots credentials per request and routes the next turn to the new model", async t => {
  let server;
  // Exercise the real handler without binding a port or contacting a Cloud gateway.
  t.mock.method(Server.prototype, "listen", function (_port, _host, ready) {
    server = this;
    this.address = () => ({ port: 12345 });
    this.close = callback => callback();
    ready();
    return this;
  });
  const target = suffix => ({
    baseUrl: "https://fixture.invalid/jwork/api/gateway/v1/lpr_" + suffix,
    apiKey: "jwgw_" + suffix.repeat(43),
    modelId: "model-" + suffix,
  });
  const calls = [];
  const relay = await startV2TestCloudRelay({ connection: target("a"), fetchImpl: async (url, init) => {
    calls.push([url, init.headers.Authorization, JSON.parse(init.body).model]);
    return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  } });
  t.after(() => relay.close());
  function request() {
    const req = Readable.from([Buffer.from(JSON.stringify({
      model: "text", stream: true, messages: [{ role: "user", content: "hello" }],
    }))]);
    req.method = "POST";
    req.url = "/v1/chat/completions";
    req.headers = { authorization: "Bearer " + relay.token, "content-type": "application/json" };
    const res = new Writable({ write(_chunk, _encoding, done) { done(); } });
    res.writeHead = status => { res.statusCode = status; };
    server.emit("request", req, res);
    return finished(res).then(() => assert.equal(res.statusCode, 200));
  }
  const first = request();
  relay.select(target("b"));
  assert.throws(() => relay.select({ ...target("c"), apiKey: "" }));
  await first;
  await request();
  assert.deepEqual(calls, ["a", "b"].map(target).map(({ baseUrl, apiKey, modelId }) =>
    [baseUrl + "/chat/completions", "Bearer " + apiKey, modelId]));
});
