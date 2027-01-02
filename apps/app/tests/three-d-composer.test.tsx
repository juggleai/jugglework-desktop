/** @jsxImportSource react */
import { afterAll, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import TestRenderer, { act } from "react-test-renderer";
import * as realMusic from "../src/react-app/domains/music/project";
import { LyricResultCard } from "../src/react-app/domains/workshops/lyric-result";
import { t } from "../src/react-app/domains/three-d/messages";
import { t as ui } from "../src/i18n";
import type { ComposerProps } from "../src/react-app/domains/session/surface/composer/composer";

let bound: { id: string; title: string } | undefined;
const create = mock((_workspace: string, _session: string, title: string) => (bound = { id: "project", title }));
const apply = mock(() => "已撤销一步");
const image = mock((_workspace: string, _session: string, _project: string | undefined, _caption: string, _file: Blob) => bound!);
const plugin = { id: "juggle3d", version: "2.3.0", label: t("navigation.juggle3d"), description: t("three_d.project_action"),
  api: { ProjectPicker: () => <div role="dialog" />, projects: () => ({ projects: bound ? [bound] : [], sessions: {test: bound?.id} }),
    chatProject: { instruction: "local project", create, image, prepare: () => ({ instruction: "test editor", apply }) } } };
let installed = false;
let legacy = false;
const sound = { ...plugin, id: "workshop-sound", label: "声音工作台", api: { ...plugin.api,
  chatProject: { ...plugin.api.chatProject, image: undefined } } };
const admitted = mock(() => {});
const music = { ...sound, id: "workshop-music", label: "音乐工坊", api: { ...sound.api, chatProject: {
  ...sound.api.chatProject, creationInstruction: () => "creation skills", advice: (text: string) => text === "点评副歌",
  prepare: (_workspace: string, _session: string, _project: string, text: string) => ({ instruction: "test editor", apply, admitted, readOnly: text === "点评副歌" }),
} } };
let textWorkshop: typeof sound | typeof music = sound;
let soundInstalled = false;
let useRealMusic = false;
const realPlugin = { ...music, version: "2.2.1", api: { ...music.api, ...realMusic } };
type Tab = { id: string; type: string; workshopId?: string; projectKey?: string };
const sessions: Record<string, { tabs: Tab[]; activeTabId: string }> = {};
const watchers = new Set<() => void>();
const notify = () => watchers.forEach(fn => fn());
const openTab = mock((session: string, tab: Tab) => {
  sessions[session] = { tabs: [tab], activeTabId: tab.id };
  notify();
});
const notice = mock(() => {});
mock.module("../src/components/ui/sonner", () => ({ toast: { info: notice, error: notice, warning: notice } }));
mock.module("../src/react-app/domains/session/panel/panel-tab-store", () => ({ usePanelTabStore: {
  getState: () => ({ openTab, sessions }), subscribe(fn: () => void) { watchers.add(fn); return () => watchers.delete(fn); },
} }));
mock.module("../src/react-app/domains/workshops/runtime", () => ({
  WorkshopBoundary: ({ children }: { children: ReactNode }) => children,
  useWorkshops: (enabled: boolean) => ({ items: enabled && useRealMusic ? [realPlugin] : enabled && soundInstalled ? [textWorkshop] : enabled && installed ? [legacy
    ? { ...plugin, version: "2.2.0", api: { ProjectPicker: plugin.api.ProjectPicker } } : plugin] : [] }),
}));
const design = { active: false, pending: false };
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({ ...desktopConfig, useDesktopRestriction: () => false }));
const { SessionWorkshops, useWorkshopChat, useMusicEdit } = await import("../src/react-app/domains/workshops/session-projects");
let chat: ReturnType<typeof useWorkshopChat> = null;
let editor: ReturnType<typeof useMusicEdit> = null;
function Probe() { chat = useWorkshopChat(); editor = useMusicEdit(); return null; }
const editingMusic = () => editor;
const selection = () => chat;
mock.module("../src/react-app/domains/design/session-design", () => ({ useDesignChat: () => design }));
mock.module("../src/react-app/domains/session/surface/composer/editor", () => ({ LexicalPromptEditor: () => null }));
mock.module("../src/react-app/domains/session/surface/composer/context-usage", () => ({ ContextUsage: () => null }));
mock.module("../src/components/model-select", () => ({ ModelSelect: () => null }));
mock.module("../src/components/model-behavior-select", () => ({ ModelBehaviorSelect: () => null }));
mock.module("../src/components/ui/tooltip", () => {
  const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Tooltip: pass, TooltipTrigger: pass, TooltipContent: pass, TooltipProvider: pass };
});

