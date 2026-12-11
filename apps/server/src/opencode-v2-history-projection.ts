import { z } from "zod";
import type { V2HistoryPage } from "./opencode-v2-history.js";
import type { SessionMessageReadModel } from "./session-read-model.js";

// OpenCode v2.5.0 (e6b216fd824d02493c7696e0dd012ddead3e6135):
// packages/schema/src/{session-message,prompt,tool,session-error,model,token-usage}.ts
// and packages/protocol/src/groups/message.ts. Validate only fields used by this projection.
const messageBase = z.object({
  id: z.string().startsWith("msg_"),
  type: z.string(),
  time: z.object({ created: z.number() }),
});
const assistantInfo = z.object({
  agent: z.string(),
  model: z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() }),
  time: z.object({ created: z.number(), completed: z.number().optional() }),
  finish: z.enum(["stop", "length", "tool-calls", "content-filter", "error", "unknown"]).optional(),
  cost: z.number().optional(),
  tokens: z.object({
    input: z.number(), output: z.number(), reasoning: z.number(),
    cache: z.object({ read: z.number(), write: z.number() }),
  }).optional(),
});
const sessionError = z.object({
  type: z.string(), message: z.string(), status: z.number().int().min(100).max(599).optional(),
});
const textContent = z.object({ type: z.literal("text"), text: z.string() });
const reasoningContent = z.object({
  type: z.literal("reasoning"), text: z.string(),
  time: z.object({ created: z.number(), completed: z.number().optional() }).optional(),
});
const mime = z.string().regex(/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/);
const base64 = z.string().refine((data) => data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(data));
const userFile = z.object({
  data: base64, mime, name: z.string().optional(),
  source: z.discriminatedUnion("type", [
    z.object({ type: z.literal("inline") }),
    z.object({ type: z.literal("uri"), uri: z.string() }),
  ]),
});
const agentAttachment = z.object({
  name: z.string(),
  mention: z.object({ start: z.number(), end: z.number(), text: z.string() }).optional(),
});
const toolFile = z.object({ type: z.literal("file"), uri: z.string(), mime, name: z.string().optional() });
const toolInput = z.record(z.string(), z.unknown());
const toolContent = z.object({
  type: z.literal("tool"), id: z.string(), name: z.string(),
  state: z.discriminatedUnion("status", [
    z.object({ status: z.literal("streaming"), input: z.string() }),
    z.object({ status: z.literal("running"), input: toolInput }),
    z.object({ status: z.literal("completed"), input: toolInput, content: z.array(z.unknown()).min(1) }),
    z.object({ status: z.literal("error"), input: toolInput, error: sessionError }),
  ]),
  time: z.object({ created: z.number(), ran: z.number().optional(), completed: z.number().optional() }),
});

type IssueCode = "unsupported_message" | "unsupported_content" | "unsupported_field" |
  "unsupported_tool_state" | "unsupported_attachment" | "unsupported_tool_output" | "invalid_payload";
export type V2HistoryProjectionIssue = {
  code: IssueCode;
  messageID?: string;
  path: string;
};
type Report = (code: IssueCode, path: string) => void;
type Part = SessionMessageReadModel["parts"][number];
type MakePart = (key: string, fields: Record<string, unknown>) => Part;

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function noteFields(value: unknown, fields: string[], path: string, report: Report) {
  const record = object(value);
  for (const field of fields) {
    if (record?.[field] !== undefined) report("unsupported_field", `${path}${field}`);
  }
}

