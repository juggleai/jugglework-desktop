// Shared-side presentation of the authoritative scene.
//
// Exactly one place draws committed annotation into the shared video: the
// sharer's existing annotation layer (whole screen / macOS window canvas) or
// the Windows native semantic overlay. This module feeds that layer the
// server's scene and reports which revision is actually on screen.
//
// Invariants:
// - At most one write is in flight. While it runs, newer scenes replace each
//   other and only the latest is written next (coalescing), so a slow native
//   layer never builds a backlog.
// - A write result only counts for the exact source epoch it was written for.
//   A late ACK from a retired epoch cannot confirm a new one.
// - A failed write is reported, never "undone": the server already accepted
//   the operations. The caller pauses input and the next apply retries.
import type { AnnotationElement, AnnotationSourceKey } from "@jugglework/types/meeting-annotation";
import type { AnnotationElement as PresentedElement } from "../../annotation/annotation-model";

export type PresentationResult = { ok: true } | { ok: false; reason: string };

/** One platform presenter. It draws the full scene and reports whether it did. */
export type PresentationTarget = {
  write(key: AnnotationSourceKey, revision: number, scene: readonly PresentedElement[]): Promise<{ ok: boolean; reason?: string }>;
  clear(key: AnnotationSourceKey): Promise<void>;
  dispose(): void;
};

export type AnnotationPresentation = {
  /** Resolves once this revision (or a later one) is on screen, or fails. */
  apply(key: AnnotationSourceKey, revision: number, scene: readonly AnnotationElement[]): Promise<PresentationResult>;
  clear(key: AnnotationSourceKey): Promise<void>;
  dispose(): void;
};

const COORDINATE_SCALE = 10_000;
const quantize = (value: number) => Math.round(value * COORDINATE_SCALE) / COORDINATE_SCALE;

/** Drops server-owned fields and bounds coordinate precision for the native message budget. */
export function toPresentedElements(elements: readonly AnnotationElement[]): PresentedElement[] {
  return elements.map(element => element.type === "stroke"
    ? { id: element.id, type: "stroke", color: element.color, size: element.size, highlight: element.highlight, points: element.points.map(quantize) }
    : { id: element.id, type: "shape", kind: element.kind, color: element.color, size: element.size,
        x1: quantize(element.x1), y1: quantize(element.y1), x2: quantize(element.x2), y2: quantize(element.y2) });
}

const sameSource = (a: AnnotationSourceKey, b: AnnotationSourceKey) =>
  a.schemaVersion === b.schemaVersion && a.meetingId === b.meetingId && a.sourceId === b.sourceId && a.sourceEpoch === b.sourceEpoch;

type Waiter = { revision: number; resolve(result: PresentationResult): void };

export function createAnnotationPresentation(options: {
  target: PresentationTarget;
  onPresented(key: AnnotationSourceKey, revision: number): void;
  onFailed(key: AnnotationSourceKey, reason: string): void;
}): AnnotationPresentation {
  const { target } = options;
  let disposed = false;
  let source: AnnotationSourceKey | null = null;
  // Bumped whenever the bound source changes or is cleared, so in-flight
  // results can tell they belong to a retired generation.
  let generation = 0;
  let presentedRevision = 0;
  let pending: { revision: number; scene: PresentedElement[] } | null = null;
  let inFlight: Promise<void> | null = null;
  let waiters: Waiter[] = [];

  const notify = (fn: () => void) => { try { fn(); } catch { /* observers cannot break serialization */ } };
  const settle = (match: (waiter: Waiter) => boolean, result: PresentationResult) => {
    const keep: Waiter[] = [];
    for (const waiter of waiters) (match(waiter) ? waiter.resolve(result) : keep.push(waiter));
    waiters = keep;
  };
  const retire = (reason: string) => {
    generation++;
    pending = null;
    presentedRevision = 0;
    settle(() => true, { ok: false, reason });
  };

  function pump() {
    if (inFlight || disposed) return;
    inFlight = (async () => {
      while (!disposed && pending && source) {
        const bound = source, boundGeneration = generation, next = pending;
        pending = null;
        let result: { ok: boolean; reason?: string };
        try {
          result = await target.write(bound, next.revision, next.scene);
        } catch {
          result = { ok: false, reason: "native-write-failed" };
        }
        if (disposed || boundGeneration !== generation) continue;  // retired epoch: drop its ACK
        if (result.ok) {
          presentedRevision = Math.max(presentedRevision, next.revision);
          settle(waiter => waiter.revision <= presentedRevision, { ok: true });
          notify(() => options.onPresented(bound, next.revision));
        } else {
          const reason = result.reason ?? "native-write-failed";
          // Waiters for this or older revisions learn of the failure; newer
          // scenes already queued still get their chance.
          settle(waiter => waiter.revision <= next.revision, { ok: false, reason });
          notify(() => options.onFailed(bound, reason));
        }
      }
    })().finally(() => {
      inFlight = null;
      if (!disposed && pending) pump();
    });
  }

  return {
    apply(key, revision, scene) {
      if (disposed) return Promise.resolve({ ok: false, reason: "disposed" });
      if (!source || !sameSource(source, key)) {
        if (source) retire("source-changed");
        source = key;
      }
      if (revision <= presentedRevision) return Promise.resolve({ ok: true });
      if (!pending || revision >= pending.revision) pending = { revision, scene: toPresentedElements(scene) };
      const done = new Promise<PresentationResult>(resolve => waiters.push({ revision, resolve }));
      pump();
      return done;
    },
    async clear(key) {
      if (disposed || !source || !sameSource(source, key)) return;
      retire("cleared");
      source = null;
      await target.clear(key);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      retire("disposed");
      source = null;
      target.dispose();
    },
  };
}
