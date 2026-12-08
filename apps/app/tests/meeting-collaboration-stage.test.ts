import { expect, test } from "bun:test";
import type { AnnotationOperation } from "@jugglework/types/meeting-annotation";
import { createViewerStage, type PreviewElement } from "../src/react-app/domains/meeting/collaboration/stage";

const rect = { x: 0, y: 75, width: 800, height: 450 };

type Outcome = "accepted" | "rejected";
function harness(options: { writable?: boolean } = {}) {
  const submitted: AnnotationOperation[] = [];
  const resolvers: Array<(value: { outcome: Outcome; revision?: number }) => void> = [];
  const previews: PreviewElement[][] = [];
  let now = 0;
  const stage = createViewerStage({
    submit: operation => { submitted.push(operation); return new Promise(resolve => resolvers.push(resolve)); },
    onPreview: elements => previews.push(elements),
    newId: () => `id-${submitted.length + 1}`,
    now: () => now,
  });
  stage.setInput({ writable: options.writable ?? true, rect, color: "#ef4444", size: 4 });
  const settle = async (outcome: Outcome, revision?: number) => {
    resolvers.shift()?.({ outcome, ...(revision === undefined ? {} : { revision }) });
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  return { stage, submitted, previews, settle, tick(ms: number) { now += ms; } };
}

test("a drag inside the picture submits one pen stroke with normalized points", () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 });
  h.stage.move({ x: 400, y: 300 });
  h.stage.up({ x: 800, y: 525 });
  expect(h.submitted).toEqual([{ type: "add", element: {
    id: "id-1", type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0, 0, 0.5, 0.5, 1, 1],
  } }]);
});

test("strokes cannot start on the black bars; leaving the picture clamps nothing and ends the stroke there", () => {
  const h = harness();
  h.stage.down({ x: 400, y: 10 });                       // top bar
  h.stage.move({ x: 400, y: 300 });
  h.stage.up({ x: 400, y: 300 });
  expect(h.submitted).toEqual([]);

  h.stage.down({ x: 400, y: 300 });
  h.stage.move({ x: 500, y: 300 });
  h.stage.move({ x: 600, y: 590 });                      // bottom bar: point dropped
  h.stage.up({ x: 600, y: 590 });
  expect(h.submitted).toHaveLength(1);
  expect((h.submitted[0] as { element: { points: number[] } }).element.points).toEqual([0.5, 0.5, 0.625, 0.5]);
});

test("a single click is not a stroke", () => {
  const h = harness();
  h.stage.down({ x: 400, y: 300 });
  h.stage.up({ x: 400, y: 300 });
  expect(h.submitted).toEqual([]);
});

test("nothing is drawn or submitted while not writable", () => {
  const h = harness({ writable: false });
  h.stage.down({ x: 100, y: 100 });
  h.stage.move({ x: 200, y: 200 });
  h.stage.up({ x: 300, y: 300 });
  expect(h.submitted).toEqual([]);
  expect(h.previews.every(p => p.length === 0)).toBe(true);
});

// A participant's line stays until the sharer reports it presented (server presentedRevision >= the
// revision the server gave the stroke), because only then does the video carry the formal ink.
test("an accepted stroke stays in the preview until the sharer presented its revision", async () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 });
  h.stage.move({ x: 400, y: 300 });
  expect(h.previews.at(-1)).toMatchObject([{ phase: "draft", element: { id: "id-1", points: [0, 0, 0.5, 0.5] } }]);
  h.stage.up({ x: 400, y: 300 });
  const waiting = h.previews.at(-1);
  expect(waiting).toMatchObject([{ phase: "pending", element: { id: "id-1", points: [0, 0, 0.5, 0.5] } }]);
  await h.settle("accepted", 7);
  expect(h.previews.at(-1)).toEqual(waiting);             // acceptance does not change its preview
  h.stage.presentedUpTo(6);
  expect(h.previews.at(-1)).toHaveLength(1);              // the sharer presented up to 6: not yet
  h.stage.presentedUpTo(7);
  expect(h.previews.at(-1)).toEqual([]);                  // revision 7 presented: the video carries it
});

test("a stroke whose submit is still in flight is never dropped by a presented report", async () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 }); h.stage.up({ x: 400, y: 300 });
  h.stage.presentedUpTo(99);                              // a report, but we have no revision for this stroke yet
  expect(h.previews.at(-1)).toHaveLength(1);              // it is not dropped on a report it cannot be compared with
  await h.settle("accepted", 5);
  expect(h.previews.at(-1)).toEqual([]);                  // revision 5 <= 99: the video already has it
});

