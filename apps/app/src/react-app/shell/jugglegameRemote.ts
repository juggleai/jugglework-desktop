import type { JuggleGameAction, JuggleGameResult, JuggleGameTemplate } from "@jugglework/types/desktop-ipc";

type Dispatch = (lease: string, action: JuggleGameAction) => Promise<JuggleGameResult>;

// Only the sidebar count is needed before the desktop verifies the signed catalog.
const countKey = "jugglegame.catalog.count.v1";
export function readCatalogCount(): number | undefined {
  try {
    const value = localStorage.getItem(countKey);
    if (value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
  } catch { /* Storage may be unavailable. */ }
  return undefined;
}

export function saveCatalogCount(count: number) {
  try { localStorage.setItem(countKey, String(count)); } catch { /* Keep the live count in memory. */ }
}

export function requestCatalog(lease: string, dispatch: Dispatch, publish: (templates: JuggleGameTemplate[]) => void, onError?: () => void) {
  let active = true;
  void (async () => {
    const cached = await dispatch(lease, { kind: "remote-catalog", cacheOnly: true }).catch(() => undefined);
    if (!active) return;
    if (cached?.templates?.length) publish(cached.templates);
    const result = await dispatch(lease, { kind: "remote-catalog" });
    if (active && result.templates) publish(result.templates);
  })().catch(() => { if (active) onError?.(); });
  return () => { active = false; };
}

// Keep requests scoped to the open workshop. A card and the draft thumbnail can
// share a request, but neither should hold on to an old lease's data URL.
export function remoteCovers(lease: string, dispatch: Dispatch) {
  const pending = new Map<string, Promise<string | undefined>>();
  const callbacks = new Map<Element, () => void>();
  let observer: IntersectionObserver | undefined;
  return (element: Element, template: JuggleGameTemplate, show: (url: string) => void) => {
    const { id: templateId, version, coverSha256 } = template;
    if (!lease || !version || !coverSha256 || typeof IntersectionObserver === "undefined") return;
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer?.unobserve(entry.target);
        callbacks.get(entry.target)?.();
        callbacks.delete(entry.target);
      }
    });
    let active = true;
    callbacks.set(element, () => {
      let request = pending.get(coverSha256);
      if (!request) {
        request = dispatch(lease, { kind: "remote-cover", templateId, version })
          .then(result => result.coverUrl).catch(() => undefined)
          .finally(() => pending.delete(coverSha256));
        pending.set(coverSha256, request);
      }
      void request.then(url => {
        if (active && url?.startsWith("data:image/")) show(url);
      });
    });
    observer.observe(element);
    return () => {
      active = false;
      callbacks.delete(element);
      observer?.unobserve(element);
    };
  };
}
