/** @jsxImportSource react */
import { afterAll, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import TestRenderer, { act } from "react-test-renderer";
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
let soundInstalled = false;
const openTab = mock(() => {});
const notice = mock(() => {});
mock.module("../src/components/ui/sonner", () => ({ toast: { info: notice, error: notice, warning: notice } }));
mock.module("../src/react-app/domains/session/panel/panel-tab-store", () => ({ usePanelTabStore: { getState: () => ({ openTab }) } }));
mock.module("../src/react-app/domains/workshops/runtime", () => ({
  WorkshopBoundary: ({ children }: { children: ReactNode }) => children,
  useWorkshops: (enabled: boolean) => ({ items: enabled && soundInstalled ? [sound] : enabled && installed ? [legacy
    ? { ...plugin, version: "2.2.0", api: { ProjectPicker: plugin.api.ProjectPicker } } : plugin] : [] }),
}));
const design = { active: false, pending: false };
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({ ...desktopConfig, useDesktopRestriction: () => false }));
const { SessionWorkshops, useWorkshopChat } = await import("../src/react-app/domains/workshops/session-projects");
let chat: ReturnType<typeof useWorkshopChat> = null;
function Probe() { chat = useWorkshopChat(); return null; }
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

test.each([false, true])("声音工作台失效退出聊天，保留草稿且不自动发送（已有项目：%s）", async editing => {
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
      row.findAllByType("span").some(span => span.children.includes(sound.label)))!.props.onClick());
    const old = selection()!;
    expect(old.editing).toBe(editing);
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
    expect(notice).toHaveBeenCalledWith(ui("composer.sound_unavailable"));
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
