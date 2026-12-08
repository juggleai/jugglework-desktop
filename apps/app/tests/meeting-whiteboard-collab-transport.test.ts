import { expect, test } from "bun:test";
import { createWhiteboardTransport, WhiteboardTransportError, type WhiteboardHttpResponse } from "../src/react-app/domains/meeting/whiteboard-collab/transport";

const view = (over: Record<string, unknown> = {}) => ({
  id: "b1", schemaVersion: 1, meetingId: "m1", status: "active", revision: 3, createdByUserId: "u1", ...over,
});
const page = (over: Record<string, unknown> = {}) => ({
  elements: [], revision: 3, throughRevision: 3, status: "active", hasMore: false, nextCursor: null, ...over,
});

function transportOf(handler: (path: string, init: { method: string; body?: string }) => WhiteboardHttpResponse) {
  const calls: { path: string; method: string; body?: string }[] = [];
  const transport = createWhiteboardTransport({
    sessionId: "s1",
    http: async (path, init) => { calls.push({ path, method: init.method, body: init.body }); return handler(path, init); },
  });
  return { transport, calls };
}

test("capabilities are off without an explicit schema version", async () => {
  const { transport } = transportOf(() => ({ status: 200, body: { enabled: true, schemaVersions: [2] } }));
  expect(await transport.capabilities("m1")).toEqual({ enabled: false, files: false });
});

test("503 disabled maps to a disabled capability, not an error", async () => {
  const { transport } = transportOf(() => ({ status: 503, body: { error: "meeting_collab_disabled" } }));
  expect(await transport.capabilities("m1")).toEqual({ enabled: false, files: false });
});

test("page forwards the opaque cursor verbatim and rejects hasMore without one", async () => {
  const good = transportOf(() => ({ status: 200, body: page({ hasMore: true, nextCursor: "eyJyIjoxfQ" }) }));
  const result = await good.transport.page("m1", "b1", 0, "abc_-123");
  expect(good.calls[0].path).toContain("cursor=abc_-123");
  expect(good.calls[0].path).toContain("after=0");
  expect(result.nextCursor).toBe("eyJyIjoxfQ");

  const bad = transportOf(() => ({ status: 200, body: page({ hasMore: true, nextCursor: null }) }));
  await expect(bad.transport.page("m1", "b1", 0, null)).rejects.toBeInstanceOf(WhiteboardTransportError);
});

test("list drops foreign or closed boards", async () => {
  const { transport } = transportOf(() => ({
    status: 200,
    body: { whiteboards: [view(), view({ id: "other", meetingId: "m2" }), view({ id: "b3", status: "closed" })] },
  }));
  expect((await transport.list("m1")).map(b => b.id)).toEqual(["b1"]);
});

test("create sends sessionId and requestId and checks the meeting", async () => {
  const { transport, calls } = transportOf(() => ({ status: 200, body: view() }));
  await transport.create("m1", { requestId: "r1" });
  expect(JSON.parse(calls[0].body!)).toEqual({ sessionId: "s1", requestId: "r1" });
});

test("write returns only slim rejections", async () => {
  const { transport } = transportOf(() => ({
    status: 200, body: { revision: 4, accepted: ["a"], rejected: [{ id: "b", version: 2, versionNonce: 5 }] },
  }));
  const result = await transport.write("m1", "b1", { requestId: "r1", baseRevision: 3, elements: [{ id: "a" }] });
  expect(result.rejected[0]).toEqual({ id: "b", version: 2, versionNonce: 5 });
});

test("presentation control sends the observed epoch and reads the authoritative state", async () => {
  const presentation = { state: "idle", epoch: 4, startedByUserId: null };
  const { transport, calls } = transportOf(() => ({ status: 200, body: view({ presentation }) }));
  const result = await transport.present("m1", "b1", "stop", 4);
  expect(calls[0]).toEqual({ path: "/m1/whiteboards/b1/presentation", method: "POST", body: JSON.stringify({ sessionId: "s1", action: "stop", epoch: 4 }) });
  expect(result.presentation).toEqual(presentation);
});

test("server error codes surface unchanged", async () => {
  const { transport } = transportOf(() => ({ status: 410, body: { error: "whiteboard_closed" } }));
  await expect(transport.get("m1", "b1")).rejects.toMatchObject({ status: 410, code: "whiteboard_closed" });
});

test("a network failure is an unknown outcome, not a rejection", async () => {
  const transport = createWhiteboardTransport({ sessionId: "s1", http: async () => { throw new Error("net"); } });
  await expect(transport.write("m1", "b1", { requestId: "r1", baseRevision: 0, elements: [] }))
    .rejects.toMatchObject({ status: 0, code: "unknown_outcome" });
});

test("dispose stops every later request", async () => {
  const { transport } = transportOf(() => ({ status: 200, body: view() }));
  transport.dispose();
  await expect(transport.get("m1", "b1")).rejects.toMatchObject({ code: "disposed" });
});
