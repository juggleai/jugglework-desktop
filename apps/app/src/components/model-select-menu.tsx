"use client";

import * as React from "react";
import { BrainCircuit, Check, ChevronDown, Settings2 } from "lucide-react";

import type { ModelOption, ModelRef } from "@/app/types";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
import { t } from "@/i18n";
import { ModelQuickControls, levelLabel, type ModelQuickControlsProps } from "./model-quick-controls";
import { ModelPreviewList } from "./model-preview-list";
import type { PickerPreview } from "@/react-app/infra/model-picker-preview";
import { pickerStatusMessage, type PickerLoadState } from "@/react-app/domains/session/modals/model-picker-status";

function getProviderDisplayName(providerId: string) {
  return providerId
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

type Choice = Pick<ModelOption, "providerID" | "modelID" | "title" | "description">;

type ModelSelectModelItem = {
  kind: "model";
  id: string;
  option: Choice;
};

type ModelSelectGroup = {
  value: string;
  items: ModelSelectModelItem[];
};

function groupByProvider(modelOptions: Choice[]): ModelSelectGroup[] {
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

/** 由调用方提供目录和选中状态，菜单不切换工作区。 */
export interface ModelSelectProps {
  open: boolean;
  value: ModelRef;
  onOpenChange: (open: boolean) => void;
  onChange: (model: ModelRef) => void;
  disabled?: boolean;
  compact?: boolean;
  controls?: ModelQuickControlsProps;
}

/** 工作区与工作流共用的可搜索模型菜单。原生对话框内需指定弹层容器。 */
export function ModelSelectMenu({
  modelOptions,
  preview = [],
  loadState = "ready",
  onSettings,
  inherit,
  portalContainer,
  label,
  open,
  value,
  onOpenChange,
  onChange,
  disabled = false,
  compact = false,
  controls,
}: ModelSelectProps & {
  modelOptions: Choice[];
  preview?: readonly PickerPreview[];
  loadState?: PickerLoadState;
  onSettings?: () => void;
  inherit?: { label: string; detail: string; selected: boolean; onSelect: () => void };
  portalContainer?: React.RefObject<HTMLElement | null>;
  label?: string;
}) {
  // Keyboard shortcuts open the searchable picker directly.
  const [quick, setQuick] = React.useState(false);
  const showQuick = quick && Boolean((controls?.options?.length ?? 0) > 1 || controls?.onTogglePersistent);
  const [search, setSearch] = React.useState("");
  const searchInputRef = React.useRef<HTMLInputElement>(null);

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
      setQuick(false);
      return;
    }

    if (!showQuick) focusSearchInput();
  }, [focusSearchInput, open, showQuick]);

  const selectedOption = modelOptions?.find((option) =>
    isSameModel(value, {
      providerID: option.providerID,
      modelID: option.modelID,
    }),
  );

  const title = selectedOption?.title ?? (value.modelID || t("notifications.select_model"));
  const level = levelLabel(controls?.options?.find(option => option.value === controls.value) ?? controls?.options?.[0]);
  const groups = React.useMemo(() => groupByProvider(modelOptions), [modelOptions]);
  const message = pickerStatusMessage(loadState, groups.length, search);

  const handleSelect = (option: Choice) => {
    onChange({ providerID: option.providerID, modelID: option.modelID });
    setSearch("");
    onOpenChange(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen, details) => {
        // 在原生 dialog 中，Escape 只收起当前菜单。
        if (portalContainer && details.reason === "escape-key") details.event.preventDefault();
        setQuick(Boolean(nextOpen && controls));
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
              aria-label={label ?? t("composer.change_model")}
              aria-keyshortcuts={inherit ? undefined : "Meta+Alt+/"}
              className={
                controls
                  ? "flex h-7 min-w-0 items-center gap-1 rounded-full bg-transparent px-2.5 text-[13px] font-medium text-gray-12 shadow-none transition-colors aria-expanded:bg-gray-3 disabled:opacity-60"
                  : compact
                  ? "flex size-9 items-center justify-center rounded-full text-gray-9 transition-colors hover:bg-gray-3 hover:text-gray-12 disabled:pointer-events-none disabled:opacity-60"
                  : "flex min-w-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12 disabled:pointer-events-none disabled:opacity-60"
              }
            />
          }
        >
          {controls ? (
            <>
              <span className="max-w-48 truncate">{title}</span>
              {level && <span className="max-w-20 shrink-0 truncate font-normal text-gray-10">{level}</span>}
            </>
          ) : compact ? (
            <BrainCircuit className="size-5" strokeWidth={1.7} />
          ) : (
            <>
              <span className="max-w-48 truncate" title={label ? (selectedOption?.title ?? value.modelID) : undefined}>
                {selectedOption?.title ?? (value.modelID || t("notifications.select_model"))}
              </span>
              <ChevronDown className="h-3 w-3" />
            </>
          )}
        </TooltipTrigger>
        <TooltipContent>{controls ? [title, level].filter(Boolean).join(" · ") : label ?? t("composer.change_model")}</TooltipContent>
      </Tooltip>
      <PopoverContent
        side={controls ? "top" : undefined}
        sideOffset={controls ? 9 : 4}
        className={showQuick ? "w-64 max-w-[calc(100vw-24px)] gap-3 rounded-2xl p-3" : "h-80 max-h-(--available-height) w-72 max-w-[calc(100vw-24px)] gap-0 overflow-hidden p-px **:data-[slot=scroll-area-viewport]:data-has-overflow-y:pe-0.5"}
        align={controls ? "end" : "start"}
        initialFocus={showQuick}
        portalContainer={portalContainer}
      >
        {showQuick && controls ? (
          <ModelQuickControls controls={controls} title={title} onPick={() => setQuick(false)} onClose={() => onOpenChange(false)} />
        ) : (
        <Command items={groups} value={search} onValueChange={setSearch}>
          <CommandHeader>
            <CommandInput ref={searchInputRef} placeholder={t("model_picker.search_placeholder")} />
          </CommandHeader>
          {inherit && !search.trim() && (
            <button
              type="button"
              className="mx-2 mt-1 flex items-center gap-2 rounded-xl px-2 py-2 text-left text-sm hover:bg-accent"
              aria-pressed={inherit.selected}
              onClick={() => {
                inherit.onSelect();
                onOpenChange(false);
              }}
            >
              <span className="min-w-0 flex-1">
                <span className="block">{inherit.label}</span>
                <span className="block truncate text-xs text-muted-foreground" title={inherit.detail}>
                  {inherit.detail}
                </span>
              </span>
              {inherit.selected && <Check className="size-4 shrink-0" />}
            </button>
          )}
          {loadState === "ready" ? (
            <CommandEmpty>
              {t(search.trim() ? "model_picker.no_results" : "model_picker.no_models_available")}
            </CommandEmpty>
          ) : (
            message && (
              <div role="status" className="px-3 py-2 text-xs text-muted-foreground">
                {t(message)}
              </div>
            )
          )}
          <CommandList>
            {(group: ModelSelectGroup) => (
              <CommandGroup key={group.value} items={group.items}>
                <CommandGroupLabel>{group.value}</CommandGroupLabel>
                <CommandCollection>
                  {(item: ModelSelectModelItem) => {
                    const option = item.option;
                    const selected = !inherit?.selected && isSameModel(value, option);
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
                          className="size-3.5 whitespace-nowrap opacity-70"
                          size={14}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-foreground" title={option.title}>
                            {option.title}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {option.description ?? getProviderDisplayName(option.providerID)}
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
          <ModelPreviewList rows={preview} query={search} />
          {/* Link to full model picker */}
          {onSettings && (
            <div className="border-t border-border px-2 py-1.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                  onClick={() => {
                    onOpenChange(false);
                    setSearch("");
                    onSettings();
                  }}
                >
                  <Settings2 className="size-3.5" />
                  {t("model_picker.all_models")}
                </button>
              </div>
            </div>
          )}
        </Command>
        )}
      </PopoverContent>
    </Popover>
  );
}
