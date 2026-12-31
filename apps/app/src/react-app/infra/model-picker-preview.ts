import { useSyncExternalStore } from "react";
import { isChatSelectableProviderModel } from "@jugglework/types/media-generation";
import type { DenOrgLlmProvider } from "../../app/lib/den";
import { readDenSettings, readDenUserId } from "../../app/lib/den";
import { managedProviderEpoch, managedProviderSwitchPending, useManagedProviderEpoch } from "../../app/lib/managed-provider-scope";
import { isDesktopModelBlocked, type DesktopAppRestrictionChecker } from "../../app/cloud/desktop-app-restrictions";

// Deliberately not a ModelOption or ProviderListResponse: these are labels only.
export type PickerPreview = { providerID: string; providerName: string; modelID: string; title: string };
type Inventory = { connected: readonly string[]; all: ReadonlyArray<{ id: string; models: Record<string, unknown> }> };

export function previewRows(providers: readonly DenOrgLlmProvider[], inventory: Inventory): PickerPreview[] {
  const rows: PickerPreview[] = [];
  for (const p of providers) {
    if (!/^lpr_/i.test(p.id) || !p.name.trim() || p.enabled === false || p.source === "jugglework" || p.providerId.trim().toLowerCase() === "jugglework") continue;
    if (!inventory.connected.includes(p.id)) continue;
    const engine = inventory.all.find((item) => item.id === p.id);
    for (const m of p.models) {
      if (!m.id.trim() || !m.name.trim() || !engine || !Object.hasOwn(engine.models, m.id) || !engine.models[m.id]) continue;
      if (isChatSelectableProviderModel(m.config) && isChatSelectableProviderModel(engine.models[m.id])) {
        rows.push({ providerID: p.id, providerName: p.name, modelID: m.id, title: m.name });
      }
    }
  }
  return rows;
}

// Only workspace-mounted OpenCode endpoints on the same verified server can share labels.
export function previewServer(endpoint: string) {
  try {
    const u = new URL(endpoint);
    const match = /^(.*)\/workspace\/[^/]+\/opencode\/?$/.exec(u.pathname);
    return match && /^https?:$/.test(u.protocol) && !u.username && !u.password && !u.search && !u.hash
      ? u.origin + match[1] : null;
  } catch { return null; }
}

function scope(server: string | null) {
  if (!server || managedProviderSwitchPending()) return null;
  const settings = readDenSettings();
  const user = readDenUserId();
  return settings.authToken?.trim() && settings.baseUrl && settings.activeOrgId && user
    ? JSON.stringify([server, settings.baseUrl, settings.apiBaseUrl, settings.activeOrgId, user, managedProviderEpoch()]) : null;
}

// One volatile snapshot. Invalidation also fences syncs that began before a deletion.
const empty: readonly PickerPreview[] = [];
let snapshot: { key: string; rows: readonly PickerPreview[] } | null = null;
let revision = 0;
// Don't retain the Den response (it contains configuration). A newer grant read
// supersedes an in-flight synchronization, including before the first publication.
let latestGrants = new WeakSet<readonly DenOrgLlmProvider[]>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export function clearPickerPreview() {
  revision++;
  snapshot = null;
  for (const fn of listeners) fn();
}
export function beginPickerPreview(server: string) {
  const captured = ++revision;
  const endpoint = previewServer(`${server.replace(/\/+$/, "")}/workspace/_/opencode`);
  const key = scope(endpoint);
  return (providers: readonly DenOrgLlmProvider[], inventory: Inventory) => {
    if (!key || captured !== revision || key !== scope(endpoint) || !latestGrants.has(providers)) return;
    snapshot = { key, rows: previewRows(providers, inventory) };
    for (const fn of listeners) fn();
  };
}

// A fresh Den response may revoke a model even if workspace reconciliation later fails.
export function reconcilePickerPreviewGrants(providers: readonly DenOrgLlmProvider[]) {
  latestGrants = new WeakSet([providers]);
  if (!snapshot) return;
  if (snapshot.rows.some(row => !providers.some(p => p.id === row.providerID && p.enabled !== false &&
    p.name === row.providerName && p.models.some(m => m.id === row.modelID && m.name === row.title && isChatSelectableProviderModel(m.config))))) {
    clearPickerPreview();
  }
}

export function readPickerPreview(endpoint: string) {
  return snapshot && snapshot.key === scope(previewServer(endpoint)) ? snapshot.rows : empty;
}

export function usePickerPreview(input: {
  endpoint: string; waiting: boolean; allowedModels: readonly string[]; checkRestriction: DesktopAppRestrictionChecker;
}) {
  useManagedProviderEpoch();
  const rows = useSyncExternalStore(subscribe, () => input.waiting ? readPickerPreview(input.endpoint) : empty, () => empty);
  return rows.filter((model) => !isDesktopModelBlocked({ model, allowedModels: input.allowedModels, checkRestriction: input.checkRestriction }));
}
