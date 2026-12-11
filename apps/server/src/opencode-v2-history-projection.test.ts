import { describe, expect, test } from "bun:test";
import { createOpencodeV2HistoryTransport } from "./opencode-v2-history.js";
import { projectOpencodeV2HistoryMessage, projectOpencodeV2HistoryPage } from "./opencode-v2-history-projection.js";
import { sessionMessageSchema } from "./session-read-model.js";

const sessionID = "ses_example";
const user = { id: "msg_z", type: "user", time: { created: 20 }, text: "请帮我看看 @explore" } as const;
const assistant = {
  id: "msg_a", type: "assistant", agent: "build",
  model: { id: "example-model", providerID: "example-provider", variant: "high" },
  time: { created: 10, completed: 30 },
  content: [{ type: "reasoning", text: "Checking", time: { created: 11, completed: 12 } }, { type: "text", text: "Done" }],
  finish: "stop", cost: 0, tokens: { input: 12, output: 4, reasoning: 2, cache: { read: 1, write: 0 } },
} as const;
const project = (value: unknown) => projectOpencodeV2HistoryMessage(sessionID, value);
const tool = (state: unknown, time: Record<string, number> = { created: 13 }) => ({
  type: "tool", id: "call_same", name: "subagent", state, time,
});

describe("OpenCode v2.5.0 history projection", () => {
  test("feeds the existing message read model using a flat history response, preserving upstream order and cursors", async () => {
    const cursor = { previous: "prev+/=", next: "next+/=" };
    const transport = createOpencodeV2HistoryTransport({
      url: "http://127.0.0.1:12345", username: "opencode", password: "mock-password",
      fetch: Object.assign(async () => Response.json({ data: [user, assistant], cursor }), { preconnect: () => {} }),
    });
    const page = await transport.list(sessionID, { order: "asc" });
    const result = projectOpencodeV2HistoryPage(sessionID, page);
    expect(result.cursor).toEqual(cursor);
    expect(result).not.toHaveProperty("hasOlder");
    expect(result.issues).toEqual([]);
    const [first, second] = sessionMessageSchema.array().parse(result.messages);
    expect(first!.info).toEqual({ id: user.id, sessionID, role: "user", time: user.time });
    expect(first!.parts).toEqual([expect.objectContaining({ type: "text", text: user.text, sessionID, messageID: user.id })]);
    expect(second!.info).toEqual({
      id: assistant.id, sessionID, role: "assistant", time: assistant.time, agent: "build",
      providerID: "example-provider", modelID: "example-model", variant: "high",
      tokens: assistant.tokens, cost: 0, finish: "stop",
    });
    expect(second!.parts).toEqual([
      expect.objectContaining({ type: "reasoning", text: "Checking", time: { start: 11, end: 12 } }),
      expect.objectContaining({ type: "text", text: "Done" }),
    ]);
    expect(project(page.data[1]).message).toEqual(second);
    expect(page.data).toEqual([user, assistant]);
  });

  test("uses captured attachment bytes and agent mention offsets, never dereferences source or media URIs", () => {
    const result = project({
      ...user, text: "",
      files: [
        { data: "aGk=", mime: "text/plain", name: "a.txt", source: { type: "uri", uri: "file:///private/example" } },
        { uri: `media:${"a".repeat(64)}`, mime: "image/png", source: { type: "inline" } },
        { data: "aGk=", mime: "text/plain,wrong/type", source: { type: "inline" } },
      ],
      agents: [{ name: "explore", mention: { start: 0, end: 8, text: "@explore" } }],
      skills: [{ id: "review", name: "Review" }],
    });
    expect(result.message!.parts).toEqual([
      expect.objectContaining({ type: "file", filename: "a.txt", mime: "text/plain", url: "data:text/plain;base64,aGk=" }),
      expect.objectContaining({ type: "agent", name: "explore", source: { start: 0, end: 8, value: "@explore" } }),
    ]);
    expect(result.issues).toEqual([
      { messageID: user.id, code: "unsupported_field", path: "skills" },
      { messageID: user.id, code: "unsupported_field", path: "files[0].source" },
      { messageID: user.id, code: "unsupported_attachment", path: "files[1]" },
      { messageID: user.id, code: "invalid_payload", path: "files[2]" },
    ]);
    expect(JSON.stringify(result)).not.toContain("file:///private/example");
  });

  test("keeps tool status, real call IDs, exact output and observed timing without v1 defaults", () => {
    const result = project({
      id: assistant.id, type: "assistant", model: assistant.model, agent: "build", time: { created: 10 },
      content: [
        tool({ status: "running", input: { agent: "explore" }, metadata: { unknownSessionField: "ses_child" } }),
        tool({
          status: "completed", input: { path: "a.txt" },
          content: [{ type: "text", text: '{"text":"result"}' }, { type: "file", uri: "data:text/plain;base64,aGk=", mime: "text/plain", name: "a.txt" }],
        }, { created: 13, ran: 14, completed: 15 }),
        tool({ status: "error", input: {}, error: { type: "tool.execution", message: "Could not finish" } }),
        tool({ status: "streaming", input: '{"agent":' }),
      ],
    });
    const { info, parts } = result.message!;
    expect(info.time).toEqual({ created: 10 });
    for (const field of ["cost", "tokens", "finish", "error", "parentID", "path"]) expect(info).not.toHaveProperty(field);
    expect(parts).toEqual([
      expect.objectContaining({ type: "tool", tool: "subagent", callID: "call_same", state: { status: "running", input: { agent: "explore" } } }),
      expect.objectContaining({ state: {
        status: "completed", input: { path: "a.txt" }, output: '{"text":"result"}', time: { start: 14, end: 15 },
        attachments: [expect.objectContaining({ type: "file", url: "data:text/plain;base64,aGk=", mime: "text/plain", filename: "a.txt", sessionID, messageID: assistant.id })],
      } }),
      expect.objectContaining({ state: { status: "error", input: {}, error: "Could not finish" } }),
    ]);
    expect(new Set(parts.map(({ id }) => id)).size).toBe(3);
    expect(result.issues.map(({ code, path }) => [code, path])).toEqual([
      ["unsupported_field", "content[0].state.metadata"],
      ["unsupported_field", "content[2].state.error.type"],
      ["unsupported_tool_state", "content[3].state"],
    ]);
  });

  test("does not invent output for multiple text blocks, file-only results, or malformed text", () => {
    const result = project({
      ...assistant,
      content: [
        tool({ status: "completed", input: {}, content: [{ type: "text", text: "first" }, { type: "text", text: "second" }] }),
        tool({ status: "completed", input: {}, content: [{ type: "file", uri: "file:///local", mime: "text/plain" }] }),
        tool({ status: "completed", input: {}, content: [{ type: "text", text: "valid" }, { type: "text", text: null }] }),
      ],
    });
    expect(result.message!.parts.map((part) => part.state)).toEqual(Array(3).fill({ status: "completed", input: {} }));
    expect(result.issues.map(({ code }) => code)).toEqual(["unsupported_tool_output", "unsupported_attachment", "invalid_payload"]);
  });

  test("preserves explicit abortion for the existing error reader without exposing raw response or inferring retries", () => {
    const result = project({
      ...assistant, error: { type: "aborted", message: "Stopped", status: 499, response: { body: "private response" } },
      retry: { attempt: 1, at: 25, error: { type: "provider.error", message: "Wait" } },
    });
    expect(result.message!.info.error).toEqual({ name: "MessageAbortedError", data: { message: "Stopped", statusCode: 499 } });
    expect(result.issues.map(({ path }) => path)).toEqual(["retry", "error.response"]);
    expect(JSON.stringify(result)).not.toContain("private response");
  });

  test("reports non-chat transcript records without inventing messages, status, or a terminal page", () => {
    const data = [
      { type: "agent-switched", agent: "build" },
      { type: "model-switched", model: assistant.model },
      { type: "location-switched", location: { type: "local" } },
      { type: "synthetic", text: "Followup" },
      { type: "system", text: "Internal instruction" },
      { type: "skill", skill: "review", name: "Review", text: "Review instructions" },
      { type: "shell", shellID: "sh_example", command: "pwd", status: "completed" },
      { type: "compaction", status: "completed", reason: "auto", summary: "Summary" },
      { type: "idle", outcome: "succeeded" },
    ] as const;
    const rows = data.map((shape, index) => ({ ...shape, id: `msg_${index}`, time: { created: index } }));
    const cursor = { next: "opaque" };
    expect(projectOpencodeV2HistoryPage(sessionID, { data: rows, cursor })).toEqual({
      messages: [], cursor, issues: rows.map(({ id }) => ({ messageID: id, code: "unsupported_message", path: "type" })),
    });
    expect(projectOpencodeV2HistoryPage(sessionID, { data: [], cursor: {} })).toEqual({ messages: [], cursor: {}, issues: [] });
  });

  test("distinguishes malformed from unsupported and keeps IDs stable when preceding content is omitted", () => {
    expect(project({ info: user, parts: [] })).toEqual({ issues: [{ code: "invalid_payload", path: "" }] });
    expect(project({ ...assistant, model: { providerID: "provider", modelID: "wrong-wire-name" } }).message).toBeUndefined();
    expect(project({ ...assistant, content: undefined }).message).toBeUndefined();
    const original = project({ ...assistant, content: [{ type: "text", text: "first" }, { type: "text", text: "kept" }] });
    const partial = project({ ...assistant, content: [{ type: "future", payload: "private" }, { type: "text", text: "kept" }, null] });
    expect(partial.message!.parts).toEqual([original.message!.parts[1]!]);
    expect(partial.issues).toEqual([
      { messageID: assistant.id, code: "unsupported_content", path: "content[0]" },
      { messageID: assistant.id, code: "invalid_payload", path: "content[2]" },
    ]);
  });
});
