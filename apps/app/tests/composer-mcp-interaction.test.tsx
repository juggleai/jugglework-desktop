/** @jsxImportSource react */
import type { ComponentProps, ReactNode } from "react";
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import type { McpServerEntry, McpStatusMap } from "../src/app/types";
import { getLocaleSnapshot, setLocale, t } from "../src/i18n";
import { selectComposerInstalledMcpEntries } from "../src/react-app/domains/connections/workspace-mcp-inventory";

// Keep the actual composer handlers while isolating editor, policy and model services.
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
const extensionState = await import("../src/react-app/domains/settings/extension-state");
let editorProps: any;
mock.module("../src/react-app/domains/session/surface/composer/editor", () => ({ LexicalPromptEditor: (props: unknown) => { editorProps = props; return null; } }));
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({ ...desktopConfig, useDesktopRestriction: () => false }));
mock.module("../src/react-app/domains/settings/extension-state", () => ({
  ...extensionState,
  isJuggleWorkExtensionEnabled: () => false,
  isJuggleWorkExtensionHidden: (entry: { id?: string }) => entry.id !== "web-clone",
  JUGGLEWORK_EXTENSION_STATE_CHANGED: "test:extensions",
}));
mock.module("../src/components/model-select", () => ({ ModelSelect: () => null }));
mock.module("../src/components/model-behavior-select", () => ({ ModelBehaviorSelect: () => null }));
mock.module("../src/react-app/domains/session/surface/composer/context-usage", () => ({ ContextUsage: () => null }));
mock.module("../src/components/ui/tooltip", () => {
  const PassThrough = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Tooltip: PassThrough, TooltipTrigger: PassThrough, TooltipContent: PassThrough, TooltipProvider: PassThrough };
});

const { ReactSessionComposer } = await import("../src/react-app/domains/session/surface/composer/composer");
const { useDesktopPluginCatalog } = await import("../src/react-app/shell/desktop-plugin-catalog");
type Props = ComponentProps<typeof ReactSessionComposer>;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: Object.assign(new EventTarget(), { localStorage: { setItem: () => {} } }),
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

const noop = () => {};
const emptyList = async () => [];
let renderer: TestRenderer.ReactTestRenderer;
let props: Props;
afterEach(async () => { await act(async () => renderer?.unmount()); Reflect.deleteProperty(window, "__JUGGLEWORK_ELECTRON__"); });

const installedHF = { id: "hyperframes", name: "HyperFrames", version: "1.0.0", installedVersion: "1.0.0", verifiedInstalled: true };

async function render(overrides: Partial<Props> = {}) {
  if (!window.__JUGGLEWORK_ELECTRON__ && (overrides.onSendHyperFrames || overrides.hyperFramesModeAvailable)) {
    Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { configurable: true, value: {
      desktopPluginCatalog: async () => ({ configured: true, entries: [installedHF] }),
    } });
  }
  props = {
    sessionId: "synthetic-session", focusEligible: false, draft: "", mentions: {},
    createVoiceRealtimeSession: null, getVoiceRealtimeStatus: null,
    onDraftChange: mock(noop), onSend: noop, onSteer: noop, onQueue: noop, onStop: noop,
    busy: false, steering: false, submissionPreparing: false, submissionPreparingLabel: null,
    submissionDisabled: false, queuedCount: 0, disabled: false, statusLabel: "", modelPickerOpen: false,
    selectedModel: { providerID: "test", modelID: "test" },
    contextUsageMessages: [], contextUsageTranscript: [], contextWindowTokens: 0,
    onModelPickerOpenChange: noop, onModelChange: noop,
    attachments: [], onAttachFiles: noop, onRemoveAttachment: noop, attachmentsEnabled: true, attachmentsDisabledReason: null,
    imageGenerationModels: [], imageGenerationLoading: false, imageGeneration: null,
    onEnableImageGeneration: noop, onImageGenerationChange: noop, onDisableImageGeneration: noop, onRefreshImageGenerationModels: noop,
    videoGenerationModels: [], videoGenerationLoading: false, videoGeneration: null,
    onEnableVideoGeneration: noop, onVideoGenerationChange: noop, onDisableVideoGeneration: noop, onRefreshVideoGenerationModels: noop,
    modelVariantLabel: "", modelVariant: null, onModelVariantChange: noop,
    agentLabel: "", selectedAgent: null, listAgents: emptyList, onSelectAgent: noop,
    listCommands: emptyList, recentFiles: [], searchFiles: emptyList, onInsertMention: mock(noop), onRegisterCapability: mock(noop),
    pastedText: [],
    isRemoteWorkspace: false, isSandboxWorkspace: false,
    ...overrides,
  };
  await act(async () => { renderer = TestRenderer.create(<ReactSessionComposer {...props} />); });
  await act(async () => { renderer.root.findByProps({ "aria-haspopup": "menu" }).props.onClick(); });
}

const rows = () => renderer.root.findAllByProps({ role: "menuitem" });

