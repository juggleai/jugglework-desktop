import assert from "node:assert/strict"
import test from "node:test"

import {
  parseAnnotationControlRequest,
  parseAnnotationEvent,
  parseAnnotationEventsPage,
  parseAnnotationSnapshot,
  parseAnnotationSubmitRequest,
  parseMeetingCollabNotice,
} from "../src/meeting-annotation.ts"

const stroke = (overrides: Record<string, unknown> = {}) => ({
  id: "s1", type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0.1, 0.1, 0.2, 0.2], ...overrides,
})
const submit = (operation: unknown, overrides: Record<string, unknown> = {}) => ({
  sessionId: "sess-a", opId: "op-1", actorSeq: 1, permissionVersion: 1, operation, ...overrides,
})
const key = { schemaVersion: 1, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1" }
const authored = (overrides: Record<string, unknown> = {}) => ({
  ...stroke(), authorUserId: "ua", authorSessionId: "sess-a", createdRevision: 1, ...overrides,
})

test("accepts every operation kind a client may submit", () => {
  for (const operation of [
    { type: "add", element: stroke() },
    { type: "add", element: { id: "r1", type: "shape", kind: "rectangle", color: "#3b82f6", size: 4, x1: 0, y1: 0, x2: 1, y2: 1 } },
    { type: "delete", elementIds: ["s1"] },
    { type: "undo", targetOpId: "op-0" },
    { type: "clear" },
  ]) assert.equal(parseAnnotationSubmitRequest(submit(operation)).ok, true, JSON.stringify(operation))
})

test("a client cannot claim authorship or a revision", () => {
  for (const field of ["authorUserId", "authorSessionId", "createdRevision"])
    assert.equal(parseAnnotationSubmitRequest(submit({ type: "add", element: stroke({ [field]: "x" }) })).ok, false, field)
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "undo", targetOpId: "op-0", removeIds: ["s1"] })).ok, false)
})

test("rejects unsafe geometry", () => {
  for (const element of [
    stroke({ points: [0.1, Number.NaN, 0.2, 0.2] }),
    stroke({ points: [0.1, 1.1, 0.2, 0.2] }),
    stroke({ points: [0.1, 0.1, 0.2] }),
    stroke({ points: [0.1, 0.1] }),                       // a stroke needs at least 2 points
    stroke({ points: new Array(514).fill(0.5) }),         // 257 points
    stroke({ size: 0 }),
  ]) assert.equal(parseAnnotationSubmitRequest(submit({ type: "add", element })).ok, false, JSON.stringify(element).slice(0, 80))
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "add", element: stroke({ points: new Array(512).fill(0.5) }) })).ok, true)
})

// Every shared-side presenter must be able to draw anything the server accepts,
// so the contract uses the strictest presenter's limits (Windows native).
test("style and identity limits match what every presenter can draw", () => {
  const add = (element: unknown) => parseAnnotationSubmitRequest(submit({ type: "add", element })).ok
  for (const color of ["#ef4444", "#facc15", "#22c55e", "#3b82f6", "#a855f7"]) assert.equal(add(stroke({ color })), true, color)
  for (const color of ["red", "#000000", "#EF4444", "#ef444"]) assert.equal(add(stroke({ color })), false, color)
  assert.equal(add(stroke({ size: 32 })), true)
  for (const size of [33, 4.5, 0, -1]) assert.equal(add(stroke({ size })), false, String(size))
  assert.equal(add(stroke({ id: "pen-" + "a".repeat(60) })), true)
  for (const id of ["a".repeat(65), "a b", "a.b", "a/b", ""]) assert.equal(add(stroke({ id })), false, id)
  const del = (elementIds: string[]) => parseAnnotationSubmitRequest(submit({ type: "delete", elementIds })).ok
  assert.equal(del(Array.from({ length: 128 }, (_, i) => `e${i}`)), true)
  assert.equal(del(Array.from({ length: 129 }, (_, i) => `e${i}`)), false)
  assert.equal(del(["bad id"]), false)
})