function projectTool(value: unknown, path: string, part: MakePart, report: Report): Part | undefined {
  const result = toolContent.safeParse(value);
  if (!result.success) {
    report("invalid_payload", path);
    return;
  }
  const { id, name, state, time } = result.data;
  // Raw, possibly incomplete tool arguments are not a v1 input object.
  if (state.status === "streaming") {
    report("unsupported_tool_state", `${path}.state`);
    return;
  }
  noteFields(value, ["native", "executed"], `${path}.`, report);
  noteFields(object(value)?.state, ["metadata", "data"], `${path}.state.`, report);
  const toolTime = {
    ...(time.ran === undefined ? {} : { start: time.ran }),
    ...(time.completed === undefined ? {} : { end: time.completed }),
  };
  const projected: Record<string, unknown> = {
    status: state.status, input: state.input,
    ...(Object.keys(toolTime).length ? { time: toolTime } : {}),
  };
  if (state.status === "error") {
    projected.error = state.error.message;
    const rawState = object(object(value)?.state);
    noteFields(rawState, ["content"], `${path}.state.`, report);
    noteFields(rawState?.error, ["type", "status", "response", "retryAfterMs"], `${path}.state.error.`, report);
  }
  if (state.status === "completed") {
    const text: string[] = [];
    let unrecognizedOutput = false;
    const attachments: Part[] = [];
    for (const [index, entry] of state.content.entries()) {
      const entryPath = `${path}.state.content[${index}]`;
      if (object(entry)?.type === "text") {
        const parsed = textContent.safeParse(entry);
        if (parsed.success) text.push(parsed.data.text);
        else {
          unrecognizedOutput = true;
          report("invalid_payload", entryPath);
        }
      } else if (object(entry)?.type === "file") {
        const parsed = toolFile.safeParse(entry);
        if (!parsed.success) report("invalid_payload", entryPath);
        else {
          const { uri, mime, name } = parsed.data;
          const header = `data:${mime};base64,`;
          if (!uri.startsWith(header) || !base64.safeParse(uri.slice(header.length)).success) {
            report("unsupported_attachment", entryPath);
          } else {
            attachments.push(part(entryPath, { type: "file", mime, url: uri, ...(name === undefined ? {} : { filename: name }) }));
          }
        }
      } else {
        unrecognizedOutput = true;
        report("unsupported_content", entryPath);
      }
    }
    // V1 has one output string (some consumers parse it as JSON). Do not concatenate multiple results.
    if (text.length === 1 && !unrecognizedOutput) projected.output = text[0];
    if (text.length > 1) report("unsupported_tool_output", `${path}.state.content`);
    if (attachments.length) projected.attachments = attachments;
  }
  // Keep the actual tool name and call ID. The part ID is local to this read model.
  return part(path, { type: "tool", tool: name, callID: id, state: projected });
}

export type V2HistoryMessageProjection = {
  message?: SessionMessageReadModel;
  issues: V2HistoryProjectionIssue[];
};

/** Display-only projection of a transcript row from the given session's read endpoint.
 * Not a v1 SDK message or replay/edit input: v2 does not supply v1 parent IDs,
 * user agent/model, assistant paths, step parts, tool titles or legacy subagent linkage.
 * Unsupported transcript variants (including compaction and idle) are reported, not turned
 * into chat roles, todos or live session status. Diagnostics contain paths, not payloads.
 */