const { ReactSessionComposer } = await import("../src/react-app/domains/session/surface/composer/composer");
const { WorkshopProjectMenu } = await import("../src/react-app/domains/workshops/launcher");
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: Object.assign(new EventTarget(), { localStorage: { getItem: () => null, setItem: () => {} } }),
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = originalAct;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function composerProps(): ComposerProps {
  const noop = () => {}, empty = async () => [];
  return {
    sessionId: "test", focusEligible: false, draft: "做一个 3D 模型", mentions: {},
    createVoiceRealtimeSession: null, getVoiceRealtimeStatus: null,
    onDraftChange: noop, onSend: noop, onSteer: noop, onQueue: noop, onStop: noop,
    busy: false, steering: false, submissionPreparing: false, submissionPreparingLabel: null,
    submissionDisabled: false, queuedCount: 0, disabled: false, statusLabel: "", modelPickerOpen: false,
    selectedModel: { providerID: "test", modelID: "test" }, onModelPickerOpenChange: noop, onModelChange: noop,
    contextUsageMessages: [], contextUsageTranscript: [], contextWindowTokens: 0,
    attachments: [], onAttachFiles: noop, onRemoveAttachment: noop, attachmentsEnabled: true, attachmentsDisabledReason: null,
    imageGenerationModels: [], imageGenerationLoading: false, imageGeneration: null,
    onEnableImageGeneration: noop, onImageGenerationChange: noop, onDisableImageGeneration: noop, onRefreshImageGenerationModels: noop,
    videoGenerationModels: [], videoGenerationLoading: false, videoGeneration: null,
    onEnableVideoGeneration: noop, onVideoGenerationChange: noop, onDisableVideoGeneration: noop, onRefreshVideoGenerationModels: noop,
    modelVariantLabel: "", modelVariant: null, onModelVariantChange: noop,
    agentLabel: "", selectedAgent: null, listAgents: empty, onSelectAgent: noop,
    listCommands: empty, recentFiles: [], searchFiles: empty, onInsertMention: noop, pastedText: [],
    isRemoteWorkspace: false, isSandboxWorkspace: false,
  };
}

