import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { documentContentSchema, renderChatOfficeFile, spreadsheetContentSchema } from "../office/chat-office-generator.js";
import { generateArtifactFiles } from "./artifact-generate.js";
import { nativeChartSchema, renderNativeChartPresentation } from "../office/native-chart.js";

type Kind = "docx" | "xlsx" | "pptx";
const creationKindByTool = new Map<string, Kind>([
  ["jugglework_office_create_document", "docx"], ["jugglework_office_create_spreadsheet", "xlsx"], ["jugglework_office_create_presentation", "pptx"],
]);
const fallbackTools = new Set(["bash", "write", "edit", "apply_patch", "task", "jugglework_artifact_generate", "jugglework_artifact_register"]);

// Do not send prompt.tools: OpenCode persists it as a replacement permission set.
// This turn policy only blocks tools, never grants permission to create a file.
export function officeCreateTurnPolicy() {
  const selected = new Map<string, Kind>();
  return {
    observe(sessionId: string, parts: readonly { type?: string; synthetic?: boolean; ignored?: boolean; text?: string }[]) {
      if (!parts.some(part => !part.synthetic && !part.ignored)) return;
      selected.delete(sessionId);
      const markers = parts.filter(part => part.type === "text" && part.synthetic === true && !part.ignored)
        .map(part => /^\[jugglework:office-plugin:(docx|xlsx|pptx)\]\n/.exec(part.text ?? "")?.[1]).filter(Boolean);
      if (markers.length === 1) selected.set(sessionId, markers[0] as Kind);
    },
    clear(sessionId: string) { selected.delete(sessionId); },
    check(sessionId: string, tool: string) {
      const kind = selected.get(sessionId);
      const requested = creationKindByTool.get(tool);
      if ((requested && requested !== kind) || (kind && fallbackTools.has(tool))) {
        throw new Error("Use the selected Office format's dedicated creation tool, or the native Office editor for an existing file. No script fallback.");
      }
    },
  };
}
type Permission = Parameters<typeof generateArtifactFiles>[1];
type Host = Parameters<typeof generateArtifactFiles>[2];
const outputName = z.string().trim().min(1).max(120).refine(name => !/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) && !name.includes("..") && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name), "Use a safe filename, not a path");
const presentationContent = z.object({
  template: z.enum(["executive", "editorial", "minimal"]).default("executive"),
  slides: z.array(z.object({
    title: z.string().trim().min(1).max(200),
    subtitle: z.string().trim().max(500).optional(),
    bullets: z.array(z.string().trim().min(1).max(500)).max(12).optional(),
    chart: nativeChartSchema.optional(),
  }).strict()).min(1).max(30),
}).strict();

export const officeCreateSchemas = {
  docx: z.object({ outputName, content: documentContentSchema }).strict(),
  xlsx: z.object({ outputName, content: spreadsheetContentSchema }).strict(),
  pptx: z.object({ outputName, content: presentationContent }).strict(),
};

export async function createOfficeArtifact(kind: Kind, input: unknown, permission: Permission, host: Host) {
  const args = officeCreateSchemas[kind].parse(input);
  const filename = args.outputName;
  if (filename.length <= kind.length + 1 || !filename.toLowerCase().endsWith(`.${kind}`)) throw new Error(`Expected a .${kind} filename`);
  const presentation = kind === "pptx" ? officeCreateSchemas.pptx.parse(input).content : undefined;
  if (presentation && !presentation.slides.some(slide => slide.chart)) {
    const spec = { ...presentation, version: 1, outputName: filename };
    const json = JSON.stringify(spec);
    if (Buffer.byteLength(json) > 24_000) throw new Error("Presentation content exceeds the bundled generator's argument limit; shorten the slide text");
    return generateArtifactFiles({ program: "jugglework:presentation-generator", args: ["--spec-json", json, "--output", filename], timeoutMs: 60000 }, permission, host);
  }
  if (typeof permission?.ask !== "function") throw new Error("Office creation requires the engine permission context");
  await permission.ask({ permission: "bash", patterns: [`jugglework:office-create-${kind} ${filename}`], always: [], metadata: { description: `Create an editable ${kind.toUpperCase()} artifact`, filename } });
  permission.abort?.throwIfAborted();
  const bytes = presentation ? await renderNativeChartPresentation(presentation)
    : await renderChatOfficeFile(kind === "xlsx" ? "xlsx" : "docx", args.content);
  permission.abort?.throwIfAborted();
  const allocation = await host.prepare([]);
  try {
    permission.abort?.throwIfAborted();
    await writeFile(join(allocation.outputDirectory, filename), bytes, { flag: "wx", signal: permission.abort });
    permission.abort?.throwIfAborted();
  } catch (error) {
    await host.complete(allocation.generationId, null);
    throw error;
  }
  const delivery = await host.complete(allocation.generationId, 0);
  return { ok: delivery.ok, generationId: allocation.generationId, delivery };
}
