// Model picker modal state: lazy option loading (with "Recently added"
// provider flagging), open-event/localStorage triggers from the new-providers
// toast, and org-restriction filtering. Extracted verbatim from
// session-route.tsx; settings-route carries a sibling copy that should adopt
// this hook next.
import { useCallback, useEffect, useMemo, useState } from "react";
import { parseNormalizedModelCapabilities } from "@jugglework/types/media-generation";
import { isDesktopModelBlocked } from "@/app/cloud/desktop-app-restrictions";
import { readDenSettings } from "@/app/lib/den";
import { managedProviderSwitchPending, useManagedProviderEpoch } from "@/app/lib/managed-provider-scope";
import { pickerLoadState, type PickerLoadState } from "./model-picker-status";
import { usePickerPreview } from "@/react-app/infra/model-picker-preview";
import type { Client, ModelOption } from "@/app/types";
import {
  useCheckDesktopRestriction,
  useDesktopAllowedModels,
} from "@/react-app/domains/cloud/desktop-config-provider";
import {
  usePickerProviderItems,
  getChatSelectableModelEntries,
  useProviderListQuery,
} from "@/react-app/infra/provider-list-query";
import {
  openModelPickerEvent,
  pendingModelPickerProviderIdsKey,
} from "@/react-app/shell/new-providers-listener";

export type UseModelPickerInput = {
  client: Client | null;
  baseUrl: string;
  workspaceRoot: string;
  /** Called when the picker opens so callers can reconcile remote assignments. */
  onOpen: () => Promise<boolean>;
  /** Optional: surface option-load failures (settings shows a toast; the session route stays silent). */
  onLoadError?: (error: unknown) => void;
  /**
   * 是否响应全局打开事件（openModelPickerEvent / localStorage 待打开标记）。
   *
   * TIPS: 会话页与设置页（含应用页内嵌的设置面）都是常驻挂载、靠 display:none
   * 互切显隐的，它们的 useModelPicker 全都监听同一个 window 事件。若不门控，
   * 点一次"All models"会有多个一模一样的 ModelPickerModal 叠着打开，用户要
   * 关好几次。只有当前可见的挂载面才允许响应；默认 true（单独使用时行为不变）。
   */
  enabled?: boolean;
};