test("IME candidate keys do not activate add tools or arm Escape-to-stop", async () => {
  const onStop = mock();
  await render({ restrictedHost: true, busy: true, onStop, onOpenSettings: mock() });
  const root = () => renderer.root.findAllByType("div").find((node) => node.props.onKeyDownCapture)!;
  const composingKey = async (key: string, flags: object = {}) => {
    const preventDefault = mock();
    await act(async () => root().props.onKeyDownCapture({ key, nativeEvent: {}, preventDefault, ...flags }));
    expect(preventDefault).not.toHaveBeenCalled();
  };
  await act(async () => root().props.onCompositionStart());
  for (const key of ["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"]) await composingKey(key);
  expect(props.onOpenSettings).not.toHaveBeenCalled();
  expect(renderer.root.findAllByProps({ role: "menu" })).toHaveLength(1);
  await act(async () => root().props.onCompositionEnd());
  await key("Escape"); // Close the tools menu first.
  await composingKey("Escape", { nativeEvent: { isComposing: true } });
  await composingKey("Escape", { keyCode: 229 });
  await key("Escape"); // First non-IME Escape only arms stop.
  expect(onStop).not.toHaveBeenCalled();
  await key("Escape");
  expect(onStop).toHaveBeenCalledTimes(1);
});

test("file host busy Enter uses immediate admission and never enqueues or exposes unbridged add tools", async () => {
  const onSend = mock(), onQueue = mock(), onSteer = mock();
  await render({ restrictedHost: true, busy: true, draft: "keep local draft", attachmentsEnabled: false, onSend, onQueue, onSteer });
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onQueue).not.toHaveBeenCalled();
  expect(onSteer).not.toHaveBeenCalled();
  expect(row(t("composer.plus_menu_file"))).toBeUndefined();
  expect(row(t("composer.plus_menu_draw"))).toBeUndefined();
});

test("restricted host keeps @ text without querying or accepting file and agent suggestions", async () => {
  const listAgents = mock(async () => [{ name: "review-agent" }]), searchFiles = mock(async () => ["review-file.txt"]);
  await render({ restrictedHost: true, draft: "@", listAgents: listAgents as Props["listAgents"], searchFiles, recentFiles: ["review-file.txt"] });
  // The model bar loads agents once; opening tools/@ must not load suggestions.
  expect(listAgents).toHaveBeenCalledTimes(1);
  expect(searchFiles).not.toHaveBeenCalled();
  expect(renderer.root.findAll((node) => node.children.includes("review-file.txt") || node.children.includes("review-agent"))).toHaveLength(0);
  // Close the tools menu so keyboard activation would target mentions if offered.
  await act(async () => { renderer.root.findByProps({ "aria-haspopup": "menu" }).props.onClick(); });
  await key("Tab");
  await key("Enter");
  expect(props.onInsertMention).not.toHaveBeenCalled();
  expect(props.onDraftChange).not.toHaveBeenCalled();
  // Main host retains its existing @ picker behavior.
  props = { ...props, restrictedHost: false };
  await act(async () => { renderer.update(<ReactSessionComposer {...props} />); });
  expect(listAgents).toHaveBeenCalledTimes(2);
  expect(searchFiles).toHaveBeenCalledWith("");
  expect(renderer.root.findAll((node) => node.children.includes("review-file.txt"))).toHaveLength(1);
  props = { ...props, restrictedHost: true };
  await act(async () => { renderer.update(<ReactSessionComposer {...props} />); });
  expect(renderer.root.findAll((node) => node.children.includes("review-file.txt") || node.children.includes("review-agent"))).toHaveLength(0);
  await key("Tab");
  expect(props.onInsertMention).not.toHaveBeenCalled();
});
const row = (name: string) => rows().find((item) => item.findAllByType("span").some((span) => span.children.includes(name)))!;
const motionRow = () => renderer.root.findAllByProps({ role: "menuitemcheckbox" }).find(item =>
  item.findAll(node => Boolean(node.props["data-jugglemotion-rail-icon"])).length > 0);
const motionChipClear = () => renderer.root.findAllByProps({ "aria-label": t("composer.motion_chat_clear") })[0];
const sendButton = () => renderer.root.findByProps({ title: t("composer.run_task") });

async function updateComposer(overrides: Partial<Props>) {
  props = { ...props, ...overrides };
  await act(async () => { renderer.update(<ReactSessionComposer {...props} />); });
}

const hfTag = "[extension HyperFrames]";
const hfMenu = () => renderer.root.findAllByProps({ role: "menuitemcheckbox" }).find(node =>
  node.findAllByType("span").some(span => span.children.includes(t("jugglemotion.animation")) || span.children.includes(t("hyperframes.title")) && node.findAllByType("img").length > 0))!;
async function insertHyperFrames() {
  const draft = props.draft;
  await act(async () => hfMenu().props.onClick());
  const tagged = `${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}${hfTag} `;
  expect(props.onDraftChange).toHaveBeenCalledWith(tagged);
  await updateComposer({draft:tagged});
  expect(renderer.root.findAllByProps({ 'data-testid':'composer-hyperframes-selection' })).toHaveLength(0);
}

