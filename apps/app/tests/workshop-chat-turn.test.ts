import { expect, test } from "bun:test";
import type { JuggleWorkSessionSnapshot } from "../src/app/lib/jugglework-server";
import { awaitWorkshopTurn, observeWorkshopTurn, workshopTurn } from "../src/react-app/domains/workshops/chat-turn";

const request = workshopTurn("仅修改当前项目");
const sessionID = "test";
const messageID = request.messageID;
const input = { turn: request.turn, command: JSON.stringify({ op: "undo" }) };
function snapshot() {
  const tool = { type: "tool", tool: "jugglework_workshop_plan", id: "part", callID: "call", sessionID, messageID: "a",
    state: { status: "completed", input: { ...input }, output: JSON.stringify(input) } };
  const user = { info: { id: messageID, role: "user", sessionID, time: {created:1} }, parts: [
    { type: "text", synthetic: true, text: request.instruction, sessionID, messageID },
  ] };
  const assistant = { info: { role: "assistant", id: "a", parentID: messageID, sessionID, time: {created:2, completed:3}, finish: "tool-calls" }, parts: [tool] };
  const final = { info: { ...assistant.info, id: "final", time: {created:4, completed:5}, finish: "stop" }, parts: [] };
  const raw = { session: {id: sessionID}, status: {type:"idle"}, messages: [user, assistant, final] };
  const data = raw as unknown as JuggleWorkSessionSnapshot;
  return { tool, user, assistant, final, raw, data, result: () => observeWorkshopTurn(data, sessionID, request) };
}

test("only one completed matching tool, followed by a completed idle turn, can deliver", () => {
  const f = snapshot();
  expect(f.result()).toEqual({kind:"plan",value:{op:"undo"}});
  f.raw.status.type = "busy";
  expect(f.result()).toBeUndefined();
  f.raw.status.type = "idle";
  f.raw.messages.pop();
  expect(f.result()).toBeUndefined();
  f.raw.messages.push(f.final);
  f.assistant.parts.length = 0;
  expect(f.result()).toEqual({kind:"discussion"});
  expect(observeWorkshopTurn(f.data, sessionID, workshopTurn("next"))).toBeUndefined();
});

test("wrong session, pasted markers, failed, reverted, superseded and malformed calls are rejected", () => {
  const changes: ((f: ReturnType<typeof snapshot>) => void)[] = [
    f => { f.raw.session.id = "other"; }, f => { f.user.parts[0].synthetic = false; },
    f => { f.user.parts[0].text += "!"; }, f => { f.tool.sessionID = "x"; }, f => { f.tool.messageID = "x"; },
    f => { f.assistant.parts.push(f.tool); }, f => { f.tool.tool = "bash"; }, f => { f.tool.state.status = "error"; },
    f => { f.tool.state.output = "bad"; }, f => { f.tool.state.input.turn = crypto.randomUUID(); },
    f => { f.tool.state.input.command = "{}"; }, f => { f.final.info.finish = "length"; },
    f => { Object.assign(f.final.info, { error: {name:"aborted"} }); },
    f => { Object.assign(f.raw.session,{revert:{messageID}}); }, f => { f.raw.messages.push(f.user); },
  ];
  for (const change of changes) { const f = snapshot(); change(f); expect(f.result).toThrow(); }
});

test("revocation while reading prevents delivery even if a matching result arrives", async () => {
  const controller = new AbortController();
  const pending = awaitWorkshopTurn(async () => { controller.abort(); return snapshot().data; }, sessionID, request, controller.signal);
  await expect(pending).rejects.toThrow();
});
