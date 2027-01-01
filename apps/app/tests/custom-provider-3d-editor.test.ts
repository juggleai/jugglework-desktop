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
