/** @jsxImportSource react */
import { t } from "@/i18n";
import type { PickerPreview } from "@/react-app/infra/model-picker-preview";

/** Plain text, intentionally outside the command collection / accordion actions. */
export function ModelPreviewList({ rows, query }: { rows: readonly PickerPreview[]; query: string }) {
  const search = query.trim().toLowerCase();
  const visible = rows.filter(row => Object.values(row).some(label => label.toLowerCase().includes(search)));
  if (!visible.length) return null;
  return <section className="min-h-0 overflow-y-auto px-3 py-2 text-xs text-muted-foreground">
    <p>{t("model_picker.preview_heading")}</p>
    <ul>{visible.map(row => <li key={JSON.stringify([row.providerID, row.modelID])} className="py-1">
      <span className="font-medium">{row.title}</span> · {row.providerName}
    </li>)}</ul>
  </section>;
}
