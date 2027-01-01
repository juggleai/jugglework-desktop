import type { ComposerDraft } from "../../../app/types";
import { t } from "@/i18n";
import { snapshotWorkshopImage, workshopImageSource } from "./reference-image";

// Only the caption and a visible receipt belong in chat. No file part, path,
// attachment token or model-facing visual input is needed for local handoff.
export async function workshopImageTurn(draft: ComposerDraft, caption: string) {
  const [attachment] = draft.attachments;
  if (draft.attachments.length !== 1 || attachment.kind !== "image" || draft.command || draft.mode !== "prompt" ||
      draft.imageGeneration || draft.videoGeneration || draft.parts.some(p => p.type !== "text" && p.type !== "paste")) {
    throw Error("invalid_workshop_image");
  }
  const image = await snapshotWorkshopImage(workshopImageSource(attachment.file));
  const text = [t("composer.workshop_image_receipt"), caption].filter(Boolean).join("\n");
  const message: ComposerDraft = { mode: "prompt", text, resolvedText: text, parts: [{ type: "text", text }], attachments: [] };
  const syntheticText = "[jugglework:workshop:create:v1]\n参考图只在本地工坊准备，未发给聊天模型。仅提醒用户在工坊核对参考图与预计费用后自行确认。不要分析图片、调用工具、生成内容或声称操作已完成。";
  return { image, message, syntheticText };
}
