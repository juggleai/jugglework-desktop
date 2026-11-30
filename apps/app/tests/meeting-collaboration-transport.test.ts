import { expect, mock, test } from "bun:test";
import type { AnnotationEvent, AnnotationSourceKey } from "@jugglework/types/meeting-annotation";
import {
  AnnotationTransportError, createAnnotationTransport, type AnnotationHttp, type AnnotationHttpResponse,
} from "../src/react-app/domains/meeting/collaboration/transport";

const key: AnnotationSourceKey = { schemaVersion: 1, meetingId: "m 1", sourceId: "src1", sourceEpoch: "ep/1" };
const SESSION = "sess-a";

function recordingHttp(responses: AnnotationHttpResponse[]) {
  const calls: Array<{ path: string; method: string; body?: unknown; signal?: AbortSignal }> = [];
  const http: AnnotationHttp = async (path, init) => {
    calls.push({ path, method: init.method, body: init.body === undefined ? undefined : JSON.parse(init.body), signal: init.signal });
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return next;
  };
  return { http, calls };
}
const ok = (body: unknown): AnnotationHttpResponse => ({ status: 200, body });
const authored = { id: "a", type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0, 0, 1, 1], authorUserId: "ua", authorSessionId: SESSION, createdRevision: 1 };
const event = (revision: number): AnnotationEvent =>
  ({ ...key, revision, actorUserId: "ua", actorSessionId: SESSION, opId: `op-${revision}`, payload: { type: "clear" } });
const snapshotBody = {
  ...key, revision: 1, permissionVersion: 1, participantsAllowed: false, status: "active", clearRevision: 0,
  presentedRevision: 0, ownerUserId: "ua", ownerSessionId: SESSION, kind: "window", width: 800, height: 600,
  elements: [authored], myUndo: [], myActorSeq: 0,
};

test("requests encode path segments and always carry the participant session", async () => {
  const { http, calls } = recordingHttp([ok(snapshotBody), ok({ events: [], throughRevision: 1, hasMore: false }), { status: 204, body: undefined }]);
  const transport = createAnnotationTransport({ http, sessionId: SESSION });
  await transport.snapshot(key);
  await transport.events(key, 1);
  await transport.renewLease(key);
  expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
    "GET /m%201/annotation-sources/src1/ep%2F1/snapshot?sessionId=sess-a",
    "GET /m%201/annotation-sources/src1/ep%2F1/events?after=1&sessionId=sess-a",
    "POST /m%201/annotation-sources/src1/ep%2F1/lease",
  ]);
  expect(calls[2].body).toEqual({ sessionId: SESSION });
});

test("submit validates the request locally and sends the session id", async () => {
  const { http, calls } = recordingHttp([ok(event(2))]);
  const transport = createAnnotationTransport({ http, sessionId: SESSION });
  const result = await transport.submit(key, { opId: "op-2", actorSeq: 1, permissionVersion: 1, operation: { type: "clear" } });
  expect(result.revision).toBe(2);
  expect(calls[0].body).toEqual({ sessionId: SESSION, opId: "op-2", actorSeq: 1, permissionVersion: 1, operation: { type: "clear" } });
  // An invalid request never reaches the network.
  await expect(transport.submit(key, { opId: "", actorSeq: 1, permissionVersion: 1, operation: { type: "clear" } }))
    .rejects.toMatchObject({ code: "invalid_request", status: 0 });
  expect(calls.length).toBe(1);
});

test("capabilities report enabled only for an explicit server opt-in on schema version 1", async () => {
  const caps = (body: unknown) => {
    const { http, calls } = recordingHttp([ok(body)]);
    return { calls, run: createAnnotationTransport({ http, sessionId: SESSION }).capabilities("m 1") };
  };
  const enabled = caps({ enabled: true, schemaVersions: [1], leaseTtlMs: 15000, pollIntervalMs: 2000, limits: { pointsPerStroke: 256 } });
  expect(await enabled.run).toEqual({ enabled: true, leaseTtlMs: 15000 });
  expect(enabled.calls[0].path).toBe("/m%201/annotation-capabilities");
  for (const body of [
    { enabled: false, schemaVersions: [1], leaseTtlMs: 15000 },
    { enabled: true, schemaVersions: [2], leaseTtlMs: 15000 },
    { enabled: "true", schemaVersions: [1], leaseTtlMs: 15000 },
    { enabled: true, schemaVersions: [1], leaseTtlMs: 0 },
    { enabled: true },
    null,
  ]) expect(await caps(body).run).toEqual({ enabled: false, leaseTtlMs: 0 });
  // 503 meeting_collab_disabled means "off", not an error to surface.
  const { http } = recordingHttp([{ status: 503, body: { error: "meeting_collab_disabled" } }]);
  expect(await createAnnotationTransport({ http, sessionId: SESSION }).capabilities("m1")).toEqual({ enabled: false, leaseTtlMs: 0 });
});

