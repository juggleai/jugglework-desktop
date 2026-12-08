// Outbound queue for collaborative whiteboard edits.
//
// Invariants:
// - A retry re-sends the exact same requestId and element copies, so a write
//   whose outcome is unknown can never be applied twice.
// - A receipt settles only the copy it sent. If the user edited the element
//   again while the batch was in flight, that newer copy stays pending.
// - A rejected element is dropped locally, never re-sent: the server kept a
//   newer version and the next page fetch brings it.
import { collectChanges, localWins, type WireElement } from "./elements";

export type OutboxBatch = { requestId: string; elements: WireElement[]; bytes: number };
export type OutboxLimits = { elements: number; bytes: number };

type Tracked = { element: WireElement; requestId: string | null };
type InFlight = { elements: Map<string, WireElement>; state: "sent" | "retry" };

export type Outbox = {
  /** Records the latest local copy of an element the user changed. */
  track(element: WireElement): void;
  /** Latest unconfirmed copies, including those already sent and awaiting a receipt. */
  pending(): WireElement[];
  /** Latest copies still waiting for a request, ignoring elements the server already has. */
  ready(confirmed: ReadonlyMap<string, WireElement>): WireElement[];
  /** Oldest retry or a fresh batch, or null when nothing can be sent. */
  next(confirmed: ReadonlyMap<string, WireElement>, limits: OutboxLimits): OutboxBatch | null;
  /** The request outcome is unknown (timeout, 5xx): keep the payload for an identical retry. */
  markUnknown(requestId: string): void;
  /** Accepted or rejected ids settle the batch; newer local edits survive. */
  settle(requestId: string, accepted: readonly string[], rejected: readonly string[]): void;
  pendingCount(): number;
  clear(): void;
};

export function createOutbox(newRequestId: () => string): Outbox {
  const tracked = new Map<string, Tracked>();
  const inflight = new Map<string, InFlight>();

  const batch = (requestId: string, elements: WireElement[]): OutboxBatch =>
    ({ requestId, elements, bytes: elements.reduce((sum, el) => sum + JSON.stringify(el).length, 0) });

  return {
    track(element) {
      tracked.set(element.id, { element, requestId: null });
    },
    pending() {
      return [...tracked.values()].map(entry => entry.element);
    },
    ready(confirmed) {
      return [...tracked.values()]
        .filter((entry) => entry.requestId === null)
        .map((entry) => entry.element)
        .filter((element) => localWins(element, confirmed.get(element.id)));
    },
    next(confirmed, limits) {
      for (const [requestId, entry] of inflight) {
        if (entry.state !== "retry") continue;
        entry.state = "sent";
        return batch(requestId, [...entry.elements.values()]);
      }
      const { batch: elements } = collectChanges(confirmed, this.ready(confirmed), limits.elements, limits.bytes);
      if (elements.length === 0) return null;
      const requestId = newRequestId();
      inflight.set(requestId, { elements: new Map(elements.map((el) => [el.id, el])), state: "sent" });
      for (const element of elements) tracked.set(element.id, { element, requestId });
      return batch(requestId, elements);
    },
    markUnknown(requestId) {
      const entry = inflight.get(requestId);
      if (entry) entry.state = "retry";
    },
    settle(requestId, accepted, rejected) {
      const entry = inflight.get(requestId);
      if (!entry) return;
      inflight.delete(requestId);
      const dropped = new Set([...accepted, ...rejected]);
      for (const id of dropped) {
        const current = tracked.get(id);
        // Only the copy this batch sent may be cleared; a newer edit is still pending.
        if (!current || current.requestId !== requestId) continue;
        tracked.delete(id);
      }
    },
    pendingCount: () => tracked.size,
    clear() {
      tracked.clear();
      inflight.clear();
    },
  };
}
