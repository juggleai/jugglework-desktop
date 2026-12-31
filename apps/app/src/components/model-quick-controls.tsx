import { ChevronRight, Infinity as InfinityIcon } from "lucide-react";
import { getLocaleSnapshot, t } from "@/i18n";

type Level = { value: string | null; label: string };

export type ModelQuickControlsProps = {
  options?: Level[];
  value: string | null;
  onChange: (value: string | null) => void;
  persistent: boolean;
  onTogglePersistent?: () => void;
};

export function levelLabel(level?: Level) {
  if (!level) return "";
  if (getLocaleSnapshot() !== "zh") return level.label;
  const labels: Record<string, string> = {
    none: "关闭", minimal: "极低", low: "低", medium: "中", high: "高",
    xhigh: "极高", max: "最大", ultra: "超高",
  };
  return labels[level.value ?? ""] ?? level.label;
}

export function ModelQuickControls({ controls, title, onPick, onClose }: {
  controls: ModelQuickControlsProps;
  title: string;
  onPick: () => void;
  onClose: () => void;
}) {
  const { options = [], value, onChange, persistent, onTogglePersistent } = controls;
  const index = Math.max(0, options.findIndex(item => item.value === value));
  const level = levelLabel(options[index]);
  const adjustable = options.length > 1;
  const shortcut = "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-gray-10 hover:bg-gray-3 hover:text-gray-12";
  return (
    <>
      <div className="flex min-w-0 flex-col items-center">
        {level && <span className="max-w-full truncate text-sm font-semibold text-blue-11" aria-live="polite">{level}</span>}
        <button type="button" aria-label={t("composer.change_model")} title={title}
          className="flex max-w-full items-center rounded-md px-1 text-[13px] text-gray-11 hover:bg-gray-3 hover:text-gray-12"
          onClick={onPick}>
          <span className="truncate">{title}</span><ChevronRight size={13} className="shrink-0 text-gray-9" />
        </button>
      </div>
      {(adjustable || onTogglePersistent) && (
        <div className="flex items-center justify-center gap-2">
          {adjustable && (
            <div className="relative flex h-6 min-w-0 flex-1 items-center justify-between rounded-full bg-gray-4 px-3.5 shadow-inner">
              <div className="absolute inset-y-0 left-0 rounded-full bg-blue-9"
                style={{ width: `calc(14px + (100% - 28px) * ${index / (options.length - 1)})` }} />
              {options.map((item, i) => <span key={item.value} className={`relative size-1 rounded-full ${i < index ? "bg-white/40" : "bg-gray-8"}`} />)}
              <input type="range" min={0} max={options.length - 1} step={1} value={index}
                aria-label={t("model_behavior.title_reasoning_effort")} aria-valuetext={level}
                className="absolute inset-x-0 m-0 h-7 w-full cursor-pointer appearance-none rounded-full bg-transparent focus-visible:outline-2 focus-visible:outline-blue-9 [&::-webkit-slider-thumb]:size-7 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm [&::-webkit-slider-thumb]:ring-1 [&::-webkit-slider-thumb]:ring-black/10"
                onChange={event => onChange(options[event.currentTarget.valueAsNumber]!.value)} />
            </div>
          )}
          {onTogglePersistent && (
            <button type="button" aria-label={t("goal.persistent")} title={t("goal.persistent_hint")} aria-pressed={persistent}
              className={`${shortcut} ${adjustable ? "" : "w-auto gap-2 px-3 text-xs"} border border-gray-5 aria-pressed:border-blue-7 aria-pressed:bg-blue-3 aria-pressed:text-blue-11`}
              onClick={() => { onTogglePersistent(); onClose(); }}>
              <InfinityIcon size={17} />
              {!adjustable && <span>{t("goal.persistent")}</span>}
            </button>
          )}
        </div>
      )}
    </>
  );
}
