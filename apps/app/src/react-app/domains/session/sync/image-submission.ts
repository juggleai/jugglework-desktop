import type { ComposerAttachment, ComposerDraft, ComposerImageGenerationOptions } from "@/app/types";
import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import type { SessionImageRequest } from "@jugglework/types/media-generation";
import { t } from "@/i18n";
import { materializeComposerAttachment } from "./attachment-file-part";

export class ImageReceiptUnknown extends Error {}

// A retry of an unchanged draft must reconcile with the same job, even after switching tabs.
const uncertain = new WeakMap<ComposerImageGenerationOptions, { signature: string; requestId: string; messageId: string }>();
const signature = (text: string, files: ComposerAttachment[]) => JSON.stringify([text, files.map(f => f.id)]);

export function rememberImageReceipt(mode: ComposerImageGenerationOptions, draft: ComposerDraft) {
  const sent = draft.imageGeneration;
  if (sent?.requestId && sent.messageId) uncertain.set(mode, {
    signature: signature(draft.resolvedText ?? "", draft.attachments), requestId: sent.requestId, messageId: sent.messageId,
  });
}

export function imageRequestIds(mode: ComposerImageGenerationOptions, text: string, files: ComposerAttachment[], newMessage: () => string) {
  const entry = uncertain.get(mode);
  return entry && entry.signature === signature(text, files)
    ? { requestId: entry.requestId, messageId: entry.messageId }
    : { requestId: crypto.randomUUID(), messageId: newMessage() };
}

export const imageJobsKey = (endpoint: string, workspaceId: string, sessionId: string) =>
  ["session-image-jobs", endpoint, workspaceId, sessionId] as const;

export async function imageDigest(data: ArrayBuffer) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function restoreImageReferences(client: JuggleWorkServerClient, workspaceId: string,
  references: SessionImageRequest["references"]): Promise<ComposerAttachment[]> {
  const files = await Promise.all(references.map(async ({ path, digest }) => {
    const { data, contentType } = await client.downloadWorkspaceFile(workspaceId, path);
    if (await imageDigest(data) !== digest) throw new Error(t("image.missing"));
    const name = path.split("/").at(-1) || "image.png";
    const type = contentType?.split(";")[0] || "";
    const mimeType = type.startsWith("image/") ? type : /\.webp$/i.test(name) ? "image/webp" : /\.jpe?g$/i.test(name) ? "image/jpeg" : "image/png";
    const file = new File([data], name, { type: mimeType });
    return { id: crypto.randomUUID(), file, name, mimeType, kind: "image" as const, size: file.size,
      workspaceCopy: { workspaceId, path }, imageDigest: digest };
  }));
  return files.map(item => ({ ...item, previewUrl: URL.createObjectURL(item.file) }));
}

export function validImagePrompt(draft: ComposerDraft) {
  return draft.mode === "prompt" && !draft.command && !!draft.resolvedText?.trim()
    && draft.parts.every(part => part.type === "text" || part.type === "paste");
}

export async function submitImageDraft(draft: ComposerDraft, client: JuggleWorkServerClient,
  workspaceId: string, sessionId: string, canDispatch: () => boolean) {
  const mode = draft.imageGeneration;
  if (!mode?.requestId || !mode.messageId || !validImagePrompt(draft)) throw new Error(t("image.prompt"));
  const references = [];
  for (const attachment of draft.attachments) {
    if (!canDispatch()) return false;
    if (mode.pendingReferences?.includes(attachment.id)) throw new Error(t("image.confirm"));
    const path = await materializeComposerAttachment({ attachment, endpoint: { workspaceId, client }, sessionId });
    const digest = attachment.imageDigest ?? await imageDigest(await attachment.file.arrayBuffer());
    references.push({ path, digest });
  }
  if (!canDispatch()) return false;
  const request: SessionImageRequest = {
    clientRequestId: mode.requestId, messageId: mode.messageId, prompt: draft.resolvedText!.trim(),
    model: mode.model, aspectRatio: mode.aspectRatio, style: mode.style, references,
  };
  try {
    await client.submitImageJob(workspaceId, sessionId, request);
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status && status < 500 && status !== 408) throw error;
    // A lost acknowledgement is never a reason to dispatch another paid request.
    const original = await client.sessionImageJobs(workspaceId, sessionId).catch(() => null);
    if (!original?.items.some(item => item.request.clientRequestId === mode.requestId && item.phase !== "admitting"))
      throw new ImageReceiptUnknown(t("image.unknown"));
  }
}