test("createSource posts the source description and validates the returned snapshot", async () => {
  const { http, calls } = recordingHttp([ok(snapshotBody), ok({ ...snapshotBody, sourceId: "other" })]);
  const transport = createAnnotationTransport({ http, sessionId: SESSION });
  const input = { sourceId: "src1", requestId: "req-1", kind: "window" as const, width: 800, height: 600 };
  const created = await transport.createSource("m 1", input);
  expect(created.sourceEpoch).toBe("ep/1");
  expect(calls[0]).toMatchObject({ method: "POST", path: "/m%201/annotation-sources", body: { sessionId: SESSION, ...input } });
  await expect(transport.createSource("m 1", input)).rejects.toMatchObject({ code: "invalid_response" });
  await expect(transport.createSource("m 1", { ...input, sourceId: "a/b" })).rejects.toMatchObject({ code: "invalid_request" });
  expect(calls.length).toBe(2);
});

test("createSource rejects a source owned by another session or of another kind", async () => {
  const input = { sourceId: "src1", requestId: "req-1", kind: "window" as const, width: 800, height: 600 };
  for (const body of [{ ...snapshotBody, ownerSessionId: "someone-else" }, { ...snapshotBody, kind: "screen" }]) {
    const { http } = recordingHttp([ok(body)]);
    await expect(createAnnotationTransport({ http, sessionId: SESSION }).createSource("m 1", input))
      .rejects.toMatchObject({ code: "invalid_response" });
  }
});

test("control sends presented through the control endpoint", async () => {
  const { http, calls } = recordingHttp([ok(snapshotBody)]);
  const transport = createAnnotationTransport({ http, sessionId: SESSION });
  await transport.control(key, { requestId: "r1", action: "presented", revision: 1 });
  expect(calls[0].path).toBe("/m%201/annotation-sources/src1/ep%2F1/control");
  expect(calls[0].body).toEqual({ sessionId: SESSION, requestId: "r1", action: "presented", revision: 1 });
});

test("responses that fail the contract or belong to another source are rejected", async () => {
  for (const body of [
    { ...snapshotBody, extra: true },
    { ...snapshotBody, sourceEpoch: "other" },
  ]) {
    const transport = createAnnotationTransport({ http: recordingHttp([ok(body)]).http, sessionId: SESSION });
    await expect(transport.snapshot(key)).rejects.toMatchObject({ code: "invalid_response" });
  }
  const pageForOtherSource = { events: [{ ...event(2), sourceEpoch: "other" }], throughRevision: 2, hasMore: false };
  const transport = createAnnotationTransport({ http: recordingHttp([ok(pageForOtherSource)]).http, sessionId: SESSION });
  await expect(transport.events(key, 1)).rejects.toMatchObject({ code: "invalid_response" });
  const wrongSubmit = createAnnotationTransport({ http: recordingHttp([ok({ ...event(2), opId: "different" })]).http, sessionId: SESSION });
  await expect(wrongSubmit.submit(key, { opId: "op-2", actorSeq: 1, permissionVersion: 1, operation: { type: "clear" } }))
    .rejects.toMatchObject({ code: "invalid_response" });
});

test("server errors keep the HTTP status, error code and Retry-After", async () => {
  const transport = createAnnotationTransport({
    http: recordingHttp([{ status: 429, body: { error: { code: "meeting_collab_rate_limited" } }, retryAfterMs: 2000 }]).http,
    sessionId: SESSION,
  });
  const error = await transport.snapshot(key).catch(e => e);
  expect(error).toBeInstanceOf(AnnotationTransportError);
  expect(error).toMatchObject({ status: 429, code: "meeting_collab_rate_limited", retryAfterMs: 2000 });
  const plain = createAnnotationTransport({ http: recordingHttp([{ status: 409, body: { error: "snapshot_required" } }]).http, sessionId: SESSION });
  await expect(plain.events(key, 1)).rejects.toMatchObject({ status: 409, code: "snapshot_required" });
});