test("a presented report only removes strokes at or below it, in order", async () => {
  const h = harness();
  for (const rev of [3, 4, 5]) {
    h.stage.down({ x: 0, y: 75 }); h.stage.up({ x: 400, y: 300 });
    await h.settle("accepted", rev);
  }
  expect(h.previews.at(-1)).toHaveLength(3);
  h.stage.presentedUpTo(4);
  expect(h.previews.at(-1)).toHaveLength(1);              // only revision 5 is left
});

test("a late, lower presented report never lowers what was already reported", async () => {
  const h = harness();
  h.stage.presentedUpTo(7);
  h.stage.presentedUpTo(3);                               // an older read arriving late must not lower the mark
  h.stage.down({ x: 0, y: 75 }); h.stage.up({ x: 400, y: 300 });
  await h.settle("accepted", 5);
  // Revision 5 is at or below the 7 the sharer already reported, so the video has it: nothing to show.
  expect(h.previews.at(-1)).toEqual([]);
});

test("a stroke accepted above the highest report is kept until the report catches up", async () => {
  const h = harness();
  h.stage.presentedUpTo(3);
  h.stage.down({ x: 0, y: 75 }); h.stage.up({ x: 400, y: 300 });
  await h.settle("accepted", 5);
  expect(h.previews.at(-1)).toHaveLength(1);
  h.stage.presentedUpTo(4);
  expect(h.previews.at(-1)).toHaveLength(1);
  h.stage.presentedUpTo(5);
  expect(h.previews.at(-1)).toEqual([]);
});

test("a stroke the sharer never presents leaves the preview after the fallback delay", async () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 }); h.stage.up({ x: 400, y: 300 });
  await h.settle("accepted", 7);
  h.tick(9_999);
  h.stage.expire();
  expect(h.previews.at(-1)).toHaveLength(1);              // not yet
  h.tick(1);
  h.stage.expire();
  expect(h.previews.at(-1)).toEqual([]);                  // 10 s after it was accepted
});

test("the fallback counts from the moment the stroke was accepted, not drawn", async () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 }); h.stage.up({ x: 400, y: 300 });
  h.tick(8_000);                                          // a slow network: accepted 8 s after drawing
  await h.settle("accepted", 7);
  h.tick(5_000);
  h.stage.expire();
  expect(h.previews.at(-1)).toHaveLength(1);              // only 5 s since acceptance
  expect(h.stage.hasPending()).toBe(true);
});

test("hasPending is true only while an accepted-or-submitting stroke waits for presentation", async () => {
  const h = harness();
  expect(h.stage.hasPending()).toBe(false);
  h.stage.down({ x: 0, y: 75 }); h.stage.up({ x: 400, y: 300 });
  expect(h.stage.hasPending()).toBe(true);
  await h.settle("accepted", 7);
  expect(h.stage.hasPending()).toBe(true);
  h.stage.presentedUpTo(7);
  expect(h.stage.hasPending()).toBe(false);
});

test("a rejected stroke disappears from the preview", async () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 });
  h.stage.up({ x: 400, y: 300 });
  await h.settle("rejected");
  expect(h.previews.at(-1)).toEqual([]);
});

test("a layout change cancels the draft without submitting", () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 });
  h.stage.move({ x: 400, y: 300 });
  h.stage.setInput({ writable: true, rect: { x: 0, y: 0, width: 800, height: 600 }, color: "#ef4444", size: 4 });
  h.stage.up({ x: 800, y: 525 });
  expect(h.submitted).toEqual([]);
  expect(h.previews.at(-1)).toEqual([]);
});

test("strokes longer than the point limit are split at the limit", () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 });
  for (let i = 1; i < 300; i++) h.stage.move({ x: i * 2, y: 300 });
  h.stage.up({ x: 600, y: 300 });
  expect(h.submitted).toHaveLength(1);
  expect((h.submitted[0] as { element: { points: number[] } }).element.points).toHaveLength(256 * 2);
});

