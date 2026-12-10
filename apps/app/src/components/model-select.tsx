"use client";

import * as React from "react";
import { parseNormalizedModelCapabilities } from "@jugglework/types/media-generation";
import { BrainCircuit, Check, ChevronDown, Settings2 } from "lucide-react";

import type { ModelOption, ModelRef } from "@/app/types";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useWorkspace } from "@/react-app/shell/workspace-provider";
import {
  useCheckDesktopRestriction,
  useDesktopAllowedModels,
} from "@/react-app/domains/cloud/desktop-config-provider";
import { getChatSelectableModelEntries, usePickerProviderItems, useProviderListQuery } from "@/react-app/infra/provider-list-query";
import {
  Command,
  CommandCollection,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandHeader,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { isDesktopModelBlocked } from "@/app/cloud/desktop-app-restrictions";
import { openModelPickerEvent } from "@/react-app/shell/new-providers-listener";
import { newProvidersEvent } from "@/app/lib/provider-events";
import { t } from "@/i18n";
import { ModelPreviewList } from "./model-preview-list";
import { usePickerPreview } from "@/react-app/infra/model-picker-preview";
import { pickerLoadState, pickerStatusMessage, type PickerLoadState } from "@/react-app/domains/session/modals/model-picker-status";

function getProviderDisplayName(providerId: string) {
  return providerId
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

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

type ModelSelectModelItem = {
  kind: "model";
  id: string;
  option: ModelOption;
};

type ModelSelectGroup = {
  value: string;
  items: ModelSelectModelItem[];
};

function groupByProvider(modelOptions: ModelOption[]): ModelSelectGroup[] {
  const groups = new Map<string, ModelSelectModelItem[]>();

  for (const option of modelOptions) {
    const providerLabel = option.description ?? getProviderDisplayName(option.providerID);
    const item: ModelSelectModelItem = {
      kind: "model",
      id: `${option.providerID}:${option.modelID}`,
      option,
    };
    const existing = groups.get(providerLabel);

    if (existing) {
      existing.push(item);
      continue;
    }

    groups.set(providerLabel, [item]);
  }

  return [...groups.entries()]
    .map(([providerLabel, options]) => ({
      value: providerLabel,
      items: [...options].sort((a, b) => a.option.title.localeCompare(b.option.title)),
    }))
    .sort((a, b) => a.value.localeCompare(b.value));
}

function isSameModel(a: ModelRef, b: ModelRef) {
  return a.providerID === b.providerID && a.modelID === b.modelID;
}

interface ModelSelectProps {
  disabledProviderIds?: readonly string[];
  syncState?: PickerLoadState;
  restrictedHost?: boolean;
  open: boolean;
  value: ModelRef;
  onOpenChange: (open: boolean) => void;
  onChange: (model: ModelRef) => void;
  disabled?: boolean;
  compact?: boolean;
}

export function ModelSelect({
  restrictedHost = false,
  disabledProviderIds,
  syncState = "ready",
  open,
  value,
  onOpenChange,
  onChange,
  disabled = false,
  compact = false,
}: ModelSelectProps) {
  const [search, setSearch] = React.useState("");
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const { modelOptions, preview, loadState } = useModelOptions(open, restrictedHost, syncState);

  const focusSearchInput = React.useCallback(() => {
    window.requestAnimationFrame(() => {
      const input = searchInputRef.current;

      if (!input) {
        return;
      }

      input.focus();
      input.select();
    });
  }, []);

  React.useEffect(() => {
    if (!open) {
      return;
    }

    focusSearchInput();
  }, [focusSearchInput, open]);

  const selectedOption = modelOptions?.find((option) =>
    isSameModel(value, {
      providerID: option.providerID,
      modelID: option.modelID,
    }),
  );

  const groups = React.useMemo(() => groupByProvider(modelOptions), [modelOptions]);
  const message = pickerStatusMessage(loadState, groups.length, search);

  const handleSelect = (option: ModelOption) => {
    onChange({ providerID: option.providerID, modelID: option.modelID });
    setSearch("");
    onOpenChange(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);

        if (!nextOpen) {
          setSearch("");
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              type="button"
              disabled={disabled}
              aria-label={t("composer.change_model")}
              aria-keyshortcuts="Meta+Alt+/"
              className={compact
                ? "flex size-9 items-center justify-center rounded-full text-gray-9 transition-colors hover:bg-gray-3 hover:text-gray-12 disabled:pointer-events-none disabled:opacity-60"
                : "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12 disabled:pointer-events-none disabled:opacity-60"}
            />
          }
        >
          {compact ? <BrainCircuit className="size-5" strokeWidth={1.7} /> : <><span className="max-w-48 truncate">
            {selectedOption?.title ?? (value.modelID || t("notifications.select_model"))}
          </span>
          <ChevronDown className="h-3 w-3" /></>}
        </TooltipTrigger>
        <TooltipContent>
          {t("composer.change_model")}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        className="h-80 max-h-(--available-height) w-72 gap-0 overflow-hidden p-px **:data-[slot=scroll-area-viewport]:data-has-overflow-y:pe-0.5"
        align="start"
        initialFocus={false}
      >
        <Command items={groups} value={search} onValueChange={setSearch}>
          <CommandHeader>
            <CommandInput
              ref={searchInputRef}
              placeholder={t("model_picker.search_placeholder")}
            />
          </CommandHeader>
          {loadState === "ready" ? (
            <CommandEmpty>{t(search.trim() ? "model_picker.no_results" : "model_picker.no_models_available")}</CommandEmpty>
          ) : message && <div role="status" className="px-3 py-2 text-xs text-muted-foreground">{t(message)}</div>}
          <CommandList>
            {(group: ModelSelectGroup) => (
              <CommandGroup
                key={group.value}
                items={group.items}
              >
                <CommandGroupLabel>{group.value}</CommandGroupLabel>
                <CommandCollection>
                  {(item: ModelSelectModelItem) => {
                    const option = item.option;
                    const selected = isSameModel(value, option);
                    return (
                      <CommandItem
                        className="gap-2"
                        key={item.id}
                        value={`${option.providerID}:${option.modelID} ${option.title} ${option.description ?? ""}`}
                        onClick={() => handleSelect(option)}
                        data-checked={selected}
                      >
                        <ProviderIcon
                          providerId={option.providerID}
                          providerName={option.description}
                          className="size-3.5 opacity-70"
                          size={14}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-foreground">
                            {option.title}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {option.description ??
                              getProviderDisplayName(option.providerID)}
                          </span>
                        </span>
                        <Check
                          aria-hidden="true"
                          className={`size-4 shrink-0 text-foreground transition-opacity ${selected ? "opacity-100" : "opacity-0"}`}
                        />
                      </CommandItem>
                    );
                  }}
                </CommandCollection>
              </CommandGroup>
            )}
          </CommandList>
          <ModelPreviewList rows={preview.filter(row => !disabledProviderIds?.includes(row.providerID))} query={search} />
          {/* Link to full model picker */}
          {!restrictedHost && <div className="border-t border-border px-2 py-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                onClick={() => {
                  onOpenChange(false);
                  setSearch("");
                  window.dispatchEvent(new CustomEvent(openModelPickerEvent));
                }}
              >
                <Settings2 className="size-3.5" />
                {t("model_picker.all_models")}
              </button>
            </div>
          </div>}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
