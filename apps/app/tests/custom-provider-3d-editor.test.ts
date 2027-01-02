import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { CustomProviderConnectInput } from "../src/react-app/domains/connections/provider-auth/provider-auth-modal";
import {
  buildCustomProviderConfig,
  customProviderInputFromConfigContent,
  formatConfigWithCustomProvider,
  TOKENHUB_BASE_URL,
  type CustomProviderInput,
} from "../src/react-app/domains/connections/provider-auth/custom-provider-config";

// Keep the real modal state and event handlers, replacing DOM portals and controls.
mock.module("@/app/utils", () => ({ isDesktopRuntime: () => true }));
mock.module("@/i18n", () => ({ t: (key: string) => key }));
mock.module("@/components/ui/sonner", () => ({ toast: { success: () => {} } }));
mock.module("@/components/ui/dialog", () => ({
  Dialog: "div", DialogClose: "div", DialogContent: "div", DialogDescription: "div",
  DialogFooter: "div", DialogHeader: "div", DialogTitle: "div",
}));
mock.module("@/components/ui/button", () => ({ Button: "button" }));
mock.module("@/components/ui/radio-group", () => ({ RadioGroup: "fieldset", RadioGroupItem: "input" }));
mock.module("@/components/ui/select", () => ({
  Select: "select", SelectContent: "div", SelectItem: "option", SelectTrigger: "div", SelectValue: "span",
}));
mock.module("@/components/ui/checkbox", () => ({ Checkbox: "input" }));
mock.module("@/components/ui/popover", () => ({ Popover: "div", PopoverTrigger: "button", PopoverContent: "div" }));
mock.module("../src/react-app/design-system/text-input", () => ({ TextInput: "input" }));
mock.module("../src/react-app/design-system/provider-icon", () => ({ ProviderIcon: "span" }));
const { default: ProviderAuthModal } = await import("../src/react-app/domains/connections/provider-auth/provider-auth-modal");

let renderer: ReactTestRenderer;
const previousActEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(() => { Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment); });
afterEach(() => { act(() => renderer.unmount()); });

function mount(customProviderDraft?: CustomProviderInput) {
  const submissions: CustomProviderConnectInput[] = [];
  act(() => {
    renderer = create(createElement(ProviderAuthModal, {
      open: true, loading: false, submitting: false, error: null, customProviderDraft,
      providers: [], connectedProviderIds: [], authMethods: {}, onClose() {},
      onConnectCustomProvider: async (input) => { submissions.push(input); },
      onSelect: async () => { throw Error("Unexpected provider selection"); },
      onSubmitApiKey: async () => {}, onConnectCloudProvider: async () => {}, onSubmitOAuth: async () => ({ connected: false }),
    }));
  });
  return submissions;
}

const field = (label: string) => renderer.root.findByProps({ label }).props;
const shows = (text: string) => renderer.root.findAll(node => node.children.includes(text)).length > 0;
function click(label: string) {
  const button = renderer.root.findAllByType("button").find((node) =>
    node.props["aria-label"] === label || node.children.includes(label));
  expect(button).toBeDefined();
  expect(button!.props.disabled).not.toBe(true);
  act(() => { button!.props.onClick(); });
}
function choose3D() {
  click("providers.custom_model_add");
  act(() => renderer.root.findByType("fieldset").props.onValueChange("3d"));
}

test("the custom editor adds, reopens, edits and deletes a 3D model without changing its sibling", () => {
  const submissions = mount();
  act(() => renderer.root.findByType("button").props.onClick());
  act(() => field("providers.custom_name_label").onChange({ currentTarget: { value: "TokenHub" } }));
  choose3D();
  expect(field("providers.custom_base_url_label")).toMatchObject({ value: TOKENHUB_BASE_URL, disabled: true });
  click("common.cancel");
  expect(field("providers.custom_base_url_label")).toMatchObject({ value: "", disabled: false });
  choose3D();
  expect(renderer.root.findByType("select").props.value).toBe("hy-3d-3.6-flash");
  click("common.save");
  click("providers.custom_model_add");
  act(() => field("providers.custom_model_id_label").onChange({ currentTarget: { value: "chat" } }));
  click("common.save");
  click("providers.custom_submit");
  const input = submissions[0];
  expect(input.baseUrl).toBe(TOKENHUB_BASE_URL);
  expect(input.models[0]).toMatchObject({ id: "hy-3d-3.6-flash", chat: false,
    threeDGeneration: { protocol: "tencent-tokenhub-3d", textTo3D: true, imageTo3D: true } });
  const raw = formatConfigWithCustomProvider("{}", input.providerId, buildCustomProviderConfig(input));
  act(() => renderer.unmount());
  const edits = mount(customProviderInputFromConfigContent(raw, input.providerId)!);
  click("common.edit");
  click("common.edit");
  expect(renderer.root.findByType("fieldset").props.value).toBe("3d");
  act(() => renderer.root.findByType("select").props.onValueChange("hy-3d-3.6"));
  const toggle = (index: number, selected: boolean) => act(() => renderer.root.findAllByType("input")
    .filter((node) => node.props.onCheckedChange)[index].props.onCheckedChange(selected));
  toggle(0, false);
  toggle(1, false);
  click("common.save");
  expect(renderer.root.findByType("select").props.value).toBe("hy-3d-3.6");
  toggle(1, true);
  click("common.save");
  click("providers.custom_edit_submit");
  expect(edits[0].models[0]).toEqual({ id: "hy-3d-3.6", name: "hy-3d-3.6", chat: false,
    threeDGeneration: { protocol: "tencent-tokenhub-3d", imageTo3D: true } });
  expect(edits[0].apiKey).toBe("");
  expect(edits[0].credentialEnv).toBe(input.credentialEnv);
  click("common.delete");
  click("providers.custom_edit_submit");
  expect(edits[1].models).toEqual([input.models[1]]);
});

