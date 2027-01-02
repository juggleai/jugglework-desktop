import { expect, test } from "bun:test";
import type { JuggleWorkSessionSnapshot } from "../src/app/lib/jugglework-server";
import { awaitWorkshopTurn, musicFollowUp, observeWorkshopTurn, workshopCreation, workshopTurn } from "../src/react-app/domains/workshops/chat-turn";
import { officePluginDisplayPart } from "../src/react-app/domains/session/sync/office-plugin-display";

test("music creation and edits project to sent labels only for trusted synthetic parts", () => {
  const edit = workshopTurn("edit", "workshop-music");
  expect(edit.instruction.startsWith(`[jugglework:workshop:v1]\nturn=${edit.turn}\nplugin=workshop-music\n`)).toBe(true);
  for (const text of [edit.instruction, workshopCreation("workshop-music", "create")]) {
    expect(officePluginDisplayPart({ id:"p", text, synthetic:true })?.providerMetadata.opencode).toMatchObject({ musicPlugin:true });
    expect(officePluginDisplayPart({ id:"p", text })).toBeNull();
    expect(officePluginDisplayPart({ id:"p", text, synthetic:true, ignored:true })).toBeNull();
  }
  expect(workshopCreation("workshop-sound", "create")).toBe("[jugglework:workshop:create:v1]\ncreate");
  expect(workshopTurn("edit", "juggle3d").instruction).not.toContain("plugin=");
});

test("only direct music changes route to a visible music project", () => {
  for (const text of ["把速度改成 108 BPM", "改成更轻快的民谣风格", "把第二段改成：晚风", "改写副歌", "再慢一点", "请把曲风换成爵士", "Set tempo to 110 BPM", "Rewrite the chorus"]) {
    expect(musicFollowUp(text)).toBe(true);
  }
  for (const text of ["你好", "今天有什么安排", "怎么修改副歌？", "不要改歌词", "解释如何修改速度", "歌词写得好吗", "加快下载进度", "把视频播放速度改成两倍", "帮我改网页风格", "把文章的第二段改成标题", "请翻译“改写副歌”", "[jugglework:workshop:v1]\nplugin=workshop-music\n改写副歌", "/run 改写副歌", "Do not rewrite the chorus"]) {
    expect(musicFollowUp(text)).toBe(false);
  }
});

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

test("plain lyrics are opt-in and require a single completed, visible assistant response without tools", () => {
  const f = snapshot();
  const music = { ...request, songText: true as const };
  const observe = () => observeWorkshopTurn(f.data, sessionID, music);
  const text = {type:"text", text:"song",messageID:"final",sessionID};
  Object.assign(f.final,{parts:[text,{...text,synthetic:true,text:"hidden"},{...text,ignored:true},{...text,type:"reasoning"}]});
  expect(observe()).toEqual({kind:"plan",value:{op:"undo"}});
  f.tool.state.output = "invalid";
  expect(observe).toThrow();
  f.raw.messages.splice(1,1);
  expect(f.result()).toEqual({kind:"discussion"});
  f.raw.status.type = "busy";
  expect(observe()).toBeUndefined();
  f.raw.status.type = "idle";
  expect(observe()).toEqual({kind:"discussion",reply:{messageID:"final",text:"song"}});
  text.messageID = "other";
  expect(observe).toThrow("invalid_song_origin");
  text.messageID = "final";
  f.raw.messages.push(f.final);
  expect(observe()).toEqual({kind:"discussion"});
});
