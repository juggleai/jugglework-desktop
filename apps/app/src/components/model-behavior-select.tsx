"use client";

import { t } from "@/i18n";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

type ModelBehaviorOption = {
  value: string | null;
  label: string;
};

type ModelBehaviorSelectProps = {
  value: string | null;
  label: string;
  options?: ModelBehaviorOption[];
  onChange: (value: string | null) => void;
  disabled?: boolean;
  defaultLabel?: string;
  portalContainer?: React.RefObject<HTMLElement | null>;
};

/** 按模型支持的档位选择推理强度，可选保留服务商默认值。 */
export function ModelBehaviorSelect({
  portalContainer,
  defaultLabel,
  value,
  label,
  options,
  onChange,
  disabled = false,
}: ModelBehaviorSelectProps) {
  if (!options?.length) {
    return null;
  }

  const items = options.flatMap((option) =>
    option.value ? [{ value: option.value, label: option.label }] : [],
  );
  if (defaultLabel) items.unshift({ value: "", label: defaultLabel });
  const rawValue = value ?? null;
  const selectValue = items.some((option) => option.value === rawValue)
    ? rawValue
    : items[0]?.value ?? null;

  return (
    <Select
      value={selectValue}
      onOpenChange={(_, details) => {
        if (portalContainer && details.reason === "escape-key") details.event.preventDefault();
      }}
      items={items}
      onValueChange={(nextValue) => {
        if (defaultLabel && nextValue === "") return onChange(null);
        const option = options.find((item) => item.value === nextValue);

        if (!option) {
          return;
        }

        onChange(option.value ?? null);
      }}
      disabled={disabled}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <SelectTrigger
              size="sm"
              disabled={disabled}
              aria-label={t(defaultLabel ? "model_behavior.title_reasoning_effort" : "composer.behavior_label")}
              className="h-10 border-0 bg-transparent px-2.5 py-1 text-sm rounded-md text-gray-10 shadow-none hover:bg-gray-3 hover:text-gray-12 data-[size=sm]:h-8"
            />
          }
        >
          <SelectValue placeholder={label || t("settings.default_label")} />
        </TooltipTrigger>
        <TooltipContent>{t("composer.behavior_label")}</TooltipContent>
      </Tooltip>
      <SelectContent portalContainer={portalContainer} side="top" sideOffset={8} align="start" className="min-w-48">
        <SelectGroup>
          <SelectLabel>{t("model_behavior.title_reasoning_effort")}</SelectLabel>
          {items.map((option) => (
            <SelectItem key={option.value} value={option.value} className="text-xs">
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