test("selecting 3D on an existing non-Tencent provider never replaces its base URL or models", () => {
  const draft = { providerId: "relay", name: "Relay", baseUrl: "https://example.org/v1", models: [{ id: "chat", name: "Chat" }] };
  const submissions = mount(draft);
  click("common.edit");
  choose3D();
  click("common.save");
  expect(field("providers.custom_base_url_label").value).toBe(draft.baseUrl);
  click("common.cancel");
  click("providers.custom_edit_submit");
  expect(submissions[0]).toMatchObject(draft);
});

function fill(label: string, value: string) {
  act(() => field(`providers.${label}`).onChange({ currentTarget: { value } }));
}

function newAudioProvider(url: string) {
  const submissions = mount();
  act(() => renderer.root.findByType("button").props.onClick());
  fill("custom_name_label", "Studio");
  fill("custom_base_url_label", url);
  click("providers.custom_model_add");
  act(() => renderer.root.findByType("fieldset").props.onValueChange("audio"));
  fill("custom_model_id_label", "voice");
  return submissions;
}

test("audio editor saves manual presets and distinguishes preview from reusable designs", () => {
  const submissions = newAudioProvider("https://voice.example.org/v1");
  const protocol = (value: string) => act(() => renderer.root.findByType("select").props.onValueChange(value));
  const modes = () => field("providers.custom_audio_modes").options.map((option: { value: string }) => option.value);
  expect(modes()).toEqual(["text-to-speech"]);
  protocol("voicebox-native");
  expect(modes()).toEqual(["text-to-speech", "voice-clone"]);
  fill("custom_audio_voices", "old-profile");
  protocol("qwen3-voice-design");
  expect(modes()).toEqual(["text-to-speech", "voice-design"]);
  expect(field("providers.custom_audio_voices").value).toBe("");
  expect(field("providers.custom_audio_synthesis").hint).toBe("providers.custom_audio_preview_hint");
  fill("custom_audio_voices", " A, B，A");
  act(() => field("providers.custom_audio_formats").onChange(["wav"]));
  click("common.save");
  click("providers.custom_submit");
  expect(submissions).toHaveLength(0);
  fill("api_key_label", "synthetic");
  click("providers.custom_submit");
  const input = submissions[0];
  expect(input.models[0].audioGeneration).toEqual({ version: 1, protocol: "qwen3-voice-design",
    modes: ["text-to-speech", "voice-design"], formats: ["wav"], voices: ["A", "B"] });
  const raw = formatConfigWithCustomProvider("{}", input.providerId, buildCustomProviderConfig(input));
  act(() => renderer.unmount());
  const edits = mount(customProviderInputFromConfigContent(raw, input.providerId)!);
  click("common.edit");
  click("common.edit");
  expect(renderer.root.findByType("fieldset").props.value).toBe("audio");
  expect(field("providers.custom_audio_voices").value).toBe("A, B");
  fill("custom_audio_synthesis", "base");
  click("common.save");
  click("providers.custom_edit_submit");
  expect(edits[0]).toMatchObject({ apiKey: "", editing: true, credentialEnv: input.credentialEnv });
  expect(edits[0].models[0].audioGeneration).toEqual({ ...input.models[0].audioGeneration, synthesisModelID: "base" });
  click("common.edit");
  act(() => field("providers.custom_audio_modes").onChange(["text-to-speech"]));
  click("common.save");
  click("providers.custom_edit_submit");
  expect(edits[1].models[0].audioGeneration).toEqual({ ...input.models[0].audioGeneration, modes: ["text-to-speech"] });
});

