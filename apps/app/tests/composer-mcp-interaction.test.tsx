/** @jsxImportSource react */
import type { ComponentProps, ReactNode } from "react";
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import type { McpServerEntry, McpStatusMap } from "../src/app/types";
import { t } from "../src/i18n";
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
  isJuggleWorkExtensionHidden: () => true,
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
Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

const noop = () => {};
const emptyList = async () => [];
let renderer: TestRenderer.ReactTestRenderer;
let props: Props;
afterEach(async () => { await act(async () => renderer?.unmount()); });

async function render(overrides: Partial<Props> = {}) {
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
const motionRow = () => renderer.root.findAllByProps({ role: "menuitemcheckbox" }).find((item) => item.findAllByType("span").some((span) => span.children.includes(t("navigation.jugglemotion"))));
const motionChipClear = () => renderer.root.findAllByProps({ "aria-label": t("composer.motion_chat_clear") })[0];
const sendButton = () => renderer.root.findByProps({ title: t("composer.run_task") });

async function updateComposer(overrides: Partial<Props>) {
  props = { ...props, ...overrides };
  await act(async () => { renderer.update(<ReactSessionComposer {...props} />); });
}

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

test("Motion rejection keeps the selection, and entering Goal mode restores the normal send path", async () => {
  const onSend = mock(noop), onSendMotionChat = mock(async () => { throw new Error("Submission rejected"); });
  await render({ draft: "Storyboard", onSend, onSendMotionChat });
  await act(async () => motionRow()!.props.onClick());
  await act(async () => sendButton().props.onClick());
  expect(onSendMotionChat).toHaveBeenCalledTimes(1);
  expect(motionChipClear()).toBeDefined();
  await updateComposer({ goalMode: true });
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