export function useModelPicker(input: UseModelPickerInput) {
  const { client, baseUrl, workspaceRoot, onOpen, onLoadError } = input;
  const enabled = input.enabled ?? true;
  const checkDesktopRestriction = useCheckDesktopRestriction();
  const allowedModels = useDesktopAllowedModels();

  const [open, setOpenState] = useState(false);
  const [compactOpen, setCompactOpenState] = useState(false);
  const [query, setQuery] = useState("");
  // Provider IDs that were just added — used to highlight them as
  // "Recently added" in the model picker even after they've been
  // marked as seen in localStorage.
  const [recentProviderIds, setRecentProviderIds] = useState<Set<string>>(new Set());
  const providerListQuery = useProviderListQuery({
    client,
    baseUrl,
    directory: workspaceRoot || undefined,
    enabled: open,
  });
  const epoch = useManagedProviderEpoch();
  const syncScope = useMemo(() => ({ client, baseUrl, workspaceRoot, epoch, onOpen }),
    [client, baseUrl, workspaceRoot, epoch, onOpen]);
  const [completed, setCompleted] = useState<{ scope: typeof syncScope; state: PickerLoadState } | null>(null);
  const setCompactOpen = useCallback((nextOpen: boolean) => {
    if (!nextOpen) setCompleted(null);
    setCompactOpenState(nextOpen);
  }, []);
  const setOpen = useCallback((nextOpen: boolean) => {
    if (!nextOpen) setCompleted(null);
    setOpenState(nextOpen);
  }, []);
  useEffect(() => {
    if ((!open && !compactOpen) || !client || managedProviderSwitchPending()) return;
    let active = true;
    const settings = readDenSettings();
    const expectsCloud = Boolean(settings.authToken?.trim() && settings.activeOrgId?.trim());
    void onOpen().then((confirmed) => {
      if (active) setCompleted({ scope: syncScope, state: confirmed || !expectsCloud ? "ready" : "error" });
    }, () => {
      if (active) setCompleted({ scope: syncScope, state: "error" });
    });
    return () => { active = false; };
  }, [open, compactOpen, client, onOpen, syncScope]);
  const syncState = completed?.scope === syncScope ? completed.state : "loading";
  const preview = usePickerPreview({ endpoint: baseUrl, allowedModels, checkRestriction: checkDesktopRestriction,
    waiting: open && Boolean(client && workspaceRoot) && providerListQuery.status === "pending" && syncState !== "error" });

  // Open model picker when the global toast's "Pick a new default?" is clicked
  useEffect(() => {
    if (!enabled) return;
    const handler = (event: Event) => {
      try {
        window.localStorage.removeItem(pendingModelPickerProviderIdsKey);
      } catch {}
      const detail = (event as CustomEvent<{ newProviderIds?: string[]; initialTab?: "default" | "available" }>).detail;
      const ids = detail?.newProviderIds;
      if (ids && ids.length > 0) {
        setRecentProviderIds(new Set(ids));
      }
      setOpen(true);
    };
    window.addEventListener(openModelPickerEvent, handler);
    return () => window.removeEventListener(openModelPickerEvent, handler);
  }, [enabled, setOpen]);

  useEffect(() => {
    if (!enabled) return;
    try {
      const raw = window.localStorage.getItem(pendingModelPickerProviderIdsKey);
      if (!raw) return;
      window.localStorage.removeItem(pendingModelPickerProviderIdsKey);
      const parsed = JSON.parse(raw);
      const ids = Array.isArray(parsed) ? parsed : parsed?.newProviderIds;
      if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) {
        setRecentProviderIds(new Set(ids));
      }
      setOpen(true);
    } catch {
      // Ignore malformed pending-picker state.
    }
  }, [enabled, setOpen]);

  // Surface option-load failures when requested. The provider query remains
  // subscribed while the picker is open, so a startup cloud import updates an
  // already-open picker instead of leaving it on the pre-import snapshot.
  useEffect(() => {
    if (providerListQuery.error) {
      onLoadError?.(providerListQuery.error);
    }
  }, [onLoadError, providerListQuery.error]);

  const pickerProviders = usePickerProviderItems(providerListQuery.data);
  const modelOptions = useMemo(() => {

    // Flag models from recently-added providers so they appear in the
    // "Recently added" section at the top of the picker.
    // Two sources: (1) providers not yet in the localStorage seen-set,
    // (2) providers passed via the openModelPickerEvent from the toast.
    let seenIds: Set<string>;
    try {
      const raw = window.localStorage.getItem("jugglework.seenProviderIds");
      seenIds = new Set(raw ? JSON.parse(raw) : []);
    } catch {
      seenIds = new Set();
    }

    const next: ModelOption[] = [];
    for (const provider of pickerProviders) {
      const isNew = !seenIds.has(provider.id) || recentProviderIds.has(provider.id);
      for (const [id, model] of getChatSelectableModelEntries(provider.models)) {
        const capabilities = parseNormalizedModelCapabilities(model);
        next.push({
          providerID: provider.id,
          modelID: id,
          title: model.name || id,
          description: provider.name,
          behaviorTitle: "Reasoning",
          behaviorLabel: "Default",
          behaviorDescription: "",
          behaviorValue: null,
          isFree: false,
          isConnected: true,
          isRecommended: isNew,
          providerSource: provider.source,
          capabilities,
          source:
            /^lpr_/i.test(provider.id) || provider.id.trim().toLowerCase() === "jugglework"
              ? ("cloud" as const)
              : undefined,
        });
      }
    }
    return next;
  }, [pickerProviders, recentProviderIds]);

  // Apply org-level restrictions (dev #1505) on top of the raw model list
  // so the picker never surfaces blocked options:
  //   - `allowZenModel` hides the built-in OpenCode provider entries when false
  //   - `allowCustomProviders` hides providers that OpenCode does not report
  //     as connected through the provider list endpoint.
  //   - `allowedModels` narrows the engine's models.dev-wide list to the
  //     catalog the connected cloud supports. Providers the user declared in
  //     their own OpenCode config are exempt (the catalog cannot list them)
  //     and fall under `allowCustomProviders` instead.
  const options = useMemo(() => {
    const restrictToCloud = checkDesktopRestriction({
      restriction: "allowCustomProviders",
    });
    return modelOptions.filter((option) => {
      if (
        isDesktopModelBlocked({
          model: { providerID: option.providerID, modelID: option.modelID },
          checkRestriction: checkDesktopRestriction,
          allowedModels,
          providerSource: option.providerSource,
        })
      ) {
        return false;
      }
      if (restrictToCloud && !option.isConnected) {
        return false;
      }
      return true;
    });
  }, [allowedModels, checkDesktopRestriction, modelOptions]);

  return {
    open,
    setOpen,
    compactOpen,
    setCompactOpen,
    query,
    setQuery,
    options,
    preview,
    syncState,
    loadState: pickerLoadState(providerListQuery, syncState),
    setRecentProviderIds,
  };
}