test("official protocols switch models, hints and preset examples without keeping a paired model", () => {
  const submissions = newAudioProvider("https://example.org/v1");
  const choose = (index: number, value: string) => act(() => renderer.root.findAllByType("select")[index].props.onValueChange(value));
  choose(0, "qwen3-voice-design");
  fill("custom_audio_synthesis", "old-pair");
  fill("custom_audio_voices", "old-preset");
  choose(0, "bailian-cosyvoice");
  expect(field("providers.custom_base_url_label")).toMatchObject({ value: "https://example.org/v1", hint: "providers.custom_audio_bailian_hint" });
  expect(field("providers.custom_audio_voices")).toMatchObject({ value: "", placeholder: expect.stringContaining("long") });
  expect(renderer.root.findAllByProps({ label: "providers.custom_audio_synthesis" })).toHaveLength(0);
  expect(renderer.root.findAllByType("input").find(node => node.props.onCheckedChange)?.props).toMatchObject({ checked: true, disabled: true });
  click("common.save");
  expect(shows("providers.custom_audio_official_invalid")).toBe(true);
  fill("custom_audio_voices", "old-voice");
  choose(0, "minimax-speech");
  expect(field("providers.custom_base_url_label").hint).toBe("providers.custom_audio_minimax_hint");
  expect(field("providers.custom_audio_voices")).toMatchObject({ value: "", placeholder: expect.stringContaining("male-qn-qingse") });
  click("https://api.minimax.io");
  choose(1, "speech-2.6-turbo");
  fill("custom_audio_voices", "male-qn-qingse");
  click("common.save");
  expect(shows("providers.custom_audio_preview")).toBe(false);
  expect(shows("providers.custom_audio_no_auth")).toBe(false);
  fill("api_key_label", "synthetic");
  click("providers.custom_submit");
  expect(submissions[0].baseUrl).toBe("https://api.minimax.io");
  expect(submissions[0].models).toEqual([{ id: "speech-2.6-turbo", name: "speech-2.6-turbo", chat: false,
    audioGeneration: { version: 1, protocol: "minimax-speech", modes: ["text-to-speech", "voice-clone", "voice-design"],
      formats: ["mp3", "wav"], voices: ["male-qn-qingse"] } }]);
});

test("cancelling an official model discards the shortcut URL and keeps the provider draft", () => {
  newAudioProvider("https://example.org/v1");
  act(() => renderer.root.findByType("select").props.onValueChange("minimax-speech"));
  click("https://api.minimax.cn");
  expect(field("providers.custom_base_url_label").value).toBe("https://api.minimax.cn");
  click("common.cancel");
  expect(field("providers.custom_base_url_label").value).toBe("https://example.org/v1");
});

test("CosyVoice 3.5 removes presets and reopens as a single reusable model", () => {
  const submissions = newAudioProvider("");
  act(() => renderer.root.findByType("select").props.onValueChange("bailian-cosyvoice"));
  click("https://dashscope.aliyuncs.com");
  fill("custom_audio_voices", "preset");
  act(() => renderer.root.findAllByType("select")[1].props.onValueChange("cosyvoice-v3.5-plus"));
  expect(renderer.root.findAllByProps({ label: "providers.custom_audio_voices" })).toHaveLength(0);
  expect(shows("providers.custom_audio_no_presets")).toBe(true);
  click("common.save");
  fill("api_key_label", "synthetic");
  click("providers.custom_submit");
  const input = submissions[0];
  expect(input.models[0].audioGeneration?.voices).toBeUndefined();
  const raw = formatConfigWithCustomProvider("{}", input.providerId, buildCustomProviderConfig(input));
  act(() => renderer.unmount());
  const edits = mount(customProviderInputFromConfigContent(raw, input.providerId)!);
  expect(shows("providers.custom_audio_preview")).toBe(false);
  click("common.edit");
  click("common.edit");
  expect(renderer.root.findAllByType("select")[1].props.value).toBe("cosyvoice-v3.5-plus");
  expect(renderer.root.findAllByProps({ label: "providers.custom_audio_synthesis" })).toHaveLength(0);
  click("common.save");
  click("providers.custom_edit_submit");
  expect(edits[0].models).toEqual(input.models);
});

test("local audio needs an explicit opt-in before saving without a credential", () => {
  const submissions = newAudioProvider("http://127.0.0.1:8000/v1");
  click("common.save");
  click("providers.custom_submit");
  expect(submissions).toHaveLength(0);
  const checkbox = renderer.root.findAllByType("input").find(node => node.props.onCheckedChange)!;
  expect(checkbox.props.disabled).toBe(false);
  act(() => checkbox.props.onCheckedChange(true));
  click("providers.custom_submit");
  expect(submissions[0]).toMatchObject({ apiKey: "", credentialEnv: null, models: [{ chat: false, audioGeneration: { localNoAuth: true } }] });
});