test("a verified combined workshop exposes both modes in a single menu", async () => {
  const original = Object.getOwnPropertyDescriptor(window, "__JUGGLEWORK_ELECTRON__");
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { configurable: true, value: {
    desktopPluginCatalog: async () => ({ configured: true, entries: [
      { ...installedHF, id: "jugglemotion", includesHyperFrames: true },
    ] }),
  } });
  try {
    const storyboard = mock(noop), animation = mock(noop);
    await render({ draft: "制作一个 10 秒的科技感 Logo 入场动画，包含粒子聚合和光效", onSendMotionChat: storyboard, onSendHyperFrames: animation });
    expect(hfMenu()).toBeUndefined();
    expect(motionRow()).toBeUndefined();
    await act(async () => row(t("navigation.jugglemotion")).props.onClick());
    expect(hfMenu()).toBeDefined();
    expect(motionRow()).toBeDefined();
    await act(async () => sendButton().props.onClick());
    expect(animation).toHaveBeenCalledTimes(1);
    expect(storyboard).not.toHaveBeenCalled();
    await insertHyperFrames();
  } finally {
    if (original) Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", original);
    else Reflect.deleteProperty(window, "__JUGGLEWORK_ELECTRON__");
  }
});

test("HyperFrames only appears after verified installation and disappears on uninstall", async () => {
  const locale = getLocaleSnapshot();
  const bridge = Object.getOwnPropertyDescriptor(window, "__JUGGLEWORK_ELECTRON__");
  let verifiedInstalled = false;
  let refresh!: () => Promise<void>;
  function Probe() { refresh = useDesktopPluginCatalog(window.__JUGGLEWORK_ELECTRON__).refresh!; return null; }
  let probe: TestRenderer.ReactTestRenderer | undefined;
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { configurable: true, value: { hyperframesMenuVisible: true,
    desktopPluginCatalog: async () => ({ configured: true, entries: [{ ...installedHF, verifiedInstalled }] }),
  } });
  try {
    setLocale("zh");
    await render({ onSendMotionChat: mock(noop) });
    expect(hfMenu()).toBeUndefined();
    await act(async () => { probe = TestRenderer.create(<Probe />); });
    verifiedInstalled = true;
    await act(async () => refresh());
    const plugins = renderer.root.findAllByType("section").find(node => node.findAllByType("div").some(div => div.children.includes(t("composer.plus_menu_section_plugins"))))!;
    const first = row(t("navigation.jugglemotion"));
    expect(plugins.findAllByProps({ "aria-expanded": false })).toContain(first);
    expect(first.findAllByType("span").some(span => span.children.includes("视频动效工坊"))).toBe(true);
    await act(async () => first.props.onClick());
    expect(hfMenu().findByType("img").props.src).toContain("hyperframes.png");
    await insertHyperFrames();
    expect(sendButton().props.disabled).toBe(true);
    verifiedInstalled = false;
    await act(async () => refresh());
    await act(async () => renderer.root.findByProps({ "aria-haspopup": "menu" }).props.onClick());
    expect(hfMenu()).toBeUndefined();
  } finally {
    await act(async () => probe?.unmount());
    await act(async () => { setLocale(locale); });
    if (bridge) Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", bridge);
    else Reflect.deleteProperty(window, "__JUGGLEWORK_ELECTRON__");
  }
});

test('opening a project resumes edits only in its workspace and session until explicitly removed', async () => {
  const stored = new Map<string,string>();
  const old = Object.getOwnPropertyDescriptor(window,'sessionStorage');
  Object.defineProperty(window,'sessionStorage',{configurable:true,value:{getItem:(k:string)=>stored.get(k),setItem:(k:string,v:string)=>stored.set(k,v),removeItem:(k:string)=>stored.delete(k)}});
  try {
    const edit = mock(noop), chat = mock(noop);
    const selected = () => hfMenu().props['aria-checked'];
    await render({sessionId:'s',hyperFramesWorkspace:'w',draft:'树上长点果子',onSendHyperFrames:edit,onSend:chat});
    expect(selected()).toBe(false);
    await updateComposer({hyperFramesEditRequest:1});
    expect(selected()).toBe(true);
    await act(async () => editorProps.onSubmit({queue:false}));
    await updateComposer({sessionId:'other',hyperFramesEditRequest:undefined});
    expect(selected()).toBe(false);
    await updateComposer({sessionId:'s',hyperFramesWorkspace:'other'});
    expect(selected()).toBe(false);
    await updateComposer({hyperFramesWorkspace:'w',hyperFramesEditRequest:1});
    expect(selected()).toBe(true);
    await act(async () => editorProps.onSubmit({queue:false}));
    expect(edit).toHaveBeenCalledTimes(2);
    expect(chat).not.toHaveBeenCalled();
    expect(props.onDraftChange).not.toHaveBeenCalled();
    await act(async () => hfMenu().props.onClick());
    await act(async () => renderer.root.findByProps({ 'aria-haspopup':'menu' }).props.onClick());
    await updateComposer({sessionId:'other',hyperFramesEditRequest:undefined});
    await updateComposer({sessionId:'s',hyperFramesEditRequest:1});
    expect(selected()).toBe(false);
    await updateComposer({hyperFramesEditRequest:2});
    expect(selected()).toBe(true);
  } finally {
    if (old) Object.defineProperty(window,'sessionStorage',old); else Reflect.deleteProperty(window,'sessionStorage');
  }
});

