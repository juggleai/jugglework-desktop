import { expect, test } from "bun:test";
import type { V2HistoryMessage } from "../opencode-v2-history.js";
import { createExclusiveV2ProposalTurn } from "./opencode-v2-turn.js";

async function fixture() {
  const sessionId = "ses_only";
  const messages = new Map<string, V2HistoryMessage>();
  const call = { sessionID: sessionId, messageID: "msg_assistant", id: "call_1", tool: "jugglework_prepare_im", input: { text: "test" } };
  const tool = { type: "tool", id: call.id, name: call.tool, state: { status: "running", input: call.input } };
  const assistant = { id: call.messageID, type: "assistant" as const, time: { created: 2 }, content: [tool] };
  messages.set(call.messageID, assistant);
  let sends = 0;
  const turn = await createExclusiveV2ProposalTurn({ workspaceId: "ws_test", sessions: {
    async create() { return { id: sessionId }; },
    async prompt(sessionID, prompt) { sends++; return { sessionID, id: prompt.id, delivery: prompt.delivery, type: "user" }; },
  }, async lookupMessage(session, id) { expect(session).toBe(sessionId); return messages.get(id); } });
  return { turn, call, tool, messages, sends: () => sends, deliver() {
    messages.set(turn.userMessageId, { type: "user", id: turn.userMessageId, time: { created: 1 }, text: "hello" });
  } };
}

test("only one admitted and delivered input; verify exact live invocation and arguments", async () => {
  const f = await fixture();
  expect(await f.turn.resolveOwner(f.call)).toBeNull();
  await f.turn.submit("hello");
  expect(await f.turn.resolveOwner(f.call)).toBeNull();
  await expect(f.turn.submit("second")).rejects.toThrow();
  expect(f.sends()).toBe(1);
  f.deliver();
  expect(await f.turn.resolveOwner(f.call)).toEqual({ workspaceId: "ws_test", sessionId: f.turn.sessionId, userMessageId: f.turn.userMessageId });
  for (const mismatch of [{ id: "other" }, { messageID: "msg_other" }, { tool: "other" }, { input: {} }, { sessionID: "ses_other" }]) {
    expect(await f.turn.resolveOwner({ ...f.call, ...mismatch })).toBeNull();
  }
  f.tool.state.status = "completed";
  expect(await f.turn.resolveOwner(f.call)).toBeNull();
});

test("revocation applies even when exact-ID evidence reads are in flight", async () => {
  const f = await fixture();
  await f.turn.submit("hello");
  f.deliver();
  const resolving = f.turn.resolveOwner(f.call);
  f.turn.close();
  expect(await resolving).toBeNull();
  expect(await f.turn.resolveOwner(f.call)).toBeNull();
});
