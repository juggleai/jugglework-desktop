/** The sandbox only needs a rectangle when nothing covers it: an overlay means "no layout". */
export type JuggleGameRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width?: number;
  height?: number;
};

/** Below this the three columns stop fitting side by side and become drawers. */
export const JUGGLEGAME_COMPACT_WIDTH = 1024;

/**
 * Measured on the surface, not the viewport: the shell can collapse the rail, so the same window
 * can hold three columns or need drawers. A zero width means "not laid out yet", which is not compact.
 */
export const juggleGameIsCompact = (surfaceWidth: number) => surfaceWidth > 0 && surfaceWidth < JUGGLEGAME_COMPACT_WIDTH;

const hasArea = (rect: JuggleGameRect) => (rect.width ?? rect.right - rect.left) > 0 && (rect.height ?? rect.bottom - rect.top) > 0;

export const juggleGameOverlaps = (canvas: JuggleGameRect, overlay: JuggleGameRect) =>
  overlay.left < canvas.right && overlay.right > canvas.left && overlay.top < canvas.bottom && overlay.bottom > canvas.top;

/**
 * A toast, a rail tooltip, a dialog or an open drawer all mean the same thing to the sandbox: it is
 * not the thing a person is looking at, so reporting its rectangle would put a browser view over
 * the overlay. Overlays with no area are ignored because a hidden element reports a zero box.
 */
export function juggleGameOccluded(canvas: JuggleGameRect, overlays: JuggleGameRect[], drawerOpen = false) {
  if (drawerOpen) return true;
  return overlays.some(overlay => hasArea(overlay) && juggleGameOverlaps(canvas, overlay));
}