test("HyperFrames inline tag cannot fall back to chat or queue; deleting it cancels selection", async () => {
  const onSend = mock(noop), onQueue = mock(noop);
  await render({ draft: "keep this draft", hyperFramesModeAvailable: true, onSend, onQueue });
  const menu = () => renderer.root.findByProps({ "aria-haspopup": "menu" });
  const choice = hfMenu;
  expect(choice().props["aria-checked"]).toBe(false);
  await insertHyperFrames();
  const status = renderer.root.findByProps({ role: "status" });
  expect(status.props.title).toBe(t("composer.hyperframes_generation_unavailable"));
  expect(status.props["aria-label"]).toBe(status.props.title);
  expect(status.children.some(child => typeof child === "string")).toBe(false);
  expect(status.findAllByType("svg")).toHaveLength(1);
  await act(async () => editorProps.onSubmit({ queue: false }));
  await updateComposer({ busy: true });
  await act(async () => editorProps.onSubmit({ queue: true }));
  expect(props.onDraftChange).toHaveBeenCalledTimes(1);
  expect(onSend).not.toHaveBeenCalled();
  expect(onQueue).not.toHaveBeenCalled();
  await updateComposer({ busy: false });
  await act(async () => menu().props.onClick());
  expect(choice().props["aria-checked"]).toBe(true);
  await act(async () => editorProps.onChange("keep this draft"));
  await updateComposer({draft:"keep this draft"});
  expect(choice().props["aria-checked"]).toBe(false);
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(onSend).toHaveBeenCalledTimes(1);
});

test("HyperFrames restores an unsent selection only with its draft in the original workspace", async () => {
  const saved = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  Object.defineProperty(window, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => saved.get(key), setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  } });
  try {
    const edit = mock(noop), onSend = mock(noop), onQueue = mock(noop);
    await render({ draft: "sunrise", hyperFramesWorkspace: "w", onSendHyperFrames: edit, onSend, onQueue });
    await insertHyperFrames();
    const original = props.draft;
    for (const scope of [{ hyperFramesWorkspace: "other" }, { hyperFramesWorkspace: "w", isRemoteWorkspace: true },
      { isRemoteWorkspace: false, isSandboxWorkspace: true }, { isSandboxWorkspace: false, restrictedHost: true }]) {
      await updateComposer(scope);
      await act(async () => editorProps.onSubmit({ queue: false }));
    }
    expect(edit).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
    await updateComposer({ restrictedHost: false, draft: original });
    await act(async () => editorProps.onSubmit({ queue: false }));
    expect(edit).toHaveBeenCalledTimes(1);
    await updateComposer({ sessionId: "another", draft: "ordinary chat" });
    await act(async () => editorProps.onSubmit({ queue: false }));
    expect(onSend).toHaveBeenCalledTimes(1);
    await updateComposer({ sessionId: "synthetic-session", draft: "make it slower" });
    await act(async () => editorProps.onSubmit({ queue: false }));
    expect(edit).toHaveBeenCalledTimes(2);
    expect(props.onDraftChange).toHaveBeenCalledTimes(1);
  } finally {
    if (old) Object.defineProperty(window, "sessionStorage", old);
    else Reflect.deleteProperty(window, "sessionStorage");
  }
});

test("pasted HyperFrames tag alone never selects a local tool or falls through to the queue", async () => {
  const edit = mock(noop), onSend = mock(noop), onQueue = mock(noop);
  await render({ draft: `${hfTag} sunrise`, onSendHyperFrames: edit, onSend, onQueue });
  expect(hfMenu().props["aria-checked"]).toBe(false);
  await act(async () => editorProps.onSubmit({ queue: false }));
  await updateComposer({ busy: true });
  await act(async () => editorProps.onSubmit({ queue: true }));
  expect(edit).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
  expect(onQueue).not.toHaveBeenCalled();
  await updateComposer({ busy: false });
  await act(async () => hfMenu().props.onClick());
  expect(props.onDraftChange).not.toHaveBeenCalled();
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(edit).toHaveBeenCalledTimes(1);
});

test("a late HyperFrames admission cannot undo a switch to another plugin", async () => {
  let finish!: () => void;
  const edit = mock(() => new Promise<void>(resolve => { finish = resolve; }));
  const motion = mock(noop);
  await render({ draft: "sunrise", onSendHyperFrames: edit, onSendMotionChat: motion });
  await act(async () => row(t("navigation.jugglemotion")).props.onClick());
  await insertHyperFrames();
  let pending!: Promise<void>;
  await act(async () => { pending = editorProps.onSubmit({ queue: false }); });
  await act(async () => renderer.root.findByProps({ "aria-haspopup": "menu" }).props.onClick());
  await act(async () => row(t("navigation.jugglemotion")).props.onClick());
  await act(async () => motionRow()!.props.onClick());
  expect(props.onDraftChange).toHaveBeenLastCalledWith(props.draft.replace(hfTag, ""));
  await updateComposer({ draft: "storyboard" });
  await act(async () => { finish(); await pending; });
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(motion).toHaveBeenCalledTimes(1);
  expect(edit).toHaveBeenCalledTimes(1);
});

test("HyperFrames delegates the draft to the session and keeps the selection after rejection", async () => {
  const onSend = mock(noop);
  const onSendHyperFrames = mock(async () => { throw new Error("blocked"); });
  await render({ draft: "  a blue title  ", onSend, onSendHyperFrames });
  await insertHyperFrames();
  expect(onSendHyperFrames).not.toHaveBeenCalled();
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(onSendHyperFrames.mock.calls).toEqual([[]]);
  expect(props.onDraftChange).toHaveBeenCalledTimes(1);
  expect(props.draft).toContain(hfTag);
  expect(renderer.root.findAllByProps({ role: "alert" })).toHaveLength(0);
  const success = mock(noop);
  await updateComposer({ onSendHyperFrames: success });
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(success).toHaveBeenCalledTimes(1);
  await updateComposer({ draft: 'change the title' });
  await act(async () => editorProps.onSubmit({queue:false}));
  expect(success).toHaveBeenCalledTimes(2);
  expect(props.onDraftChange).toHaveBeenCalledTimes(1);
  expect(onSend).not.toHaveBeenCalled();
});

