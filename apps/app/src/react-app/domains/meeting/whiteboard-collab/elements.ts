// Pure whiteboard element reconciliation. No Excalidraw import: the same rules
// must be testable without a canvas, and only whiteboard/ may load the editor.
//
// The comparison mirrors jugglework-server services/meeting_whiteboard_merge.go
// (WhiteboardIncomingWins): a higher version wins; on a tie the smaller
// versionNonce wins; identical version and nonce is not a change.
import { WHITEBOARD_LIMITS } from "@jugglework/types/meeting-whiteboard";

export type WireElement = {
  id: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
  /** Excalidraw keeps unrelated fields (geometry, style, order) that we pass through. */
  [key: string]: unknown;
};

/** True when `remote` should replace `local` (or create it when `local` is absent). */
export function remoteWins(remote: WireElement, local: WireElement | undefined): boolean {
  if (!local) return true;
  if (remote.version !== local.version) return remote.version > local.version;
  return remote.versionNonce < local.versionNonce;
}

/** True when a local element differs from what the server already confirmed. */
export function localWins(local: WireElement, confirmed: WireElement | undefined): boolean {
  if (!confirmed) return true;
  if (local.version !== confirmed.version) return local.version > confirmed.version;
  return local.versionNonce < confirmed.versionNonce;
}

export type ApplyPageResult = {
  confirmed: Map<string, WireElement>;
  replaced: WireElement[];
  /** Remote copies of elements the user is editing right now; apply after the gesture ends. */
  deferred: WireElement[];
};

/**
 * Applies one server page. Elements being dragged or typed into are deferred so a
 * remote write cannot yank the element out from under the pointer.
 */
export function applyPage(
  confirmed: ReadonlyMap<string, WireElement>,
  incoming: readonly WireElement[],
  draftIds: ReadonlySet<string>,
): ApplyPageResult {
  const next = new Map(confirmed);
  const replaced: WireElement[] = [];
  const deferred: WireElement[] = [];
  for (const element of incoming) {
    if (draftIds.has(element.id)) {
      deferred.push(element);
      continue;
    }
    if (!remoteWins(element, next.get(element.id))) continue;
    next.set(element.id, element);
    replaced.push(element);
  }
  return { confirmed: next, replaced, deferred };
}

/** Applies previously deferred elements once their gesture has ended. */
export function flushDeferred(
  confirmed: ReadonlyMap<string, WireElement>,
  deferred: ReadonlyMap<string, WireElement>,
  draftIds: ReadonlySet<string>,
): { confirmed: Map<string, WireElement>; replaced: WireElement[]; waiting: Map<string, WireElement> } {
  const next = new Map(confirmed);
  const replaced: WireElement[] = [];
  const waiting = new Map<string, WireElement>();
  for (const [id, element] of deferred) {
    if (draftIds.has(id)) {
      waiting.set(id, element);
      continue;
    }
    if (remoteWins(element, next.get(id))) {
      next.set(id, element);
      replaced.push(element);
    }
  }
  return { confirmed: next, replaced, waiting };
}

const encoder = new TextEncoder();

export function elementBytes(element: unknown): number {
  return encoder.encode(JSON.stringify(element)).length;
}

export type ChangeBatch = { batch: WireElement[]; bytes: number };

/**
 * Picks one writable batch: local elements that beat the confirmed copy, capped
 * by count and bytes. A single element always fits because the server limit is
 * 256 KiB and the batch limit is 512 KiB.
 */
export function collectChanges(
  confirmed: ReadonlyMap<string, WireElement>,
  scene: readonly WireElement[],
  maxElements: number = WHITEBOARD_LIMITS.elementsPerWrite,
  maxBytes: number = 512 * 1024,
): ChangeBatch {
  const batch: WireElement[] = [];
  let bytes = 0;
  for (const element of scene) {
    if (!localWins(element, confirmed.get(element.id))) continue;
    const size = elementBytes(element);
    if (batch.length > 0 && bytes + size > maxBytes) break;
    if (batch.length >= maxElements) break;
    batch.push(element);
    bytes += size;
  }
  return { batch, bytes };
}

/** Convenience for tests and logs. */
export function sceneFrom(elements: readonly WireElement[]): Map<string, WireElement> {
  return new Map(elements.map((element) => [element.id, element]));
}