test("rejects unknown fields, bad versions and oversized requests", () => {
  assert.equal(parseAnnotationSubmitRequest({ ...submit({ type: "clear" }), extra: 1 }).ok, false)
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "clear" }, { actorSeq: 0 })).ok, false)
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "clear" }, { opId: "x".repeat(129) })).ok, false)
})

test("the largest valid request fits within the 64 KiB request limit", () => {
  // Full-precision coordinates are the worst case for serialized size.
  const points = Array.from({ length: 512 }, (_, i) => 0.1234567890123456 + i * 1e-12)
  const longest = stroke({ id: "x".repeat(64), size: 32, points })
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "add", element: longest }, { opId: "o".repeat(128), sessionId: "s".repeat(128) })).ok, true)
  const ids = Array.from({ length: 128 }, (_, i) => `${i}`.padStart(64, "x"))
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "delete", elementIds: ids })).ok, true)
})

test("sourceId is a URL-safe path segment of at most 64 characters", () => {
  const notice = (resourceId: string) => ({ schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId, epoch: "ep1", revision: 1 })
  const event = (sourceId: string) => ({ ...key, sourceId, revision: 1, actorUserId: "ua", actorSessionId: "s", opId: "o", payload: { type: "clear" } })
  assert.equal(parseAnnotationEvent(event("Ab_9-z")).ok, true)
  for (const bad of ["a/b", "a b", "a.b", "x".repeat(65)]) {
    assert.equal(parseAnnotationEvent(event(bad)).ok, false, bad)
    assert.equal(parseMeetingCollabNotice(notice(bad)).ok, false, bad)
  }
  assert.equal(parseAnnotationEvent(event("x".repeat(64))).ok, true)
})

test("parse failures report a reason without echoing input values", () => {
  const result = parseAnnotationSubmitRequest(submit({ type: "add", element: stroke({ color: "secret-value" }) }))
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.reason.includes("secret-value"), false)
})

test("parses server events including system lifecycle events", () => {
  const event = { ...key, revision: 3, actorUserId: "ua", actorSessionId: "sess-a", opId: "op-1", payload: { type: "add", element: authored() } }
  assert.equal(parseAnnotationEvent(event).ok, true)
  const closed = { ...key, revision: 4, actorUserId: "system", actorSessionId: "system", opId: "sys-1", payload: { type: "close", reason: "lease-expired" } }
  assert.equal(parseAnnotationEvent(closed).ok, true)
  assert.equal(parseAnnotationEvent({ ...event, schemaVersion: 2 }).ok, false)
  assert.equal(parseAnnotationEvent({ ...event, payload: { type: "delete", elementIds: ["s1"] } }).ok, false)
})

test("event pages must be contiguous", () => {
  const ev = (revision: number) => ({ ...key, revision, actorUserId: "ua", actorSessionId: "sess-a", opId: `op-${revision}`, payload: { type: "clear" } })
  assert.equal(parseAnnotationEventsPage({ events: [ev(5), ev(6)], throughRevision: 6, hasMore: false }).ok, true)
  assert.equal(parseAnnotationEventsPage({ events: [], throughRevision: 4, hasMore: false }).ok, true)
  assert.equal(parseAnnotationEventsPage({ events: [ev(5), ev(7)], throughRevision: 7, hasMore: false }).ok, false)
  assert.equal(parseAnnotationEventsPage({ events: [ev(5)], throughRevision: 9, hasMore: false }).ok, false)
})