test("HyperFrames admission suppresses duplicates without chip progress and preserves the next draft", async () => {
  let finish!: () => void;
  const onSendHyperFrames = mock(() => new Promise<void>(resolve => { finish = resolve; }));
  await render({ draft: "blue title", onSendHyperFrames });
  await insertHyperFrames();
  let pending!: Promise<void>;
  await act(async () => { pending = sendButton().props.onClick(); });
  expect(sendButton().props.disabled).toBe(false);
  expect(renderer.root.findAllByProps({ role: "status" })).toHaveLength(0);
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(onSendHyperFrames).toHaveBeenCalledTimes(1);
  await updateComposer({ draft: "next draft" });
  await act(async () => { finish(); await pending; });
  expect(props.draft).toBe('next draft');
  await updateComposer({ sessionId: "other" });
  expect(renderer.root.findAllByProps({ "data-testid": "composer-hyperframes-selection" })).toHaveLength(0);
  expect(props.onDraftChange).toHaveBeenCalledTimes(1);
});

test("running HyperFrames keeps edits out of ordinary chat and queue and uses normal stop and double Escape", async () => {
  const onSendHyperFrames = mock(noop);
  const onStop = mock(noop), onSend = mock(noop), onQueue = mock(noop), onSteer = mock(noop);
  await render({ draft: "blue title", onSendHyperFrames, onStop, onSend, onQueue, onSteer });
  await insertHyperFrames();
  await act(async () => sendButton().props.onClick());
  await updateComposer({ draft: "next draft", busy: true });
  await act(async () => editorProps.onSubmit({ queue: false }));
  await act(async () => editorProps.onSubmit({ queue: true }));
  expect(onSendHyperFrames).toHaveBeenCalledTimes(1);
  expect(onSend).not.toHaveBeenCalled();
  expect(onQueue).not.toHaveBeenCalled();
  expect(onSteer).not.toHaveBeenCalled();
  await act(async () => renderer.root.findByProps({ title: t("composer.stop") }).props.onClick());
  await key("Escape");
  expect(onStop).toHaveBeenCalledTimes(1);
  await key("Escape");
  expect(onStop).toHaveBeenCalledTimes(2);
  await updateComposer({ busy: false, submissionDisabled: false });
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(onSendHyperFrames).toHaveBeenCalledTimes(2);
  expect(onSend).not.toHaveBeenCalled();
});

test("Office plugins are local opt-in entries that send only the selected format", async () => {
  const onSend = mock(noop), onQueue = mock(noop), onSendOffice = mock(async (_kind: string) => {});
  await render({ draft: "Create a budget workbook", onSend, onQueue, onSendOffice });
  const plugins = renderer.root.findAllByType("section").find(node => node.findAllByType("div").some(div => div.children.includes(t("composer.plus_menu_section_plugins"))));
  const officeRow = (kind: "docx" | "xlsx" | "pptx") => plugins?.findAllByProps({ role: "menuitemcheckbox" }).find(item => item.findAllByType("span").some(span => span.children.includes(t(`composer.office_${kind}`))));
  for (const kind of ["docx", "xlsx", "pptx"] as const) expect(officeRow(kind)?.props["aria-checked"]).toBe(false);
  expect(row("Create presentation")).toBeUndefined();
  await act(async () => officeRow("xlsx")!.props.onClick());
  expect(onSendOffice).not.toHaveBeenCalled();
  expect(renderer.root.findAllByProps({ role: "dialog" })).toHaveLength(0);
  expect(props.onDraftChange).toHaveBeenCalledWith("Create a budget workbook [extension jw-office:xlsx] ");
  expect(props.onRegisterCapability).not.toHaveBeenCalled();
  await updateComposer({ draft: "Create a budget workbook [extension jw-office:xlsx] " });
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(onSendOffice).toHaveBeenCalledWith("xlsx");
  expect(onSend).not.toHaveBeenCalled();
  expect(onQueue).not.toHaveBeenCalled();
});

test("Office plugin menu names follow a live language change", async () => {
  const original = getLocaleSnapshot();
  try {
    setLocale("en");
    await render({ onSendOffice: async () => {} });
    const labels = () => renderer.root.findAllByProps({ role: "menuitemcheckbox" }).flatMap(row => row.findAllByType("span").flatMap(span => span.children));
    expect(labels()).toEqual(expect.arrayContaining(["Documents", "Spreadsheets", "Presentations"]));
    await act(async () => { setLocale("zh"); });
    expect(labels()).toEqual(expect.arrayContaining(["文档", "电子表格", "演示文稿"]));
    expect(labels()).not.toContain("Documents");
  } finally {
    await act(async () => { setLocale(original); });
  }
});

