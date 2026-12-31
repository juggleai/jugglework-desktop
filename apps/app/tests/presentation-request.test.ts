import { describe, expect, test } from "bun:test";
import {
  PRESENTATION_REQUEST_VERSION,
  PRESENTATION_TEMPLATES,
  buildPresentationPrompt,
  createPresentationDraft,
  presentationSourcePath,
  validatePresentationRequest,
} from "../src/react-app/domains/session/presentation/presentation-request";
import { composerFilePartToPromptPart } from "../src/react-app/domains/session/sync/prompt-file-parts";

const request = {
  version: PRESENTATION_REQUEST_VERSION,
  purpose: "Quarterly strategy update",
  audience: "Leadership",
  outline: "Context, findings, recommendation",
  slideCount: 7,
  template: "executive" as const,
  outputName: "strategy",
  currentFile: { path: "reports/source.pdf" },
};

describe("presentation request", () => {
  test("defines versioned templates and normalizes a bounded request", () => {
    expect(PRESENTATION_TEMPLATES.map(({ id, version }) => [id, version])).toEqual([
      ["executive", 1], ["editorial", 1], ["minimal", 1],
    ]);
    expect(validatePresentationRequest(request)).toMatchObject({
      outputName: "strategy.pptx",
      currentFile: { path: "reports/source.pdf", name: "source.pdf" },
    });
  });

  test("rejects invalid versions, paths, templates, counts, and output names", () => {
    expect(() => validatePresentationRequest({ ...request, version: 2 })).toThrow("Unsupported");
    expect(() => validatePresentationRequest({ ...request, slideCount: 31 })).toThrow("between 1 and 30");
    expect(() => validatePresentationRequest({ ...request, template: "unknown" })).toThrow("template");
    expect(() => validatePresentationRequest({ ...request, outputName: "../deck.pptx" })).toThrow("filename");
    expect(() => validatePresentationRequest({ ...request, currentFile: { path: "../source.pdf" } })).toThrow("workspace-relative");
    expect(() => validatePresentationRequest({ ...request, currentFile: { path: "source.exe" } })).toThrow("not supported");
  });

  test("builds one self-contained host capability prompt and a real current-file part", () => {
    const prompt = buildPresentationPrompt(request);
    expect(prompt).toContain("bundled presentation generator");
    expect(prompt).toContain("jugglework_artifact_generate exactly once");
    expect(prompt).toContain("program='jugglework:presentation-generator'");
    expect(prompt).toContain('"template": "executive"');
    const draft = createPresentationDraft(request);
    expect(draft.text).toBe(prompt);
    expect(draft.parts).toEqual([
      { type: "text", text: prompt },
      { type: "file", path: "reports/source.pdf", label: "source.pdf" },
    ]);
    expect(composerFilePartToPromptPart(
      draft.parts.find((part) => part.type === "file")!,
      "/workspace",
    )).toEqual({
      type: "file",
      mime: "application/pdf",
      url: "file:///workspace/reports/source.pdf",
      filename: "source.pdf",
    });
  });

  test("preserves binary MIME types and defers text attachments to the workspace plugin", () => {
    const cases = [
      ["source.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
      ["data.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      ["brief.pdf", "application/pdf"],
      ["table.csv", "application/x-jugglework-file-reference"],
      ["notes.md", "application/x-jugglework-file-reference"],
      ["readme.txt", "application/x-jugglework-file-reference"],
    ] as const;

    for (const [path, mime] of cases) {
      expect(composerFilePartToPromptPart({ type: "file", path, label: path }, "/workspace")).toEqual({
        type: "file",
        filename: path,
        mime,
        url: `file:///workspace/${path}`,
      });
    }
  });

  test("omits the file part when no current file was selected", () => {
    const draft = createPresentationDraft({ ...request, currentFile: undefined });
    expect(draft.parts.some((part) => part.type === "file")).toBe(false);
    expect(draft.text).toContain("no current file was selected");
  });

  test("offers only supported workspace-relative active files as sources", () => {
    expect(presentationSourcePath("research/source.docx")).toBe("research/source.docx");
    expect(presentationSourcePath("src/presentation.ts")).toBeNull();
    expect(presentationSourcePath("../outside.pdf")).toBeNull();
    expect(presentationSourcePath(null)).toBeNull();
  });
});
