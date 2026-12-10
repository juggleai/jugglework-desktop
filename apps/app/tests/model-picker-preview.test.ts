import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPreviewList } from "../src/components/model-preview-list";
import type { DenOrgLlmProvider } from "../src/app/lib/den";
import { beginPickerPreview, clearPickerPreview, previewRows, readPickerPreview, reconcilePickerPreviewGrants } from "../src/react-app/infra/model-picker-preview";

const model = { id: "approved", name: "Cloud Title", config: { secret: "must not be copied" }, createdAt: null };
const grant: DenOrgLlmProvider = { id: "lpr_a", providerId: "vendor", name: "Org", source: "custom", models: [model],
  providerConfig: { apiKey: "never copy" }, hasApiKey: true, createdAt: null, updatedAt: null };
const engine = { connected: [grant.id], all: [{ id: grant.id, models: { approved: {}, private: {}, media: { capabilities: { output: { video: true } } } } }] };
const row = { providerID: "lpr_a", providerName: "Org", modelID: "approved", title: "Cloud Title" };
const original = Object.getOwnPropertyDescriptor(globalThis, "window");
afterEach(() => {
  clearPickerPreview();
  if (original) Object.defineProperty(globalThis, "window", original);
  else Reflect.deleteProperty(globalThis, "window");
});

test("projects named chat grants only; never copies provider config, project-only models or credentials", () => {
  expect(previewRows([{ ...grant, models: [model, { ...model, id: "absent" }, { ...model, id: "private", name: " " }, { ...model, id: "media" }] }], engine)).toEqual([row]);
  expect(previewRows([{ ...grant, enabled: false }], engine)).toEqual([]);
  expect(previewRows([grant], { ...engine, connected: [] })).toEqual([]);
});

test("only the same member, deployment, organization and host can read a preview; revocation fences in-flight writes", () => {
  const store: Record<string, string> = { "jugglework.den.authToken": "test", "jugglework.den.activeOrgId": "org", "jugglework.den.userId": "user", "jugglework.den.baseUrl": "https://org.example" };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem: (k: string) => store[k] ?? null } } });
  const host = "https://server.example/prefix";
  const target = host + "/workspace/new/opencode";
  const grants = [grant];
  const publish = beginPickerPreview(host);
  reconcilePickerPreviewGrants(grants);
  publish(grants, engine);
  expect(readPickerPreview(target)).toEqual([row]);
  for (const key of Object.keys(store)) {
    const old = store[key];
    store[key] = key.endsWith("authToken") ? "" : "https://other.example";
    expect(readPickerPreview(target)).toEqual([]);
    store[key] = old;
  }
  expect(readPickerPreview(target.replace("/prefix", "/other"))).toEqual([]);
  expect(readPickerPreview(target + "?token=test")).toEqual([]);
  const stale = beginPickerPreview(host);
  reconcilePickerPreviewGrants([]);
  stale(grants, engine);
  expect(readPickerPreview(target)).toEqual([]);
});

test("preview search renders labels without selectable controls", () => {
  const render = (query: string) => renderToStaticMarkup(createElement(ModelPreviewList, { rows: [row], query }));
  expect(render("APPROVED")).toContain("Cloud Title");
  expect(render("Org")).not.toMatch(/<button|tabindex|role="option"/i);
  expect(render("missing")).toBe("");
});