for (const item of [sound, music]) test.each([false, true])(`${item.label}失效退出聊天，保留草稿且不自动发送（已有项目：%s）`, async editing => {
  textWorkshop = item;
  const props = composerProps();
  const send = mock(() => {}), change = mock(() => {}), queue = mock(() => {});
  const render = () => <SessionWorkshops workspace="ws" session="test" enabled><Probe />
    <ReactSessionComposer {...props} draft="未发送的旁白" onDraftChange={change} onSend={send} onQueue={queue} />
  </SessionWorkshops>;
  let view!: TestRenderer.ReactTestRenderer;
  const before = bound;
  const priorNotices = notice.mock.calls.length;
  const priorApplies = apply.mock.calls.length;
  const priorCreates = create.mock.calls.length;
  bound = editing ? { id: "sound", title: "声音项目 1" } : undefined;
  soundInstalled = true;
  try {
    await act(async () => { view = TestRenderer.create(render()); });
    await act(async () => view.root.findByProps({ "aria-haspopup": "menu" }).props.onClick());
    await act(async () => view.root.findAllByProps({ role: "menuitem" }).find(row =>
      row.findAllByType("span").some(span => span.children.includes(item.label)))!.props.onClick());
    const old = selection()!;
    expect(old.editing).toBe(editing && item !== music);
    const turn = old.prepare?.("更新声音描述");
    let pending: Promise<void> | undefined, signal: AbortSignal | undefined;
    let release!: () => void;
    if (turn) {
      await act(async () => {
        pending = turn.accepted(async current => {
          signal = current;
          await new Promise<void>(resolve => { release = resolve; });
          throw Error("late reply");
        });
      });
      expect(selection()?.pending).toBe(true);
    }
    soundInstalled = false;
    await act(async () => view.update(render()));
    expect(selection()).toBeNull();
    expect(notice).toHaveBeenCalledWith(ui(item === sound ? "composer.sound_unavailable" : "composer.music_unavailable"));
    expect(notice.mock.calls.length).toBe(priorNotices + 1);
    if (turn) expect(signal?.aborted).toBe(true);
    soundInstalled = true;
    await act(async () => view.update(render()));
    await act(async () => { old.accepted("迟到的创建"); release?.(); await pending; });
    expect(selection()).toBeNull();
    expect(create.mock.calls.length).toBe(priorCreates);
    expect(apply.mock.calls.length).toBe(priorApplies);
    expect(change).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    const button = view.root.findByProps({ title: ui("composer.run_task") });
    expect(button.props.disabled).toBe(false);
    await act(async () => button.props.onClick());
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    soundInstalled = false;
    bound = before;
    await act(async () => view?.unmount());
    openTab.mockClear();
    notice.mockClear();
  }
});

test("无快捷操作声明的已发布包：点面板项目名打开完整选择器，换会话后关闭", async () => {
  const item = { ...plugin, version: "2.5.0", name: plugin.label, current: { id: "first", title: "星舟" },
    api: { ...plugin.api, Studio: () => null, projects: () => ({ projects: [], sessions: {} }) } };
  const render = (session: string) => <WorkshopProjectMenu item={item} workspace="ws" session={session} />;
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(render("test")); });
    const trigger = view.root.findByType("button");
    expect(trigger.props["aria-haspopup"]).toBe("dialog");
    expect(trigger.props["aria-label"]).toContain("星舟");
    await act(async () => trigger.props.onClick());
    expect(view.root.findByType(plugin.api.ProjectPicker).props.action).toBeUndefined();
    await act(async () => view.update(render("other")));
    expect(view.root.findAllByProps({ role: "dialog" })).toHaveLength(0);
  } finally { await act(async () => view?.unmount()); }
});

