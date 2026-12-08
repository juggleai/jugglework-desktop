import { expect, test } from "bun:test";
import {
  parseWhiteboardCapabilities,
  parseWhiteboardElementsPage,
  parseWhiteboardView,
  parseWhiteboardWriteResult,
  readWhiteboardCapabilities,
} from "@jugglework/types/meeting-whiteboard";

const page = (extra: Record<string, unknown> = {}) => ({
  elements: [], revision: 4, throughRevision: 4, status: "active", hasMore: false, nextCursor: null, ...extra,
});

test("page requires a cursor when hasMore", () => {
  expect(parseWhiteboardElementsPage(page()).ok).toBe(true);
  const bad = parseWhiteboardElementsPage(page({ hasMore: true, nextCursor: null }));
  expect(bad.ok).toBe(false);
  expect(parseWhiteboardElementsPage(page({ hasMore: true, nextCursor: "eyJyIjoxfQ" })).ok).toBe(true);
});

test("page rejects unknown fields and bad status", () => {
  expect(parseWhiteboardElementsPage(page({ extra: true })).ok).toBe(false);
  expect(parseWhiteboardElementsPage(page({ status: "open" })).ok).toBe(false);
  expect(parseWhiteboardElementsPage(page({ hasMore: true })).ok).toBe(false);
});

test("write result carries ids and versions, never bodies", () => {
  const r = parseWhiteboardWriteResult({ revision: 7, accepted: ["a"], rejected: [{ id: "b", version: 3, versionNonce: 9 }] });
  expect(r.ok && r.value.rejected[0].id).toBe("b");
  const withBody = parseWhiteboardWriteResult({
    revision: 7, accepted: [], rejected: [{ id: "b", version: 3, versionNonce: 9, body: {} }],
  });
  expect(withBody.ok).toBe(false);
});

test("capabilities need explicit version 1 opt-in", () => {
  const enabled = parseWhiteboardCapabilities({ enabled: true, schemaVersions: [1], files: false });
  expect(enabled.ok).toBe(true);
  const body = { enabled: true, schemaVersions: [1], files: false };
  expect(readWhiteboardCapabilities(body)).toEqual({ enabled: true, files: false });
  expect(readWhiteboardCapabilities({ enabled: true, schemaVersions: [2] })).toEqual({ enabled: false, files: false });
  expect(readWhiteboardCapabilities({ enabled: "yes", schemaVersions: [1] })).toEqual({ enabled: false, files: false });
  expect(readWhiteboardCapabilities(null)).toEqual({ enabled: false, files: false });
  // An older server that never reports files must not be read as accepting uploads.
  expect(readWhiteboardCapabilities({ enabled: true, schemaVersions: [1] })).toEqual({ enabled: true, files: false });
});

test("view is strict", () => {
  const ok = parseWhiteboardView({ id: "b1", schemaVersion: 1, meetingId: "m1", status: "locked", revision: 0, createdByUserId: "u1" });
  expect(ok.ok).toBe(true);
  expect(parseWhiteboardView({ id: "b1", schemaVersion: 1, meetingId: "m1", status: "locked", revision: 0 }).ok).toBe(false);
  expect(parseWhiteboardView({ id: "b1", schemaVersion: 2, meetingId: "m1", status: "locked", revision: 0, createdByUserId: "u1" }).ok).toBe(false);
});
