import { useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { ChatScope } from "./use-project";
import { t } from "./messages";

// One delivery per scope, including images sent before the Studio lazy-loads.
// Identity, not Blob equality, distinguishes two sends of the same attachment.
export type ChatImage = { scope: string; file: Blob; caption?: string };
const images = new Map<string, ChatImage>();
const listeners = new Map<string, Set<() => void>>();
const limit = 8;

export function clearChatImages() {
  for (const image of images.values()) remove(image);
}

export function currentChatImage(scope?: string) {
  return scope ? images.get(scope) : undefined;
}

function remove(image: ChatImage) {
  if (images.get(image.scope) !== image) return;
  images.delete(image.scope);
  listeners.get(image.scope)?.forEach(notify => notify());
}

export function stageChatImage(workspace: string, session: string, id: string, file: Blob, caption?: string): void {
  const scope = JSON.stringify([workspace, session, id]);
  images.delete(scope);
  images.set(scope, { scope, file, caption });
  if (images.size > limit) remove(images.values().next().value!);
  listeners.get(scope)?.forEach(notify => notify());
}

export function useChatImage() {
  const scope = useContext(ChatScope);
  const subscribe = useCallback((notify: () => void) => {
    if (!scope) return () => {};
    const group = listeners.get(scope) ?? new Set<() => void>();
    listeners.set(scope, group);
    group.add(notify);
    return () => {
      group.delete(notify);
      if (group.size) return;
      listeners.delete(scope);
      const image = images.get(scope);
      // StrictMode can immediately resubscribe; never discard a later delivery.
      if (image) queueMicrotask(() => { if (!listeners.has(scope)) remove(image); });
    };
  }, [scope]);
  return useSyncExternalStore(subscribe, () => currentChatImage(scope), () => undefined);
}

export function ReferenceImage({ image }: { image: ChatImage }) {
  const [url, setUrl] = useState<string>();
  useLayoutEffect(() => {
    const next = URL.createObjectURL(image.file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  return <div className="grid min-w-0 gap-2">
    <div className="flex items-center justify-between gap-2">
      <span>{t("three_d.chat_image")}</span>
      <button type="button" className="text-muted-foreground hover:text-foreground hover:underline"
        onClick={() => remove(image)}>{t("three_d.remove_image")}</button>
    </div>
    {url && <img className="h-36 w-full rounded-lg border bg-muted/40 object-contain" src={url} alt={t("three_d.chat_image")} />}
    {image.caption && <div className="grid min-w-0 gap-1">
      <p className="max-h-20 overflow-auto whitespace-pre-wrap break-words">{image.caption}</p>
      <p className="text-muted-foreground">{t("three_d.caption_note")}</p>
    </div>}
  </div>;
}

export async function encodeChatImage(file: Blob) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Full chunks must not have internal base64 padding.
  const chunk = 3 * 8192;
  let base64 = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    base64 += btoa(String.fromCharCode(...bytes.subarray(i, i + chunk)));
  }
  return { mime: file.type, base64 };
}
