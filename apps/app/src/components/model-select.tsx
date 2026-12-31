"use client";

import * as React from "react";
import { parseNormalizedModelCapabilities } from "@jugglework/types/media-generation";
import { useWorkspace } from "@/react-app/shell/workspace-provider";
import {
  useCheckDesktopRestriction,
  useDesktopAllowedModels,
} from "@/react-app/domains/cloud/desktop-config-provider";
import { getChatSelectableModelEntries, usePickerProviderItems, useProviderListQuery } from "@/react-app/infra/provider-list-query";
import { isDesktopModelBlocked } from "@/app/cloud/desktop-app-restrictions";
import { openModelPickerEvent } from "@/react-app/shell/new-providers-listener";
import { newProvidersEvent } from "@/app/lib/provider-events";
import { usePickerPreview } from "@/react-app/infra/model-picker-preview";
import { pickerLoadState, type PickerLoadState } from "@/react-app/domains/session/modals/model-picker-status";
import { ModelSelectMenu, type ModelSelectProps } from "./model-select-menu";

function useModelOptions(open: boolean, fileWindow: boolean, syncState: PickerLoadState) {
  const { client, opencodeBaseUrl, selectedWorkspaceRoot } = useWorkspace();
  const checkDesktopRestriction = useCheckDesktopRestriction();
  const allowedModels = useDesktopAllowedModels();

  const query = useProviderListQuery({
    client,
    baseUrl: opencodeBaseUrl,
    directory: selectedWorkspaceRoot,
    enabled: Boolean(client),
  });
  const { data, refetch } = query;
  const preview = usePickerPreview({ endpoint: opencodeBaseUrl, allowedModels, checkRestriction: checkDesktopRestriction,
    waiting: open && !fileWindow && Boolean(client && selectedWorkspaceRoot) && query.status === "pending" && syncState !== "error" });

  React.useEffect(() => {
    if (!open || !client) return;
    void refetch();
  }, [client, open, refetch]);

  React.useEffect(() => {
    if (!client) return;
    const handler = () => {
      void refetch();
    };
    window.addEventListener(newProvidersEvent, handler);
    return () => window.removeEventListener(newProvidersEvent, handler);
  }, [client, refetch]);

  const pickerProviders = usePickerProviderItems(data, { fileWindow });

  // Apply org-level restrictions (dev #1505) on top of the raw model list
  // so the picker never surfaces blocked options:
  //   - `allowZenModel` hides the built-in OpenCode provider entries when false
  //   - `allowCustomProviders` hides providers that OpenCode does not report
  //     as connected through the provider list endpoint.
  //   - `allowedModels` narrows the engine's models.dev-wide list to the
  //     catalog the connected cloud supports. Providers the user declared in
  //     their own OpenCode config are exempt (the catalog cannot list them)
  //     and fall under `allowCustomProviders` instead.
  const modelOptions = React.useMemo(() => {
    const restrictToCloud = checkDesktopRestriction({
      restriction: "allowCustomProviders",
    });

    const options = pickerProviders
      .flatMap((provider) =>
        getChatSelectableModelEntries(provider.models).map(([id, model]) => ({
          providerID: provider.id,
          modelID: id,
          title: model.name,
          description: provider.name,
          behaviorTitle: "Reasoning",
          behaviorLabel: "Default",
          behaviorDescription: "",
          behaviorValue: null,
          isFree: false,
          isConnected: true,
          providerSource: provider.source,
          capabilities: parseNormalizedModelCapabilities(model),
        })),
      );

    return options.filter((option) => {
      // Hosted JuggleWork Models is no longer a desktop provider. Also hide
      // legacy local entries that may remain in an existing OpenCode config.
      if (option.providerID.trim().toLowerCase() === "jugglework") {
        return false;
      }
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
  }, [allowedModels, checkDesktopRestriction, pickerProviders]);
  return { modelOptions, preview, loadState: pickerLoadState(query, client ? syncState : "loading") };
}

/** 工作区输入栏使用当前会话的模型目录与组织限制。 */
export function ModelSelect({
  restrictedHost = false,
  disabledProviderIds,
  syncState = "ready",
  ...props
}: ModelSelectProps & {
  disabledProviderIds?: readonly string[];
  syncState?: PickerLoadState;
  restrictedHost?: boolean;
}) {
  const { modelOptions, preview, loadState } = useModelOptions(props.open, restrictedHost, syncState);
  return (
    <ModelSelectMenu
      {...props}
      modelOptions={modelOptions}
      loadState={loadState}
      preview={preview.filter(row => !disabledProviderIds?.includes(row.providerID))}
      onSettings={restrictedHost ? undefined : () => window.dispatchEvent(new CustomEvent(openModelPickerEvent))}
    />
  );
}
