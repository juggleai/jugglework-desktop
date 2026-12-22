import { useRef, useState } from "react";
import { formatGenericBehaviorLabel, sortVariantKeys } from "@/app/lib/model-behavior";
import { ModelBehaviorSelect } from "@/components/model-behavior-select";
import { ModelSelectMenu } from "@/components/model-select-menu";
import type { Model } from "@jugglework/types/workflows";
import type { Catalog } from "./client";

function sameModel(a: Model, b?: Model) {
  return a.providerID === b?.providerID && a.modelID === b.modelID;
}

function display(model: Model, resources: Catalog) {
  const info = resources.inputs?.find((item) => sameModel(item, model));
  const name = info?.providerName?.trim() || model.providerID;
  return {
    providerID: model.providerID,
    modelID: model.modelID,
    title: info?.modelName?.trim() || model.modelID,
    description: /^lpr_|^[\da-f]{8}-[\da-f-]{27}$/i.test(name) ? "云端模型" : name,
  };
}

/** 在窄栏中分行展示模型名称和提供方、推理力度。 */
export function modelLabel(model: Model | undefined, resources: Catalog) {
  if (!model) return { title: "未配置模型", detail: "" };
  const { title, description } = display(model, resources);
  return {
    title,
    detail: model.variant ? description + " · " + formatGenericBehaviorLabel(model.variant) : description,
  };
}

/** 运行预览及历史使用与选择器相同的模型名称。 */
export function modelName(model: Model | undefined, resources: Catalog) {
  const { title, detail } = modelLabel(model, resources);
  return detail ? title + " · " + detail : title;
}

/** 只使用对应项目可执行的模型。指定推理强度时固定当前模型，恢复跟随后清除覆盖。 */
export function WorkflowModel({
  resources,
  value,
  fallback,
  onChange,
  node = false,
  disabled = false,
}: {
  resources: Catalog;
  value?: Model;
  fallback?: Model;
  onChange: (value?: Model) => void;
  node?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const current = value ?? fallback;
  const options = resources.models.filter((m) => !m.variant).map((m) => display(m, resources));
  const variants = sortVariantKeys(
    resources.models.flatMap((m) => (sameModel(m, current) && m.variant ? [m.variant] : [])),
  );
  const selected = options.find((m) => sameModel(m, current));
  const unavailable = current && (!selected || (current.variant && !variants.includes(current.variant)));
  const inherit = node ? "跟随工作流" : "跟随默认";
  const label = node ? "执行模型" : "工作流模型";
  return (
    <div className="workflowModel min-w-0" ref={container}>
      <div className="modelChoices flex min-w-0 items-center">
        <ModelSelectMenu
          label={label}
          portalContainer={container}
          modelOptions={options}
          open={open && !disabled}
          onOpenChange={setOpen}
          disabled={disabled}
          value={current ?? { providerID: "", modelID: "" }}
          inherit={{
            label: inherit,
            detail: modelName(fallback, resources),
            selected: !value,
            onSelect: () => onChange(undefined),
          }}
          onChange={(next) => onChange(!unavailable && sameModel(next, current) ? current : next)}
        />
        {current && variants.length > 0 && (
          <ModelBehaviorSelect
            portalContainer={container}
            value={current.variant ?? null}
            label="默认力度"
            defaultLabel="默认力度"
            disabled={disabled}
            options={variants.map((v) => ({ value: v, label: formatGenericBehaviorLabel(v) }))}
            onChange={(variant) =>
              onChange({ providerID: current.providerID, modelID: current.modelID, variant: variant ?? undefined })
            }
          />
        )}
      </div>
      <div className="modelSource px-2.5 text-xs">
        {value ? "固定使用" : inherit}
        {selected && " · " + selected.description}
        {!disabled && unavailable && (
          <span className="text-red-11">
            （{current.variant ? formatGenericBehaviorLabel(current.variant) + " " : ""}不可用）
          </span>
        )}
      </div>
    </div>
  );
}