test("snapshots reject duplicate element ids", () => {
  const snapshot = {
    ...key, revision: 2, permissionVersion: 1, participantsAllowed: false, status: "active",
    clearRevision: 0, presentedRevision: 0, ownerUserId: "ua", ownerSessionId: "sess-a",
    kind: "window", width: 1280, height: 720, elements: [authored()], myUndo: [], myActorSeq: 0,
  }
  assert.equal(parseAnnotationSnapshot(snapshot).ok, true)
  assert.equal(parseAnnotationSnapshot({ ...snapshot, elements: [authored(), authored()] }).ok, false)
  // The caller's confirmed sequence is required so a reloaded client can continue it.
  const { myActorSeq: _omitted, ...withoutSeq } = snapshot
  assert.equal(parseAnnotationSnapshot(withoutSeq).ok, false)
  assert.equal(parseAnnotationSnapshot({ ...snapshot, myActorSeq: -1 }).ok, false)
})

test("snapshots enforce the per-source element and scene point budgets", () => {
  const base = {
    ...key, revision: 2, permissionVersion: 1, participantsAllowed: false, status: "active",
    clearRevision: 0, presentedRevision: 0, ownerUserId: "ua", ownerSessionId: "sess-a",
    kind: "window", width: 1280, height: 720, myUndo: [], myActorSeq: 0,
  }
  const elements = (count: number, pointsEach: number) =>
    Array.from({ length: count }, (_, i) => authored({ id: `e${i}`, points: new Array(pointsEach * 2).fill(0.5) }))
  assert.equal(parseAnnotationSnapshot({ ...base, elements: elements(128, 2) }).ok, true)
  assert.equal(parseAnnotationSnapshot({ ...base, elements: elements(129, 2) }).ok, false)
  assert.equal(parseAnnotationSnapshot({ ...base, elements: elements(8, 256) }).ok, true)    // exactly 2048 points
  const over = parseAnnotationSnapshot({ ...base, elements: [...elements(8, 256).slice(0, 7), authored({ id: "e7", points: new Array(256 * 2).fill(0.5) }), authored({ id: "e8" })] })
  assert.deepEqual(over, { ok: false, reason: "elements: scene_points" })
})

test("scene point budget counts a shape as two points", async () => {
  const { annotationScenePoints, MEETING_ANNOTATION_LIMITS } = await import("../src/meeting-annotation.ts")
  const shape = { id: "r", type: "shape", kind: "rectangle", color: "#ef4444", size: 4, x1: 0, y1: 0, x2: 1, y2: 1 } as const
  assert.equal(annotationScenePoints([shape, stroke({ points: [0, 0, 1, 1, 0.5, 0.5] }) as never]), 5)
  assert.equal(MEETING_ANNOTATION_LIMITS.scenePoints, 2048)
})

test("create-source requests", async () => {
  const { parseAnnotationCreateSourceRequest } = await import("../src/meeting-annotation.ts")
  const valid = { sessionId: "s", sourceId: "src_1", requestId: "r1", kind: "window", width: 1280, height: 720 }
  assert.equal(parseAnnotationCreateSourceRequest(valid).ok, true)
  for (const bad of [
    { ...valid, sourceId: "a/b" }, { ...valid, kind: "region" }, { ...valid, width: 0 }, { ...valid, height: 16385 },
    { ...valid, width: 1.5 }, { ...valid, requestId: "" }, { ...valid, extra: 1 },
  ]) assert.equal(parseAnnotationCreateSourceRequest(bad).ok, false, JSON.stringify(bad))
})

test("control requests and collaboration notices", () => {
  assert.equal(parseAnnotationControlRequest({ sessionId: "s", requestId: "r", action: "permissions", participantsAllowed: true }).ok, true)
  assert.equal(parseAnnotationControlRequest({ sessionId: "s", requestId: "r", action: "presented", revision: 3 }).ok, true)
  assert.equal(parseAnnotationControlRequest({ sessionId: "s", requestId: "r", action: "close", reason: "host" }).ok, true)
  assert.equal(parseAnnotationControlRequest({ sessionId: "s", requestId: "r", action: "close", reason: "lease-expired" }).ok, false)
  assert.equal(parseMeetingCollabNotice({ schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId: "src1", epoch: "ep1", revision: 4 }).ok, true)
  assert.equal(parseMeetingCollabNotice({ schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId: "src1", revision: 4, elements: [] }).ok, false)
})
