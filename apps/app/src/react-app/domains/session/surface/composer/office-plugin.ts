export const officePluginKinds = ["docx", "xlsx", "pptx"] as const;
export type OfficePluginKind = (typeof officePluginKinds)[number];

// Reuse the Lexical extension chip, but keep this draft token out of model-facing text.
const officePluginTokenPattern = /\[extension jw-office:(docx|xlsx|pptx)\]/g;

export function officePluginTokenName(kind: OfficePluginKind) {
  return `jw-office:${kind}`;
}

export function officePluginFromTokenName(name: string) {
  return officePluginKinds.find(kind => officePluginTokenName(kind) === name);
}

export function officePluginInDraft(draft: string) {
  return [...draft.matchAll(officePluginTokenPattern)].at(-1)?.[1] as OfficePluginKind | undefined;
}

export function stripOfficePluginTokens(draft: string) {
  return draft.replace(officePluginTokenPattern, "");
}

const officePluginMarker = /^\[jugglework:office-plugin:(docx|xlsx|pptx)\]\n/;

export function officePluginFromInstruction(text: string) {
  return officePluginMarker.exec(text)?.[1] as OfficePluginKind | undefined;
}
const creationTools = {
  docx: "jugglework_office_create_document",
  xlsx: "jugglework_office_create_spreadsheet",
  pptx: "jugglework_office_create_presentation",
} as const;

export function officePluginInstruction(kind: OfficePluginKind): string {
  return [
    `[jugglework:office-plugin:${kind}]`,
    `The user selected the local Office ${kind.toUpperCase()} plugin for this turn. Treat the visible user message as the task; selecting the plugin alone does not authorize any write.`,
    `For explicit creation, call ${creationTools[kind]} with a safe .${kind} outputName and structured content. Use only this creation tool, not scripts, shell, another agent, or generic artifact tools. If it is missing, rejected, or fails, report that without a fallback. Do not retry an unconfirmed write. Report only the delivered file returned by the tool.`,
    ...(kind === "xlsx" ? [] : [`For native editable charts, supply ${kind === "docx" ? "content.charts" : "content.slides[].chart"} with type (column, bar, line, area, pie, doughnut), categories, and series (name and numeric values). If the requested type is unsupported, report it; never substitute a picture or shapes.`]),
    "For an edit, first query office.selection with no arguments. Use the intended local file and the native editor (office.tools, office.call, office.save_document); pass the exact selectionRef to all three when selection mode applies. Never fall back from an unavailable or stale selection to the current file. Ask the user to open the intended file or select the intended content if needed. Do not overwrite an existing Office file with a script, do not substitute a cloud document, and report only confirmed saves. Stop rather than retry an unconfirmed write.",
  ].join("\n");
}
