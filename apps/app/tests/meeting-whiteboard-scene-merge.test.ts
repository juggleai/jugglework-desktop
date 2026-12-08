import { expect, test } from "bun:test";
import { createChangeTracker, draftElementIds } from "../src/react-app/domains/meeting/whiteboard/scene-merge";

const el = (id: string, version: number, versionNonce: number) => ({ id, version, versionNonce });

test("a remote apply does not report a change", () => {
  const tracker = createChangeTracker();
  const applied = [el("e", 5, 1)];
  tracker.markKnown(applied);
  expect(tracker.changed(applied)).toEqual([]);
});

test.each([true, false])("a remote update preserves the live stroke through the corner (snapshot includes stroke: %s)", (includesStroke) => {
  const tracker = createChangeTracker();
  const stroke = { ...el("stroke", 2, 1), points: [[0, 0], [30, 0]] };
  tracker.changed([stroke]);
  const peer = el("peer", 1, 2);
  const snapshot = includesStroke ? [structuredClone(stroke), peer] : [peer];
  const scene = tracker.applyIncoming(snapshot, [stroke]);
  expect(scene.find(x => x.id === "stroke")).toBe(stroke);
  expect(scene.find(x => x.id === "peer")).toBe(peer);
  stroke.points.push([30, 25]);
  stroke.version++;
  expect(tracker.changed(scene)).toEqual([{ id: "stroke", version: 3, versionNonce: 1, points: [[0, 0], [30, 0], [30, 25]] }]);
});

test("a user edit bumps the stamp and is reported once", () => {
  const tracker = createChangeTracker();
  tracker.markKnown([el("e", 5, 1)]);
  expect(tracker.changed([el("e", 6, 1)]).map(x => x.id)).toEqual(["e"]);
  expect(tracker.changed([el("e", 6, 1)])).toEqual([]);
});

test("selection and pointer churn report nothing", () => {
  const tracker = createChangeTracker();
  const scene = [el("a", 1, 1), el("b", 1, 1)];
  tracker.markKnown(scene);
  for (let i = 0; i < 5; i++) expect(tracker.changed(scene)).toEqual([]);
});

test("deleted elements are stamped like any other element", () => {
  const tracker = createChangeTracker();
  tracker.markKnown([el("e", 3, 1)]);
  const deleted = { ...el("e", 4, 1), isDeleted: true };
  expect(tracker.changed([deleted]).map(x => x.id)).toEqual(["e"]);
  expect(tracker.changed([deleted])).toEqual([]);
});

test("drafts are the editing text element and the selection while dragging", () => {
  expect([...draftElementIds("t1", { a: true, b: false }, false)]).toEqual(["t1"]);
  expect([...draftElementIds(null, { a: true, b: true }, true)].sort()).toEqual(["a", "b"]);
  expect([...draftElementIds(null, { a: true }, false)]).toEqual([]);
});
