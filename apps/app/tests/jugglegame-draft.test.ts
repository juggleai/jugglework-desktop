import { describe, expect, test } from "bun:test";
import type { JuggleGameTemplate } from "@jugglework/types/desktop-ipc";

import { cancelDraft, canRemixDraft, canStartDraft, draftAction, emptyDraft, startDraft } from "../src/react-app/shell/jugglegameDraft";

const templates: JuggleGameTemplate[] = [
  { id: "arcade-2d", title: "2D Arcade Starter", description: "A blank 2D kit", orientation: "portrait", kind: "kit", logic: true, license: "MIT" },
  { id: "tidebreaker", title: "Tidebreaker", description: "Steer through checkpoints", orientation: "landscape", kind: "template", logic: false, license: "MIT" },
];

describe("starting a game", () => {
  test("a chosen template starts an open draft with its title as the suggested name", () => {
    expect(startDraft(templates, "tidebreaker")).toEqual({ open: true, templateId: "tidebreaker", title: "Tidebreaker", brief: "" });
  });

  test("with nothing chosen the first template is the default, never an empty id", () => {
    expect(startDraft(templates).templateId).toBe("arcade-2d");
    expect(startDraft(templates, "missing").templateId).toBe("arcade-2d");
  });

  test("a shelf with no templates still opens a draft rather than pretending one is selected", () => {
    const draft = startDraft([], "tidebreaker");
    expect(draft.open).toBe(true);
    expect(draft.templateId).toBe("");
    expect(draftAction(draft)).toBeNull();
  });

  test("cancelling drops the draft entirely", () => {
    expect(cancelDraft()).toEqual(emptyDraft);
  });
});

describe("the draft decides what the workshop does", () => {
  const draft = (patch: Partial<typeof emptyDraft>) => ({ ...startDraft(templates, "tidebreaker"), ...patch });

  test("a brief creates a game from that template", () => {
    expect(draftAction(draft({ brief: "  a 30-second dodger  " }))).toEqual({ kind: "create", brief: "a 30-second dodger", templateId: "tidebreaker" });
  });

  test("no brief copies the template as it is, so the beginner path is never blocked", () => {
    expect(draftAction(draft({ brief: "   ", title: "My boat" }))).toEqual({ kind: "remix", title: "My boat", templateId: "tidebreaker" });
  });

  test("an empty brief and an empty name is not a request", () => {
    expect(draftAction(draft({ brief: "", title: "  " }))).toBeNull();
  });

  test("buttons enable exactly when the action exists", () => {
    expect(canStartDraft(draft({ brief: "x" }))).toBe(true);
    expect(canStartDraft(draft({ brief: " " }))).toBe(false);
    expect(canRemixDraft(draft({ title: " " }))).toBe(false);
    expect(canRemixDraft(draft({ title: "Boat" }))).toBe(true);
    expect(canStartDraft({ ...emptyDraft, brief: "x" })).toBe(false);
  });
});