test("removing an Office inline tag restores normal send and switching format preserves draft text", async () => {
  const onSend = mock(noop), onSendOffice = mock(async () => {});
  await render({ draft: "Write [extension jw-office:docx] a report", onSend, onSendOffice });
  const officeRow = (kind: string) => renderer.root.findAllByProps({ role: "menuitemcheckbox" }).find(item => item.findAllByType("span").some(span => span.children.includes(t(`composer.office_${kind}`))));
  expect(officeRow("docx")?.props["aria-checked"]).toBe(true);
  await act(async () => officeRow("pptx")!.props.onClick());
  expect(props.onDraftChange).toHaveBeenCalledWith("Write [extension jw-office:pptx] a report");
  await updateComposer({ draft: "[extension jw-office:pptx] " });
  expect(sendButton().props.disabled).toBe(true);
  await updateComposer({ draft: "Write a report" });
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSendOffice).not.toHaveBeenCalled();
});

test("Office entries are absent without a local handler and in the restricted host", async () => {
  await render({ restrictedHost: true, onSendOffice: async () => {} });
  const mentionsOffice = () => renderer.root.findAllByProps({ role: "menuitemcheckbox" }).some(item => item.findAllByType("span").some(span => span.children.includes(t("composer.office_docx"))));
  expect(mentionsOffice()).toBe(false);
  await updateComposer({ restrictedHost: false, onSendOffice: undefined });
  expect(mentionsOffice()).toBe(false);
});

test("Motion is an opt-in plugin with a clearable selection and no dialog", async () => {
  const onSend = mock(noop), onSendMotionChat = mock(noop);
  await render({ draft: "Keep this draft", onSend });
  expect(motionRow()).toBeUndefined();
  await updateComposer({ onSendMotionChat });
  const entry = motionRow()!;
  const section = renderer.root.findAllByType("section").find((node) => node.findAllByType("div").some((div) => div.children.includes(t("composer.plus_menu_section_plugins"))));
  expect(section?.findAllByProps({ role: "menuitemcheckbox" })).toContain(entry);
  expect(entry.props["aria-checked"]).toBe(false);
  expect(entry.findByProps({ "data-jugglemotion-rail-icon": "outline" }).props.className).toContain("size-[18px]");
  await act(async () => entry.props.onClick());
  expect(renderer.root.findAllByProps({ role: "menu" })).toHaveLength(0);
  expect(renderer.root.findAllByProps({ role: "dialog" })).toHaveLength(0);
  expect(props.onDraftChange).not.toHaveBeenCalled();
  await act(async () => { renderer.root.findByProps({ "aria-haspopup": "menu" }).props.onClick(); });
  expect(motionRow()?.props["aria-checked"]).toBe(true);
  expect(motionRow()?.findByProps({ "data-jugglemotion-rail-icon": "active" })).toBeDefined();
  await key("Escape");
  await act(async () => motionChipClear().props.onClick());
  expect(motionChipClear()).toBeUndefined();
  await act(async () => sendButton().props.onClick());
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSendMotionChat).not.toHaveBeenCalled();
});

for (const submitVia of ["Enter", "click"] as const) {
  test(`Motion ${submitVia} submits the current draft once and clears only on acceptance`, async () => {
    let accept!: () => void;
    const onSendMotionChat = mock(() => new Promise<void>((resolve) => { accept = resolve; }));
    const onSend = mock(noop), onQueue = mock(noop);
    const submit = () => submitVia === "Enter" ? editorProps.onSubmit({ queue: false }) : sendButton().props.onClick();
    await render({ onSendMotionChat, onSend, onQueue });
    await act(async () => motionRow()!.props.onClick());
    expect(sendButton().props.disabled).toBe(true);
    await act(async () => { void submit(); });
    expect(onSendMotionChat).not.toHaveBeenCalled();
    await updateComposer({ draft: "Create a storyboard", busy: true });
    await act(async () => editorProps.onSubmit({ queue: true }));
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSendMotionChat).not.toHaveBeenCalled();
    await updateComposer({ busy: false });
    await act(async () => { void submit(); void submit(); });
    expect(onSendMotionChat).toHaveBeenCalledTimes(1);
    expect(onSendMotionChat).toHaveBeenCalledWith();
    expect(onSend).not.toHaveBeenCalled();
    expect(motionChipClear()).toBeDefined();
    await act(async () => accept());
    expect(motionChipClear()).toBeUndefined();
    expect(props.onDraftChange).not.toHaveBeenCalled();
    await act(async () => submit());
    expect(onSend).toHaveBeenCalledTimes(1);
  });
}

test("Motion rejection keeps the selection, and entering Persistent mode restores the normal send path", async () => {
  const onSend = mock(noop), onSendMotionChat = mock(async () => { throw new Error("Submission rejected"); });
  await render({ draft: "Storyboard", onSend, onSendMotionChat });
  await act(async () => motionRow()!.props.onClick());
  await act(async () => sendButton().props.onClick());
  expect(onSendMotionChat).toHaveBeenCalledTimes(1);
  expect(motionChipClear()).toBeDefined();
  await updateComposer({ persistent: { minutes: 60 } });
  expect(motionChipClear()).toBeUndefined();
  await act(async () => editorProps.onSubmit({ queue: false }));
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSendMotionChat).toHaveBeenCalledTimes(1);
});