test("3D 工坊只选中标签，取消、拒绝、切会话及停用均不建项目，接收后仅创建一次", async () => {
  openTab.mockClear();
  create.mockClear();
  apply.mockClear();
  const noop = () => {};
  const onSend = mock(noop), onDraftChange = mock(noop), onQueue = mock(noop);
  const props = { ...composerProps(), onSend, onDraftChange, onQueue };
  let view!: TestRenderer.ReactTestRenderer;
  const render = (overrides: Partial<ComposerProps> = {}) => <SessionWorkshops workspace="ws" session={overrides.sessionId ?? props.sessionId} enabled>
    <Probe /><ReactSessionComposer {...props} {...overrides} /></SessionWorkshops>;
  await act(async () => { view = TestRenderer.create(render()); });
  const update = (overrides: Partial<ComposerProps> = {}) => act(async () => view.update(render(overrides)));
  const menu = () => act(async () => view.root.findByProps({ "aria-haspopup": "menu" }).props.onClick());
  const send = () => view.root.findByProps({ title: ui("composer.run_task") });
  const chip = () => view.root.findByProps({ "aria-label": ui("composer.workshop_exit", { name: plugin.label }) });
  const rows = () => view.root.findAllByProps({ role: "menuitem" }).filter(row =>
    row.findAllByType("span").some(span => span.children.includes(t("navigation.juggle3d"))));
  try {
    await act(async () => view.root.findByProps({ "aria-haspopup": "menu" }).props.onClick());
    expect(rows()).toHaveLength(0);
    installed = true;
    await update({ restrictedHost: true });
    expect(rows()).toHaveLength(0);
    await update({ compact: true });
    expect(rows()).toHaveLength(0);
    design.pending = true;
    await update();
    expect(rows()).toHaveLength(1);
    expect(rows()[0].props.disabled).toBe(true);
    await act(async () => rows()[0].props.onMouseEnter());
    await act(async () => view.root.findAllByType("div").find(node => node.props.onKeyDownCapture)!
      .props.onKeyDownCapture({ key: "Enter", nativeEvent: {}, preventDefault: noop }));
    expect(selection()).toBeNull();
    design.pending = false;
    await update();
    const row = rows()[0];
    expect(view.root.findAllByProps({ role: "menuitem" }).filter(item => item.findAllByProps({ "data-desktop-plugin-logo": plugin.id }).length)).toHaveLength(1);
    expect(row.props.disabled).toBe(false);
    expect(row.props.title).toBe(t("three_d.project_action"));
    const siblings = row.parent!.findAllByType("button");
    expect(siblings[siblings.indexOf(row) - 1].findByProps({ "data-desktop-plugin-logo": "juggledesign" })).toBeDefined();
    await act(async () => row.props.onClick());
    expect(view.root.findAllByProps({ role: "menu" })).toHaveLength(0);
    expect(view.root.findAllByProps({ role: "dialog" })).toHaveLength(0);
    expect(chip()).toBeDefined();
    expect(view.root.findByProps({ "aria-label": ui("composer.workshop_open_project") })).toBeDefined();
    expect(selection()?.instruction).toBe("local project");
    expect(onDraftChange).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    const first = selection()!;
    await menu();
    await act(async () => rows()[0].props.onClick());
    expect(selection()?.id).toBe(plugin.id);
    await update({ draft: "   " });
    expect(send().props.disabled).toBe(true);
    await update({ busy: true });
    await act(async () => view.root.find(node => !!node.props.onSubmit).props.onSubmit());
    expect(onQueue).not.toHaveBeenCalled();
    await update();
    await act(async () => send().props.onClick()); // no admission callback
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(chip()).toBeDefined();
    await act(async () => chip().props.onClick());
    await act(async () => first.accepted("已取消"));
    expect(selection()).toBeNull();
    expect(onDraftChange).not.toHaveBeenCalled();
    await act(async () => send().props.onClick());
    expect(onSend).toHaveBeenCalledTimes(2);
    const select = async () => { await menu(); await act(async () => rows()[0].props.onClick()); return selection()!; };
    const stale = await select();
    const reference = new Blob(["image"]);
    const switched = stale.prepareImage!("", reference);
    await update({ sessionId: "other" });
    expect(switched.accepted()).toBe(false);
    await act(async () => stale.accepted("错误会话"));
    expect(selection()).toBeNull();
    await update();
    const revoked = await select();
    const revokedImage = revoked.prepareImage!("", reference);
    installed = false;
    await update();
    expect(revokedImage.accepted()).toBe(false);
    expect(send().props.disabled).toBe(true);
    await act(async () => revoked.accepted("已撤权"));
    await act(async () => chip().props.onClick());
    installed = true;
    await update();
    const accepted = await select();
    expect(create).not.toHaveBeenCalled();
    await act(async () => { accepted.accepted(props.draft); accepted.accepted(props.draft); });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith("ws", props.sessionId, props.draft);
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(selection()?.editing).toBe(true);
    expect(view.root.findAllByProps({ "aria-label": ui("composer.workshop_open_project") })).toHaveLength(0);
    expect(selection()?.label).toBe(`${plugin.label} · ${props.draft}`);
    const edit = selection()!.prepare!("撤销");
    const messageID = edit.messageID, sessionID = props.sessionId;
    const input = { turn: edit.instruction.split("\n")[1].slice(5), command: '{"op":"undo"}' };
    const read = mock(async () => ({session:{ id: sessionID }, status:{ type:"idle" }, messages:[
      {info:{ id:messageID, role:"user", sessionID }, parts:[{type:"text", text:edit.instruction, synthetic:true, messageID, sessionID}]},
      {info:{ id:"a", parentID:messageID, role:"assistant", sessionID, time:{completed:1}, finish:"stop" }, parts:[
        {type:"tool",tool:"jugglework_workshop_plan",messageID:"a",sessionID,id:"p",callID:"c",state:{status:"completed",input,output:JSON.stringify(input)}}]},
    ]} as unknown as import("../src/app/lib/jugglework-server").JuggleWorkSessionSnapshot));
    await act(async () => { await edit.accepted(read); await edit.accepted(read); });
    expect(read).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(selection()?.feedback).toBe("已撤销一步");
    const late = selection()!.prepare!("撤销");
    await act(async () => selection()!.exit());
    await act(async () => late.accepted(read));
    expect(read).toHaveBeenCalledTimes(1);
    expect((await select()).editing).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    const abandoned = selection()!.prepareImage!("", reference);
    selection()!.cancel();
    expect(abandoned.accepted()).toBe(false);
    const staleBinding = selection()!.prepareImage!("", reference);
    const prior = bound;
    bound = { id: "changed", title: "另一个项目" };
    expect(staleBinding.accepted()).toBe(false);
    bound = prior;
    const prepared = selection()!.prepareImage!("蓝色星舟", reference);
    expect(image).not.toHaveBeenCalled();
    await act(async () => {
      expect(prepared.accepted()).toBe(true);
      expect(prepared.accepted()).toBe(false);
    });
    expect(image).toHaveBeenCalledTimes(1);
    expect(image).toHaveBeenCalledWith("ws", "test", "project", "蓝色星舟", reference);
    expect(create).toHaveBeenCalledTimes(1);
    const bitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
    try {
      Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: async () => ({ width: 128, height: 128, close: noop }) });
      const file = new File([Buffer.from("UklGRiIAAABXRUJQVlA4TBUAAAAvf8AfAAcQEf0PA5AQ/v9XIvqf+gcA", "base64")], "test.webp", { type: "image/webp" });
      const added: File[] = [];
      await update({ draft: "", onAttachFiles: files => { added.push(...files); } });
      const editor = view.root.find(node => !!node.props.onPaste && !!node.props.onDrop);
      const picker = view.root.findByProps({ accept: "image/png,image/jpeg,image/webp" });
      expect(picker.props.multiple).toBe(false);
      const clipboardData = { files: [file] };
      for (const add of [() => editor.props.onPaste({ clipboardData, preventDefault: noop }),
        () => editor.props.onDrop({ dataTransfer: clipboardData, preventDefault: noop }),
        () => picker.props.onChange({ currentTarget: { files: [file] } })]) {
        await act(async () => { add(); await Bun.sleep(5); });
      }
      expect(added).toHaveLength(3);
      for (const item of added) expect(await item.arrayBuffer()).toEqual(await file.arrayBuffer());
      await act(async () => editor.props.onPaste({ clipboardData: { files: [file, file] }, preventDefault: noop }));
      expect(added).toHaveLength(3);
      expect(notice).toHaveBeenCalledWith(ui("composer.workshop_image_limits"));
      const attachments = [{ file, name: file.name, mimeType: file.type, kind: "image" as const, size: file.size, id: "capture", previewUrl: "blob:fixture" }];
      await update({ draft: "", attachments });
      expect(send().props.disabled).toBe(false);
      await act(async () => send().props.onClick());
      await update({ draft: "星舟[attachment capture]", attachments });
      await act(async () => view.root.find(node => !!node.props.onSubmit).props.onSubmit());
      expect(onSend).toHaveBeenCalledTimes(4);
      expect(onQueue).not.toHaveBeenCalled();
    } finally {
      if (bitmap) Object.defineProperty(globalThis, "createImageBitmap", bitmap);
      else Reflect.deleteProperty(globalThis, "createImageBitmap");
    }
    await act(async () => selection()!.exit());
    legacy = true;
    await update();
    await select();
    expect(selection()).toBeNull();
    expect(view.root.findAllByProps({ role: "dialog" })).toHaveLength(1);
  } finally {
    await act(async () => view.unmount());
  }
});

