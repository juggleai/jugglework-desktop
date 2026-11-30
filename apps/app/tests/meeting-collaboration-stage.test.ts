import { expect, test } from "bun:test";
import type { AnnotationOperation } from "@jugglework/types/meeting-annotation";
import { createViewerStage } from "../src/react-app/domains/meeting/collaboration/stage";

const rect = { x: 0, y: 75, width: 800, height: 450 };

function harness(options: { writable?: boolean; outcome?: "accepted" | "rejected" } = {}) {
  const submitted: AnnotationOperation[] = [];
  const resolvers: Array<(value: "accepted" | "rejected") => void> = [];
  const previews: Array<number[][]> = [];
  const stage = createViewerStage({
    submit: operation => { submitted.push(operation); return new Promise(resolve => resolvers.push(resolve)); },
    onPreview: strokes => previews.push(strokes.map(s => s.points)),
    newId: () => `id-${submitted.length + 1}`,
  });
  stage.setInput({ writable: options.writable ?? true, rect, color: "#ef4444", size: 4 });
  const settle = async (outcome: "accepted" | "rejected") => { resolvers.shift()?.(outcome); for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { stage, submitted, previews, settle };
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

test("the preview shows the draft and the pending stroke until it is accepted and seen in the server scene", async () => {
  const h = harness();
  h.stage.down({ x: 0, y: 75 });
  h.stage.move({ x: 400, y: 300 });
  expect(h.previews.at(-1)).toEqual([[0, 0, 0.5, 0.5]]);  // live draft
  h.stage.up({ x: 400, y: 300 });
  expect(h.previews.at(-1)).toHaveLength(1);              // pending stroke still shown
  await h.settle("accepted");
  expect(h.previews.at(-1)).toHaveLength(1);              // accepted but not yet presented by the sharer
  h.stage.presented(new Set(["id-1"]));
  expect(h.previews.at(-1)).toEqual([]);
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
  const resolvers: Array<(v: "accepted" | "rejected") => void> = [];
  const stage = createViewerStage({ submit: () => new Promise(r => resolvers.push(r)), onPreview: () => {}, onRejected: () => rejected++ });
  stage.setInput({ writable: true, rect, color: "#ef4444", size: 4 });
  stage.down({ x: 0, y: 75 }); stage.up({ x: 400, y: 300 });
  stage.down({ x: 0, y: 75 }); stage.up({ x: 400, y: 300 });
  resolvers[0]("rejected"); resolvers[1]("accepted");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(rejected).toBe(1);
});

// --- Tools beyond the pen -------------------------------------------------
type Tool = "pen" | "highlighter" | "rectangle" | "ellipse" | "arrow" | "eraser";
function toolHarness(tool: Tool, scene: Array<{ id: string; authorSessionId: string; points?: number[] }> = []) {
  const submitted: AnnotationOperation[] = [];
  const stage = createViewerStage({
    submit: operation => { submitted.push(operation); return Promise.resolve("accepted"); },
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
