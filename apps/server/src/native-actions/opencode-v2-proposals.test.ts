import { expect, test } from "bun:test";
import { createOpencodeV2ProposalTools } from "./opencode-v2-proposals.js";
import { NativeActionsService } from "./service.js";
import { NativeActionTurns } from "./turns.js";

const scope = { baseUrl: "https://work.example.test", userId: "user", organizationId: "org" };
const call = { sessionID: "ses_test", messageID: "msg_assistant", id: "call_one" };
const owner = { workspaceId: "ws_test", sessionId: call.sessionID, userMessageId: "msg_user" };

function fixture(resolved: typeof owner | null = owner) {
  const turns = new NativeActionTurns();
  turns.register(owner.workspaceId, owner.sessionId, owner.userMessageId, scope);
  const requests: unknown[] = [];
  const service = new NativeActionsService(turns, async (request) => {
    requests.push(request);
    return { preview: { label: "Preview" }, execution: { frozen: "host-only execution" } };
  });
  const tools = createOpencodeV2ProposalTools({ workspaceId: owner.workspaceId, service, resolveOwner: async () => resolved });
  return { tools, service, requests };
}

test("all three native tools only prepare, do not expose the execution payload, and remain single-claim", async () => {
  const { tools, service, requests } = fixture();
  const examples = [
    { title: "Calendar", date: "2026-12-10", allDay: true },
    { title: "Meeting", immediate: true },
    { to: "group:abc:example", text: "Synthetic message" },
  ];
  const executed: unknown[] = [];
  for (const [index, tool] of tools.entries()) {
    const context = { ...call, id: `call_${index}` };
    const [result, duplicate] = await Promise.all([tool.execute(examples[index], context), tool.execute(examples[index], context)]);
    expect(result).toEqual(duplicate);
    expect(result.content).not.toContain("host-only execution");
    const { id, turnId, state } = JSON.parse(result.content);
    expect(turnId).toBe(owner.userMessageId);
    expect(state).toBe("pending");
    expect(executed).toHaveLength(index);
    executed.push(service.claim(owner.workspaceId, owner.sessionId, id).execution);
    expect(() => service.claim(owner.workspaceId, owner.sessionId, id)).toThrow();
  }
  expect(requests.map((request) => (request as { op: string }).op)).toEqual(["calendar.prepare", "meeting.prepare", "im.prepare"]);
  expect(executed).toEqual(Array(3).fill({ frozen: "host-only execution" }));
});

test("unknown or cross-workspace ownership prevents proposal creation", async () => {
  for (const binding of [null, { ...owner, workspaceId: "ws_other" }, { ...owner, sessionId: "ses_other" }]) {
    const { tools, requests } = fixture(binding);
    await expect(tools[2]!.execute({ to: "group:abc:example", text: "synthetic" }, call)).rejects.toMatchObject({
      code: "native_action_turn_unavailable",
    });
    expect(requests).toEqual([]);
  }
});

test("model-supplied scope or changed payload cannot be used for a second proposal", async () => {
  const { tools, requests } = fixture();
  const params = { to: "group:abc:example", text: "synthetic" };
  await expect(tools[2]!.execute({ ...params, workspaceId: owner.workspaceId }, call)).rejects.toThrow();
  await tools[2]!.execute(params, call);
  await expect(tools[2]!.execute({ ...params, text: "changed" }, call)).rejects.toMatchObject({ code: "native_action_invocation_conflict" });
  expect(requests).toHaveLength(1);
});

test("an ambiguous prepare result is not retried for the same tool invocation", async () => {
  let requests = 0;
  const tools = createOpencodeV2ProposalTools({
    workspaceId: owner.workspaceId,
    resolveOwner: async () => owner,
    service: { async prepare() { requests++; throw new Error("unconfirmed prepare"); } },
  });
  const args = { to: "group:abc:example", text: "synthetic" };
  await expect(tools[2]!.execute(args, call)).rejects.toThrow("unconfirmed prepare");
  await expect(tools[2]!.execute(args, call)).rejects.toThrow("unconfirmed prepare");
  expect(requests).toBe(1);
});