export function projectOpencodeV2HistoryMessage(sessionID: string, value: unknown): V2HistoryMessageProjection {
  if (!sessionID.startsWith("ses_")) throw new TypeError("Invalid OpenCode v2 session ID");
  const base = messageBase.safeParse(value);
  if (!base.success) return { issues: [{ code: "invalid_payload", path: "" }] };
  const { id, type, time } = base.data;
  const row = object(value)!;
  const issues: V2HistoryProjectionIssue[] = [];
  const report: Report = (code, path) => { issues.push({ code, messageID: id, path }); };
  const parts: Part[] = [];
  // Stable for the same row/slot across reads and pagination; not an upstream part ID.
  const part: MakePart = (key, fields) => ({
    ...fields, id: `v2-history:${JSON.stringify([sessionID, id, key])}`, sessionID, messageID: id,
  });
  const info = { id, sessionID, time };

  if (type !== "user" && type !== "assistant") {
    report("unsupported_message", "type");
    return { issues };
  }
  noteFields(row, ["metadata"], "", report);
  if (type === "user") {
    if (typeof row.text !== "string") {
      report("invalid_payload", "text");
      return { issues };
    }
    if (row.skills !== undefined) {
      if (!Array.isArray(row.skills)) report("invalid_payload", "skills");
      else if (row.skills.length) report("unsupported_field", "skills");
    }
    // Empty text is valid for attachment-only prompts.
    if (row.text !== "") parts.push(part("text", { type: "text", text: row.text }));
    for (const field of ["files", "agents"] as const) {
      const entries = row[field];
      if (entries === undefined) continue;
      if (!Array.isArray(entries)) { report("invalid_payload", field); continue; }
      for (const [index, entry] of entries.entries()) {
        const path = `${field}[${index}]`;
        if (field === "files") {
          const attachment = object(entry);
          if (typeof attachment?.uri === "string" && /^media:[0-9a-f]{64}$/.test(attachment.uri) && attachment.data === undefined) {
            report("unsupported_attachment", path); // Experimental media ref; no fetch or URL rewrite.
            continue;
          }
          const parsed = userFile.safeParse(entry);
          if (!parsed.success) { report("invalid_payload", path); continue; }
          const { data, mime, name } = parsed.data;
          // Display the bytes actually captured with the prompt, never the source URI.
          if (parsed.data.source.type === "uri") report("unsupported_field", `${path}.source`);
          noteFields(entry, ["mention", "description"], `${path}.`, report);
          parts.push(part(path, { type: "file", mime, url: `data:${mime};base64,${data}`, ...(name === undefined ? {} : { filename: name }) }));
        } else {
          const parsed = agentAttachment.safeParse(entry);
          if (!parsed.success) { report("invalid_payload", path); continue; }
          const { name, mention } = parsed.data;
          parts.push(part(path, {
            type: "agent", name, ...(mention ? { source: { start: mention.start, end: mention.end, value: mention.text } } : {}),
          }));
        }
      }
    }
    return { message: { info: { ...info, role: "user" }, parts }, issues };
  }

  const assistant = assistantInfo.safeParse(row);
  if (!assistant.success) {
    report("invalid_payload", assistant.error.issues[0]!.path.join("."));
    return { issues };
  }
  if (!Array.isArray(row.content)) {
    report("invalid_payload", "content");
    return { issues };
  }
  noteFields(row, ["native", "rawFinish", "retry", "snapshot"], "", report);
  noteFields(row.time, ["firstToken", "streamed"], "time.", report);
  const { model, time: assistantTime, ...fields } = assistant.data;
  const assistantReadInfo: SessionMessageReadModel["info"] = {
    ...info, ...fields, role: "assistant", time: assistantTime, providerID: model.providerID, modelID: model.id,
    ...(model.variant === undefined ? {} : { variant: model.variant }),
  };
  if (row.error !== undefined) {
    const parsed = sessionError.safeParse(row.error);
    if (!parsed.success) report("invalid_payload", "error");
    else {
      const { type, message, status } = parsed.data;
      assistantReadInfo.error = {
        name: type === "aborted" ? "MessageAbortedError" : type,
        data: { message, ...(status === undefined ? {} : { statusCode: status }) },
      };
      noteFields(row.error, ["response", "retryAfterMs"], "error.", report);
    }
  }
  for (const [index, entry] of row.content.entries()) {
    const path = `content[${index}]`;
    const contentType = object(entry)?.type;
    if (contentType === "tool") {
      const tool = projectTool(entry, path, part, report);
      if (tool) parts.push(tool);
    } else if (contentType === "text" || contentType === "reasoning") {
      const parsed = (contentType === "text" ? textContent : reasoningContent).safeParse(entry);
      if (!parsed.success) { report("invalid_payload", path); continue; }
      noteFields(entry, ["native"], `${path}.`, report);
      const { type, text } = parsed.data;
      const timing = parsed.data.type === "reasoning" ? parsed.data.time : undefined;
      parts.push(part(path, { type, text, ...(timing ? { time: {
        start: timing.created, ...(timing.completed === undefined ? {} : { end: timing.completed }),
      } } : {}) }));
    } else report(object(entry) && typeof contentType === "string" ? "unsupported_content" : "invalid_payload", path);
  }
  return { message: { info: assistantReadInfo, parts }, issues };
}

/** Keep upstream order and opaque cursors, even if no row is displayable.
 * The v2.5.0 handler emits both cursors for any nonempty source page;
 * cursor presence alone does not establish v1 hasOlder or a next nonempty page.
 */
export function projectOpencodeV2HistoryPage(sessionID: string, page: V2HistoryPage): {
  messages: SessionMessageReadModel[];
  cursor: V2HistoryPage["cursor"];
  issues: V2HistoryProjectionIssue[];
} {
  if (!sessionID.startsWith("ses_")) throw new TypeError("Invalid OpenCode v2 session ID");
  const messages: SessionMessageReadModel[] = [];
  const issues: V2HistoryProjectionIssue[] = [];
  for (const row of page.data) {
    const result = projectOpencodeV2HistoryMessage(sessionID, row);
    if (result.message) messages.push(result.message);
    issues.push(...result.issues);
  }
  return { messages, cursor: { ...page.cursor }, issues };
}