test("a rejected stroke is reported once", async () => {
  let rejected = 0;
  const resolvers: Array<(v: { outcome: Outcome; revision?: number }) => void> = [];
  const stage = createViewerStage({ submit: () => new Promise(r => resolvers.push(r)), onPreview: () => {}, onRejected: () => rejected++ });
  stage.setInput({ writable: true, rect, color: "#ef4444", size: 4 });
  stage.down({ x: 0, y: 75 }); stage.up({ x: 400, y: 300 });
  stage.down({ x: 0, y: 75 }); stage.up({ x: 400, y: 300 });
  resolvers[0]({ outcome: "rejected" }); resolvers[1]({ outcome: "accepted", revision: 2 });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(rejected).toBe(1);
});

// --- Tools beyond the pen -------------------------------------------------
type Tool = "pen" | "highlighter" | "rectangle" | "ellipse" | "arrow" | "eraser";
function toolHarness(tool: Tool, scene: Array<{ id: string; authorSessionId: string; points?: number[] }> = []) {
  const submitted: AnnotationOperation[] = [];
  const stage = createViewerStage({
    submit: operation => { submitted.push(operation); return Promise.resolve({ outcome: "accepted" as const, revision: 1 }); },
    onPreview: () => {},
    newId: () => `id-${submitted.length + 1}`,
    selfSessionId: "me",
  });
  stage.setInput({ writable: true, rect, color: "#22c55e", size: 4, tool });
  stage.setScene(scene.map(e => ({ id: e.id, type: "stroke", color: "#ef4444", size: 4, highlight: false,
    points: e.points ?? [0.1, 0.5, 0.9, 0.5], authorUserId: "u", authorSessionId: e.authorSessionId, createdRevision: 1 })));
  return { stage, submitted };
}

test("highlighter submits a highlight stroke", () => {
  const h = toolHarness("highlighter");
  h.stage.down({ x: 0, y: 75 }); h.stage.move({ x: 400, y: 300 }); h.stage.up({ x: 800, y: 525 });
  expect(h.submitted[0]).toMatchObject({ type: "add", element: { type: "stroke", highlight: true, color: "#22c55e" } });
});

test("shapes submit start and end corners; a tiny drag is not a shape", () => {
  for (const kind of ["rectangle", "ellipse", "arrow"] as const) {
    const h = toolHarness(kind);
    h.stage.down({ x: 0, y: 75 }); h.stage.move({ x: 200, y: 200 }); h.stage.up({ x: 400, y: 300 });
    expect(h.submitted).toEqual([{ type: "add", element: { id: "id-1", type: "shape", kind, color: "#22c55e", size: 4, x1: 0, y1: 0, x2: 0.5, y2: 0.5 } }]);
    const tiny = toolHarness(kind);
    tiny.stage.down({ x: 400, y: 300 }); tiny.stage.up({ x: 401, y: 300 });
    expect(tiny.submitted).toEqual([]);
  }
});

test("the eraser deletes only the caller's own elements it touched", () => {
  // Line across the middle of the picture: y = 0.5 -> 75 + 225 = 300 px.
  const h = toolHarness("eraser", [{ id: "mine", authorSessionId: "me" }, { id: "theirs", authorSessionId: "other", points: [0.1, 0.5, 0.9, 0.5] }]);
  h.stage.down({ x: 400, y: 300 }); h.stage.move({ x: 410, y: 300 }); h.stage.up({ x: 420, y: 300 });
  expect(h.submitted).toEqual([{ type: "delete", elementIds: ["mine"] }]);
});

test("the eraser submits nothing when it touched only other authors' elements or nothing", () => {
  const h = toolHarness("eraser", [{ id: "theirs", authorSessionId: "other" }]);
  h.stage.down({ x: 400, y: 300 }); h.stage.up({ x: 420, y: 300 });
  h.stage.down({ x: 400, y: 100 }); h.stage.up({ x: 420, y: 100 });
  expect(h.submitted).toEqual([]);
});

test("the eraser deletes only the caller's elements it actually crosses", () => {
  // "near" lies on y = 0.5 (300 px); "far" on y = 0.1 (120 px), far from the eraser path.
  const h = toolHarness("eraser", [
    { id: "near", authorSessionId: "me", points: [0.1, 0.5, 0.9, 0.5] },
    { id: "far", authorSessionId: "me", points: [0.1, 0.1, 0.9, 0.1] },
  ]);
  h.stage.down({ x: 400, y: 300 }); h.stage.up({ x: 420, y: 300 });
  expect(h.submitted).toEqual([{ type: "delete", elementIds: ["near"] }]);
});