test("network failures are reported as unknown outcomes", async () => {
  const transport = createAnnotationTransport({ http: async () => { throw new TypeError("network down"); }, sessionId: SESSION });
  await expect(transport.submit(key, { opId: "op-2", actorSeq: 1, permissionVersion: 1, operation: { type: "clear" } }))
    .rejects.toMatchObject({ code: "unknown_outcome", status: 0 });
});

test("the production binding reports oversized responses and scope changes without exposing the body", async () => {
  const settings = { baseUrl: "https://example.test", activeOrgId: "org-a", authToken: "token-a" };
  const actual = await import("../src/app/lib/den.ts?annotation-transport-real");
  mock.module("../src/app/lib/den", () => ({ ...actual, readDenSettings: () => settings }));
  const originalFetch = globalThis.fetch;
  try {
    const { meetingAnnotationHttp } = await import("../src/react-app/domains/meeting/collaboration/transport.ts?annotation-transport-bound");
    const signal = new AbortController().signal;

    globalThis.fetch = (async () => new Response("{}", { status: 200, headers: { "Content-Length": String(9 * 1024 * 1024) } })) as typeof fetch;
    expect(await meetingAnnotationHttp("/x", { method: "GET", signal })).toEqual({ status: 413, body: { error: "invalid_response" } });

    globalThis.fetch = (async () => {
      settings.activeOrgId = "org-b";
      return new Response(JSON.stringify({ secret: true }), { status: 200 });
    }) as typeof fetch;
    expect(await meetingAnnotationHttp("/x", { method: "GET", signal })).toEqual({ status: 401, body: { error: "scope_changed" } });

    settings.activeOrgId = "org-a";
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "x" } }), { status: 429, headers: { "Retry-After": "3" } })) as typeof fetch;
    expect(await meetingAnnotationHttp("/x", { method: "GET", signal })).toEqual({ status: 429, body: { error: { code: "x" } }, retryAfterMs: 3000 });
  } finally {
    globalThis.fetch = originalFetch;
    mock.restore();
  }
});

test("dispose aborts in-flight requests and rejects later ones", async () => {
  let seen: AbortSignal | undefined;
  const transport = createAnnotationTransport({
    sessionId: SESSION,
    http: (_path, init) => new Promise((_, reject) => {
      seen = init.signal;
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  });
  const pending = transport.snapshot(key);
  transport.dispose();
  expect(seen?.aborted).toBe(true);
  await expect(pending).rejects.toMatchObject({ code: "disposed" });
  await expect(transport.snapshot(key)).rejects.toMatchObject({ code: "disposed" });
});

test("listSources returns open sources of this meeting and drops malformed or foreign entries", async () => {
  const entry = (overrides: Record<string, unknown> = {}) => ({
    schemaVersion: 1, meetingId: "m 1", sourceId: "src1", sourceEpoch: "ep1", revision: 3, permissionVersion: 2,
    participantsAllowed: true, status: "active", ownerUserId: "ub", ownerSessionId: "sess-b", kind: "screen", width: 1920, height: 1080,
    ...overrides,
  });
  const { http, calls } = recordingHttp([ok({ sources: [
    entry(), entry({ sourceId: "src2", meetingId: "other" }), entry({ sourceId: "src3", status: "closed" }), entry({ sourceId: "bad/id" }), { nope: 1 },
  ] })]);
  const sources = await createAnnotationTransport({ http, sessionId: SESSION }).listSources("m 1");
  expect(calls[0]).toMatchObject({ method: "GET", path: "/m%201/annotation-sources?sessionId=sess-a" });
  expect(sources).toEqual([entry() as never]);
});

test("listSources rejects a body that is not {sources:[...]}", async () => {
  const { http } = recordingHttp([ok([])]);
  await expect(createAnnotationTransport({ http, sessionId: SESSION }).listSources("m 1")).rejects.toMatchObject({ code: "invalid_response" });
});