test("the open composer plugin menu follows Game Workshop installation and removal", async () => {
  let installedVersion: string | null = null;
  const bridge = {
    desktopPluginDevelopment: true,
    desktopPluginCatalog: async () => ({ configured: true, entries: [{ id: "jugglegame", name: "JuggleGame", version: "1.0.0", installedVersion }] }),
  };
  let refresh: (() => Promise<void>) | undefined;
  function CatalogRefreshProbe() {
    refresh = useDesktopPluginCatalog(window.__JUGGLEWORK_ELECTRON__).refresh;
    return null;
  }
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { configurable: true, value: bridge });
  let probe: TestRenderer.ReactTestRenderer | undefined;
  try {
    await render();
    await act(async () => { probe = TestRenderer.create(<CatalogRefreshProbe />); });
    expect(row("JuggleGame")).toBeUndefined();
    expect(row(t("navigation.jugglegame"))).toBeUndefined();
    installedVersion = "1.0.0";
    await act(async () => refresh!());
    expect(row(t("navigation.jugglegame"))).toBeDefined();
    expect(row("JuggleGame")).toBeUndefined();
    installedVersion = null;
    await act(async () => refresh!());
    expect(row(t("navigation.jugglegame"))).toBeUndefined();
  } finally {
    await act(async () => probe?.unmount());
    Reflect.deleteProperty(window, "__JUGGLEWORK_ELECTRON__");
  }
});
test("Website Clone contributes a local skill draft without sending", async () => {
  const previousLocale = getLocaleSnapshot();
  const onSend = mock();
  const bridge = Object.getOwnPropertyDescriptor(window, "__JUGGLEWORK_ELECTRON__");
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { configurable: true, value: {
    desktopPluginCatalog: async () => ({ configured: true, entries: [{ id: "web-clone", name: "Website Clone", version: "1.0.0", installedVersion: "1.0.0" }] }),
  } });
  try {
    setLocale("zh");
    await render({ onSend });
    // react-test-renderer does not mount a Lexical editor ref; the composer uses its draft fallback.
    await act(async () => row("网站复刻").props.onClick());
    expect(props.onDraftChange).toHaveBeenCalledWith("[skill web-clone] ");
    expect(props.onRegisterCapability).toHaveBeenCalledWith({
      kind: "skill", name: "web-clone", displayName: "网站复刻", prompt: "Load [skill web-clone] and follow its instructions.",
    });
    expect(onSend).not.toHaveBeenCalled();
  } finally {
    setLocale(previousLocale);
    if (bridge) Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", bridge);
    else Reflect.deleteProperty(window, "__JUGGLEWORK_ELECTRON__");
  }
});

test("Website Clone follows install and uninstall and stays hidden in unsupported contexts", async () => {
  const bridge = Object.getOwnPropertyDescriptor(window, "__JUGGLEWORK_ELECTRON__");
  let installedVersion: string | null = null;
  let refresh: (() => Promise<void>) | undefined;
  let probe: TestRenderer.ReactTestRenderer | undefined;
  function Probe() {
    refresh = useDesktopPluginCatalog(window.__JUGGLEWORK_ELECTRON__).refresh;
    return null;
  }
  try {
    Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { configurable: true, value: {
      desktopPluginCatalog: async () => ({ configured: true, entries: [{ id: "web-clone", name: "Website Clone", version: "1.0.0", installedVersion }] }),
    } });
    await render();
    await act(async () => { probe = TestRenderer.create(<Probe />); });
    expect(row(t("web_clone.title"))).toBeUndefined();
    installedVersion = "1.0.0";
    await act(async () => refresh!());
    expect(row(t("web_clone.title"))).toBeDefined();
    for (const flags of [{ isRemoteWorkspace: true }, { isSandboxWorkspace: true }, { restrictedHost: true }]) {
      await act(async () => renderer.update(<ReactSessionComposer {...props} {...flags} />));
      expect(row(t("web_clone.title"))).toBeUndefined();
    }
    await act(async () => renderer.update(<ReactSessionComposer {...props} />));
    installedVersion = null;
    await act(async () => refresh!());
    expect(row(t("web_clone.title"))).toBeUndefined();
  } finally {
    await act(async () => probe?.unmount());
    if (bridge) Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", bridge);
    else Reflect.deleteProperty(window, "__JUGGLEWORK_ELECTRON__");
  }
});

async function key(key: string) {
  await act(async () => {
    renderer.root.findAllByType("div").find((node) => node.props.onKeyDownCapture)!.props.onKeyDownCapture({
      key, nativeEvent: {}, preventDefault: noop,
    });
  });
}