test("音乐首发不带文件夹，接收后恢复普通输入，只有当前面板可续改", async () => {
  textWorkshop = music;
  soundInstalled = true;
  const before = bound;
  bound = { id: "old", title: "上一个项目" };
  const initialCreates = create.mock.calls.length, initialEdits = apply.mock.calls.length;
  const props = { ...composerProps(), draft: "日落配乐，96 BPM", onSend: mock(() => {}) };
  const render = (session = "test") => <SessionWorkshops workspace="ws" session={session} enabled>
    <Probe /><ReactSessionComposer {...props} sessionId={session} /></SessionWorkshops>;
  let view!: TestRenderer.ReactTestRenderer;
  const select = async () => {
    await act(async () => view.root.findByProps({ "aria-haspopup": "menu" }).props.onClick());
    await act(async () => view.root.findAllByProps({ role: "menuitem" }).find(row =>
      row.findAllByType("span").some(span => span.children.includes(music.label)))!.props.onClick());
  };
  try {
    await act(async () => { view = TestRenderer.create(render()); });
    await select();
    const chip = selection()!;
    expect(chip.editing).toBe(false);
    expect(chip.creationInstruction?.(props.draft)).toBe("creation skills");
    expect(view.root.findAllByProps({ "aria-label": ui("composer.workshop_open_project") })).toHaveLength(0);
    expect(view.root.findByProps({ placeholder: ui("composer.music_placeholder") })).toBeDefined();
    await act(async () => view.root.findByProps({ title: ui("composer.run_task") }).props.onClick());
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(selection()?.id).toBe(music.id);
    expect(create.mock.calls.length).toBe(initialCreates);
    await act(async () => { chip.accepted(props.draft); chip.accepted(props.draft); });
    expect(create.mock.calls.length).toBe(initialCreates + 1);
    expect(create).toHaveBeenCalledWith("ws", "test", props.draft);
    expect(selection()).toBeNull();
    expect(view.root.findAllByProps({ "aria-label": ui("composer.workshop_exit", { name: music.label }) })).toHaveLength(0);
    expect(editingMusic()?.editing).toBe(true);
    expect(editingMusic()?.advice?.("点评副歌")).toBe(true);
    const review = editingMusic()!.prepare!("点评副歌");
    expect(review.instruction).toBe("[jugglework:workshop:create:v1]\nplugin=workshop-music\ntest editor");
    const noRead = mock(async (): Promise<never> => { throw Error("review cannot poll for writes"); });
    expect(admitted).not.toHaveBeenCalled();
    await act(async () => { await review.accepted(noRead); await review.accepted(noRead); });
    expect(noRead).not.toHaveBeenCalled();
    expect(admitted).toHaveBeenCalledTimes(1);
    expect(create.mock.calls.length).toBe(initialCreates + 1);
    expect(apply.mock.calls.length).toBe(initialEdits);
    const edit = editingMusic()!.prepare!("速度改到 108 BPM");
    const { messageID } = edit, sessionID = "test";
    const input = { turn: edit.instruction.split("\n")[1].slice(5), command: '{"op":"edit","bpm":108}' };
    expect(edit.instruction.split("\n")[2]).toBe("plugin=workshop-music");
    const read = mock(async () => ({ session:{ id: sessionID }, status:{ type:"idle" }, messages:[
      {info:{ id:messageID, role:"user", sessionID }, parts:[{type:"text", text:edit.instruction, synthetic:true, messageID, sessionID}]},
      {info:{ id:"a", parentID:messageID, role:"assistant", sessionID, time:{completed:1}, finish:"stop" }, parts:[
        {type:"tool",tool:"jugglework_workshop_plan",messageID:"a",sessionID,id:"p",callID:"c",state:{status:"completed",input,output:JSON.stringify(input)}}]},
    ]} as unknown as import("../src/app/lib/jugglework-server").JuggleWorkSessionSnapshot));
    await act(async () => { await edit.accepted(read); await edit.accepted(read); });
    expect(apply.mock.calls.length).toBe(initialEdits + 1);
    expect(selection()).toBeNull();
    const stale = editingMusic()!.prepare!("改写副歌");
    await act(async () => { sessions.test.activeTabId = "other"; notify(); });
    expect(editingMusic()).toBeNull();
    await act(async () => { sessions.test.activeTabId = sessions.test.tabs[0].id; notify(); });
    await act(async () => stale.accepted(read));
    expect(read).toHaveBeenCalledTimes(1);
    const old = editingMusic()!.prepare!("速度改到 90 BPM");
    await act(async () => view.update(render("other")));
    expect(editingMusic()).toBeNull();
    await act(async () => view.update(render()));
    await act(async () => old.accepted(read));
    expect(read).toHaveBeenCalledTimes(1);
    await select();
    expect(selection()?.editing).toBe(false);
    expect(editingMusic()).toBeNull();
    await act(async () => selection()!.exit());
    const pending = editingMusic()!.prepare!("改写副歌");
    let signal!: AbortSignal, release!: () => void, delivery!: Promise<void>;
    await act(async () => {
      delivery = pending.accepted(async s => {
        signal = s;
        await new Promise<void>(resolve => { release = resolve; });
        return read();
      });
    });
    soundInstalled = false;
    await act(async () => view.update(render()));
    expect(signal.aborted).toBe(true);
    await act(async () => { release(); await delivery; });
    expect(apply.mock.calls.length).toBe(initialEdits + 1);
    expect(editingMusic()).toBeNull();
  } finally {
    await act(async () => view?.unmount());
    delete sessions.test;
    bound = before;
    soundInstalled = false;
  }
});

