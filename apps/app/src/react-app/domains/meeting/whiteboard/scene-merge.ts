// Echo control for the Excalidraw adapter.
//
// `updateScene` with CaptureUpdateAction.NEVER only controls the undo history; it
// still fires onChange. Instead of racing a suppression window, track the exact
// element stamps that are already accounted for (server-confirmed or just applied)
// and report only what differs. Pointer moves and selection changes change no
// stamp, so they never look like edits.

export type StampedElement = { id: string; version: number; versionNonce: number };

type Stamp = { version: number; versionNonce: number };

export type ChangeTracker = {
  /** Apply incoming elements, retaining the live object the editor is still mutating. */
  applyIncoming(elements: readonly StampedElement[], active: readonly StampedElement[]): StampedElement[];
  /** Record elements applied from the server or already reconciled elsewhere. */
  markKnown(elements: readonly StampedElement[]): void;
  /** Local edits not yet accounted for; also marks them known. */
  changed(elements: readonly StampedElement[]): StampedElement[];
  reset(): void;
  size(): number;
};

function same(stamp: Stamp | undefined, element: StampedElement) {
  return stamp !== undefined && stamp.version === element.version && stamp.versionNonce === element.versionNonce;
}

export function createChangeTracker(): ChangeTracker {
  let known = new Map<string, Stamp>();
  return {
    applyIncoming(elements, active) {
      const live = new Map(active.map(element => [element.id, element]));
      const merged = elements.map(element => {
        const local = live.get(element.id);
        if (local) { live.delete(element.id); return local; }
        known.set(element.id, { version: element.version, versionNonce: element.versionNonce });
        return element;
      });
      return [...merged, ...live.values()];
    },
    markKnown(elements) {
      for (const element of elements) known.set(element.id, { version: element.version, versionNonce: element.versionNonce });
    },
    changed(elements) {
      const changed = elements.filter((element) => !same(known.get(element.id), element));
      for (const element of changed) known.set(element.id, { version: element.version, versionNonce: element.versionNonce });
      return changed;
    },
    reset() { known = new Map(); },
    size: () => known.size,
  };
}

/**
 * Elements the remote page must not yank: the text element being edited and, while
 * the pointer is down, everything currently selected (a drag in progress).
 */
export function draftElementIds(
  editingElementId: string | null | undefined,
  selectedElementIds: Record<string, boolean> | undefined,
  pointerDown: boolean,
): Set<string> {
  const ids = new Set<string>();
  if (editingElementId) ids.add(editingElementId);
  if (pointerDown && selectedElementIds) {
    for (const [id, selected] of Object.entries(selectedElementIds)) if (selected) ids.add(id);
  }
  return ids;
}