test("installed unavailable connectors show safe reasons and reject mouse, Enter and Tab activation", async () => {
  const statuses: McpStatusMap = {
    ready: { status: "connected" }, auth: { status: "needs_auth" },
    registration: { status: "needs_client_registration", error: "synthetic-private-detail" },
    failed: { status: "failed", error: "synthetic-private-detail" }, disabled: { status: "disabled" },
    "config-off": { status: "connected" }, "workspace-off": { status: "connected" },
    missing: { status: "not_installed" }, setup: { status: "not_configured" },
  };
  const servers: McpServerEntry[] = [...Object.keys(statuses), "pending"].map((name) => ({
    name, source: "config.global", workspaceEnabled: name !== "workspace-off",
    config: { type: "remote", enabled: name !== "config-off", url: "https://synthetic-private-url.example/mcp" },
  }));
  servers.push({ name: "uninstalled", origin: "local", config: { type: "remote" } });
  await render({ mcpServers: selectComposerInstalledMcpEntries(servers), mcpStatuses: statuses });
  expect(row("uninstalled")).toBeUndefined();
  expect(JSON.stringify(renderer.toJSON())).not.toContain("synthetic-private");
  for (const entry of servers.filter((entry) => entry.name !== "ready" && entry.name !== "uninstalled")) {
    const button = row(entry.name);
    expect(button.props.disabled).toBe(true);
    expect(button.props.title).toBeTruthy();
    // Direct invocation also verifies the guard behind native disabled buttons.
    await act(async () => { button.props.onClick(); button.props.onMouseEnter(); });
    await key("Enter");
    await key("Tab");
  }
  expect(props.onDraftChange).not.toHaveBeenCalled();
  expect(props.onRegisterCapability).not.toHaveBeenCalled();
  expect(props.onInsertMention).not.toHaveBeenCalled();
  expect(row("failed").props.title).toBe(t("mcp.readiness_disconnected"));
  expect(row("workspace-off").props.title).toBe(t("connect.workspace_disabled_here"));
  expect(row("ready").props.disabled).toBe(false);
  await act(async () => { row("ready").props.onClick(); });
  expect(props.onRegisterCapability).toHaveBeenCalledTimes(1);
});

for (const activation of ["click", "Enter", "Tab"] as const) {
  test(`management works with an empty inventory via ${activation}`, async () => {
    const open = mock(noop);
    await render({ onOpenSettings: open });
    expect(JSON.stringify(renderer.toJSON())).toContain(t("composer.plus_menu_no_mcp"));
    const manage = row(t("composer.plus_menu_manage_connectors"));
    expect(manage.props.disabled).toBe(false);
    if (activation === "click") {
      await act(async () => { manage.props.onClick(); });
    } else {
      // The management action is the last row in the shared keyboard order.
      await key("ArrowUp");
      await key(activation);
    }
    expect(open).toHaveBeenCalledTimes(1);
    expect(renderer.root.findAllByProps({ role: "menu" })).toHaveLength(0);
  });
}

test("no management action is rendered without a settings callback", async () => {
  await render();
  expect(row(t("composer.plus_menu_manage_connectors"))).toBeUndefined();
});

test("failed inventory refresh keeps known installed rows but clears stale readiness", async () => {
  await render({
    mcpServers: [{ name: "known", source: "config.global", config: { type: "remote" } }],
    mcpStatuses: { known: { status: "connected" } },
    listMcp: async () => { throw new Error("synthetic-private-detail"); },
  });
  expect(row("known").props.disabled).toBe(true);
  expect(row("known").props.title).toBe(t("mcp.readiness_pending_hint"));
  await act(async () => { row("known").props.onClick(); });
  expect(props.onRegisterCapability).not.toHaveBeenCalled();
});

for (const activation of ["Enter", "Tab"] as const) {
  test(`live readiness changes guard ${activation} without hiding the installed row`, async () => {
    await render({
      mcpServers: [{ name: "changing", source: "config.project", config: { type: "remote" } }],
      mcpStatuses: { changing: { status: "connected" } },
    });
    await key("ArrowUp");
    props = { ...props, mcpStatuses: { changing: { status: "needs_auth" } } };
    await act(async () => { renderer.update(<ReactSessionComposer {...props} />); });
    expect(row("changing").props.disabled).toBe(true);
    await key(activation);
    expect(props.onRegisterCapability).not.toHaveBeenCalled();
    props = { ...props, mcpStatuses: { changing: { status: "connected" } } };
    await act(async () => { renderer.update(<ReactSessionComposer {...props} />); });
    expect(row("changing").props.disabled).toBe(false);
    await key(activation);
    expect(props.onRegisterCapability).toHaveBeenCalledTimes(1);
    expect(renderer.root.findAllByProps({ role: "menu" })).toHaveLength(0);
  });
}

test("image mode confirms existing references explicitly and closes without sending or mutating text", async () => {
  const onImageGenerationChange = mock(), onDisableImageGeneration = mock(), onSend = mock();
  const model = { providerID: "fixture", modelID: "image" };
  const imageGeneration = { sessionImageJobs: true, model, modelName: "Image", providerName: "Fixture",
    style: "auto" as const, aspectRatio: "auto" as const, pendingReferences: ["one"] };
  const file = new File(["fixture"], "one.png", { type: "image/png" });
  await render({
    imageGeneration, imageGenerationModels: [{ ...model, modelName: "Image", providerName: "Fixture", sessionImageJobs: true }],
    attachments: [{ id: "one", name: file.name, mimeType: file.type, file, kind: "image", size: file.size }],
    draft: "Keep this text", imageIssue: "image.confirm", submissionDisabled: true,
    onImageGenerationChange, onDisableImageGeneration, onSend,
  });
  const confirm = renderer.root.findAllByType("button").find(button => button.children.includes(t("image.confirmAll")))!;
  await act(async () => confirm.props.onClick());
  expect(onImageGenerationChange).toHaveBeenCalledWith({ ...imageGeneration, pendingReferences: [] });
  await act(async () => renderer.root.findByProps({ "aria-label": t("composer.image_generation_close") }).props.onClick());
  expect(onDisableImageGeneration).toHaveBeenCalledTimes(1);
  expect(onSend).not.toHaveBeenCalled();
  expect(props.onDraftChange).not.toHaveBeenCalled();
});
