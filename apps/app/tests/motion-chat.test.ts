import { expect, test } from "bun:test";
import type { JuggleWorkSessionSnapshot } from "../src/app/lib/jugglework-server";
import { awaitMotionChatPlan, MOTION_CHAT_TOOL, motionChatSources, observeMotionChatPlan } from "../src/app/lib/motion-chat-plan";
import { registerMotionChatWorkspace } from "../src/app/lib/local-workspace-create";

const sessionID = "ses_a";
const turnId = "msg_selected";
const user = { info: { id: turnId, role: "user", sessionID, time: { created: 1 } }, parts: [{ type: "text", text: "Create a storyboard" }] };
const scenes = { kind: "jugglemotion-chat-plan", scenes: [{ title: "Opening", frames: 60 }] };
function tool(output: unknown = scenes) {
  return { type: "tool", id: "prt_one", tool: MOTION_CHAT_TOOL, messageID: "msg_reply", sessionID, callID: "call_one", state: { status: "completed", output: JSON.stringify(output) } };
}
function assistant(parts: unknown[] = [tool()], info = {}) {
  return { info: { id: "msg_reply", parentID: turnId, role: "assistant", sessionID, time: { created: 2, completed: 3 }, finish: "stop", ...info }, parts };
}
function snapshot(messages: unknown[], session: { id: string; revert?: { messageID: string } } = { id: sessionID }, status = "idle") {
  return { session, messages, status: { type: status } } as JuggleWorkSessionSnapshot;
}

test("only accepts the exact selected user turn and completed tool part", () => {
  expect(observeMotionChatPlan(snapshot([user, assistant()]), sessionID, turnId, [])).toMatchObject({ state: "ready", plan: { scenes: scenes.scenes } });
  expect(observeMotionChatPlan(snapshot([assistant(), user]), sessionID, turnId, []).state).toBe("ready");
  for (const reply of [
    assistant([tool()], { parentID: "msg_ordinary" }),
    assistant([tool()], { sessionID: "ses_other" }),
    assistant([{ ...tool(), messageID: "msg_other" }]),
    assistant([{ ...tool(), sessionID: "ses_other" }]),
    assistant([{ ...tool(), tool: `${MOTION_CHAT_TOOL}_spoof` }]),
    assistant([{ ...tool(), state: { ...tool().state, status: "running" } }]),
    assistant([{ type: "text", text: JSON.stringify(scenes) }]),
  ]) expect(observeMotionChatPlan(snapshot([user, reply]), sessionID, turnId, []).state).not.toBe("ready");
  expect(observeMotionChatPlan(snapshot([assistant()]), sessionID, turnId, []).state).toBe("waiting");
  expect(observeMotionChatPlan(snapshot([user, assistant()], { id: sessionID, revert: { messageID: turnId } }), sessionID, turnId, []).state).toBe("missing");
  expect(observeMotionChatPlan(snapshot([user, { ...user, info: { ...user.info, id: "msg_later" } }, assistant()]), sessionID, turnId, []).state).toBe("missing");
});

test("only literal original input references authorize reads, and only exact kind and value pass", () => {
  const path = "./footage/Clip one.mp4";
  const url = "https://cdn.example.com/Clip.mp4?token=AbC%2F";
  const sources = motionChatSources(`请参考：\`${path}\` 生成分镜`);
  expect(sources).toEqual([{ kind: "local", value: path }]);
  expect(motionChatSources("/Users/me/Clip one.mp4")).toEqual([{ kind: "local", value: "/Users/me/Clip one.mp4" }]);
  expect(motionChatSources(url)).toEqual([{ kind: "https", value: url }]);
  for (const text of ["Create intro.mp4", "Make a video named `intro.mp4`", "Use intro.mp4 as the output", "使用 intro.mp4 作为输出文件名", "Do not use secret.mp4", "../secret.mp4", "http://example.com/ref.mp4", "file:///tmp/ref.mp4"]) {
    expect(motionChatSources(text)).toEqual([]);
  }
  const plan = (kind: string, value: string) => ({ kind: scenes.kind, source: { kind, value }, aspectRatio: "9:16" });
  const observe = (output: unknown, allowed = sources) => observeMotionChatPlan(snapshot([user, assistant([tool(output)])]), sessionID, turnId, allowed);
  expect(observe(plan("local", path))).toEqual({ state: "ready", plan: { source: sources[0], aspectRatio: "9:16" } });
  expect(() => observe(plan("local", path), [])).toThrow("不一致");
  expect(() => observe(plan("local", path.slice(2)))).toThrow("不一致");
  expect(() => observe(plan("https", path))).toThrow("不一致");
  expect(() => observe(plan("https", url.toLowerCase()), motionChatSources(url))).toThrow("不一致");
  expect(() => observe({ ...scenes, ...plan("local", path) })).toThrow("有效");
  expect(() => observe({ ...scenes, folderPath: "/tmp/override" }, [])).toThrow("有效");
});

test("waits across tool-call assistant steps and terminates on a finished turn with no plan", async () => {
  const intermediate = assistant([], { id: "msg_step", finish: "tool-calls" });
  let reads = 0;
  const read = async () => ++reads === 1 ? snapshot([user, intermediate]) : snapshot([user, intermediate, assistant()]);
  expect(await awaitMotionChatPlan(read, sessionID, turnId, [], new AbortController().signal, async () => {})).toMatchObject({ scenes: scenes.scenes });
  expect(reads).toBe(2);
  await expect(awaitMotionChatPlan(async () => snapshot([user, assistant([])]), sessionID, turnId, [])).rejects.toThrow("没有完成");
});

test("uses the host-reported identity, and checks Electron registration before delivery", async () => {
  const workspace = { id: "ws_motion", path: "/parent/motion-new", name: "motion-new", preset: "starter", workspaceType: "local", projectType: "motion", motionProjectId: "motion_id" } as const;
  const calls: unknown[] = [];
  const host = { createMotionChatWorkspace: async (...args: unknown[]) => {
    calls.push(args);
    return { activeId: workspace.id, workspaces: [workspace], persisted: false };
  } };
  const request = { sessionId: sessionID, requestId: turnId, scenes: scenes.scenes };
  const result = await registerMotionChatWorkspace(host, "ws_parent", request, async (input) => {
    calls.push(input);
    return { selectedId: "ws_current", workspaces: [workspace] };
  });
  expect(result).toEqual({ workspace, persisted: false });
  expect(calls).toEqual([["ws_parent", request], {
    workspaceId: workspace.id, folderPath: workspace.path, name: workspace.name, preset: workspace.preset,
    projectType: "motion", motionProjectId: workspace.motionProjectId, registerOnly: true,
  }]);
  await expect(registerMotionChatWorkspace(host, "ws_parent", request, async () => ({ workspaces: [{ ...workspace, motionProjectId: "wrong" }] }))).rejects.toThrow("登记未确认");
});