test("整首首发仅在接收后建项目，精确回合交付一次，切走面板拒绝迟到写入", async () => {
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const index = new Map<string,string>();
  Object.defineProperty(globalThis, "localStorage", {configurable:true, value:{getItem:(k:string)=>index.get(k)??null,setItem:(k:string,v:string)=>index.set(k,v)}});
  useRealMusic = true;
  let view!: TestRenderer.ReactTestRenderer;
  const request = "帮我写一首毕业季歌曲";
  const select = async () => {
    await act(async () => view.root.findByProps({ "aria-haspopup": "menu" }).props.onClick());
    await act(async () => view.root.findAllByProps({ role: "menuitem" }).find(row =>
      row.findAllByType("span").some(span => span.children.includes(music.label)))!.props.onClick());
    return selection()!.prepare!(request)!;
  };
  const current = () => realMusic.projects(realMusic.snapshot("ws"))!.sessions.test;
  const response = (job: {messageID:string; instruction:string}, text?: string) => {
    const {messageID, instruction} = job, sessionID = "test";
    const input = {turn:instruction.split("\n")[1].slice(5),command:JSON.stringify({op:"writeSong",title:"粉笔灰",parts:[{kind:"verse",text:"最后一排还在等"},{kind:"chorus",text:"风吹散了点名声"}],scores:[15,17,16,18,16]})};
    return {session:{id:sessionID},status:{type:"idle"},messages:[
      {info:{id:messageID,role:"user",sessionID},parts:[{type:"text",synthetic:true,text:instruction,messageID,sessionID}]},
      {info:{id:"a",role:"assistant",sessionID,parentID:messageID,time:{completed:1},finish:"stop"},parts:text !== undefined ? [{type:"text",id:"t",messageID:"a",sessionID,text}] : [{type:"tool",tool:"jugglework_workshop_plan",messageID:"a",sessionID,id:"p",callID:"c",state:{status:"completed",input,output:JSON.stringify(input)}}]},
    ]} as unknown as import("../src/app/lib/jugglework-server").JuggleWorkSessionSnapshot;
  };
  try {
    const render = (turnId: string) => <SessionWorkshops workspace="ws" session="test" enabled>
      <Probe /><ReactSessionComposer {...composerProps()} draft={request}/><LyricResultCard turnId={turnId}/><LyricResultCard turnId="unrelated"/></SessionWorkshops>;
    await act(async () => { view = TestRenderer.create(render("initial")); });
    const job = await select();
    expect(job.instruction).toContain("writeSong");
    expect(current()).toBeUndefined();
    const read = mock(async () => response(job));
    await act(async () => { await job.accepted(read); await job.accepted(read); });
    expect(selection()).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    const store = realMusic.editor("ws", "test",current());
    expect(store.read().data.pages.lyrics.draft.title).toBe("粉笔灰");
    expect(store.read().data.pages.lyrics.past).toHaveLength(1);
    const lyrics = "## Verse 1\n校门落了锁\n梧桐还站着\n**[Chorus]**\n留一格给风\n等夏天回信";
    async function plain(text: string) {
      const turn = await select();
      const reader = mock(async () => response(turn,text));
      await act(async () => view.update(render(turn.messageID)));
      await act(async () => { await turn.accepted(reader); });
      return { reader, project: realMusic.editor("ws","test",current()) };
    }
    const auto = await plain(`《夏天回信》\n${lyrics}\n创作说明：略`);
    expect(auto.project.read().data.pages.lyrics.draft.title).toBe("夏天回信");
    expect(auto.project.read().data.pages.lyrics.draft.scores).toBeUndefined();
    expect(view.root.findAllByProps({role:"status"}).some(el=>el.children.join("").includes("2"))).toBe(true);
    expect(auto.reader).toHaveBeenCalledTimes(1);
    const multi = await plain(`版本一：《校门》\n${lyrics}\n版本二：《梧桐》\n${lyrics}`);
    expect(multi.project.read().data.mode).toBe("idea");
    const picker = view.root.findByType("select");
    expect(picker.props.value).toBe(-1);
    await act(async () => picker.props.onChange({target:{value:"1"}}));
    const importButton = () => view.root.findAllByType("button").find(b=>/导入音乐工坊|Import into Music/.test(b.children.join("")));
    const click = importButton()!.props.onClick;
    await act(async () => { await Promise.all([click(),click()]); });
    expect(multi.reader).toHaveBeenCalledTimes(2);
    expect(multi.project.read().data.pages.lyrics.draft.title).toBe("梧桐");
    expect(multi.project.read().data.pages.lyrics.past).toHaveLength(1);
    expect(importButton()).toBeUndefined();
    const ambiguous = await plain(lyrics);
    ambiguous.project.edit({title:"手动标题"},"","lyrics");
    await act(async () => importButton()!.props.onClick());
    expect(ambiguous.project.read().data.pages.lyrics.draft.title).toBe("手动标题");
    expect(ambiguous.project.read().data.pages.lyrics.draft.parts[0].text).toBe("");
    expect(importButton()).toBeUndefined();
    const changed = await plain(lyrics);
    changed.reader.mockImplementation(async () => response(job, "unrelated"));
    await act(async () => importButton()!.props.onClick());
    expect(changed.project.read().data.mode).toBe("idea");
    expect(importButton()).toBeUndefined();
    await Promise.all([auto,multi,ambiguous,changed].map(x=>x.project.flush()));
    const late = await select();
    let release!: () => void, signal!: AbortSignal;
    await act(async () => { await late.accepted(async s => {
      signal=s; await new Promise<void>(resolve => { release=resolve; }); return response(late);
    }); });
    const latest = realMusic.editor("ws", "test",current());
    expect(latest).not.toBe(store);
    await act(async () => { sessions.test.activeTabId="elsewhere"; notify(); });
    expect(signal.aborted).toBe(true);
    await act(async () => release());
    expect(latest.read().data.pages.lyrics.draft.title).toBe("");
    await Promise.all([store.flush(),latest.flush()]);
  } finally {
    await act(async () => view?.unmount());
    delete sessions.test; useRealMusic=false; realMusic.dispose();
    if (oldStorage) Object.defineProperty(globalThis,"localStorage",oldStorage); else Reflect.deleteProperty(globalThis,"localStorage");
  }
});
