/** @typedef {{ kind: 'screen', displayId: number } | { kind: 'window', windowId: string }} SharingSource */
/** @typedef {import('electron').Rectangle} Rect */
/** Both renderers stay mounted; switching never resizes/reloads the media window.
 * @param {{ getDisplay?: (id: number) => { workArea: Rect } | undefined, getDisplays?: () => { bounds: Rect }[],
 *   locateWindowDisplay?: (source: Extract<SharingSource, { kind: 'window' }>) => Promise<number | null>,
 *   isCurrentSource?: (source: SharingSource) => boolean,
 *   screen?: { on: (event: 'display-removed', fn: (event: unknown, display: { bounds: Rect }) => void) => unknown,
 *     removeListener: (event: 'display-removed', fn: (event: unknown, display: { bounds: Rect }) => void) => unknown } }} [placement]
 */
export function installMeetingCompactWindow(main, full, mini, getWorkArea, placement = {}) {
  let compact = false;
  let ready = false;
  let switching = false;
  let disposed = false;
  let sharing = false;
  let keepMeetingVisible = false;
  /** @type {SharingSource | null} */
  let source = null;
  let lookupStarted = false;
  let placementGeneration = 0;
  const userMove = () => { if (sharing) placementGeneration++; };
  const sameBounds = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  const placeSharingBar = (area) => {
    const width = Math.min(620, area.width);
    mini.setMinimumSize?.(width, 56);
    mini.setBounds({ x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.max(0, area.height - 72), width, height: 56 });
  };
  const placeForSource = () => {
    if (lookupStarted || source?.kind !== 'window' || !placement.locateWindowDisplay) return;
    lookupStarted = true;
    const generation = ++placementGeneration;
    const initial = mini.getBounds();
    const queriedSource = source;
    const apply = id => {
      if (id === null || generation !== placementGeneration || disposed || !sharing || mini.isDestroyed() || !sameBounds(initial, mini.getBounds())) return;
      if (placement.isCurrentSource && !placement.isCurrentSource(queriedSource)) return;
      const display = placement.getDisplay?.(id);
      if (display) placeSharingBar(display.workArea);
    };
    try { void placement.locateWindowDisplay(queriedSource).then(apply).catch(() => {}); }
    catch { /* A failed geometry query must not interrupt sharing. */ }
  };
  const enter = (hideFull = false) => {
    if (!ready || switching || disposed || full.isDestroyed() || mini.isDestroyed()) return;
    switching = true;
    try {
      if (!compact) {
        const area = getWorkArea(full.getBounds());
        if (sharing) {
          const selected = source?.kind === 'screen' ? placement.getDisplay?.(source.displayId) : undefined;
          placeSharingBar(selected?.workArea ?? area);
        } else {
          mini.setMinimumSize?.(Math.min(260, area.width), 82);
          mini.setBounds({ x: area.x + Math.max(0, area.width - 276), y: area.y + 16, width: 260, height: 82 });
        }
      }
      compact = true;
      if (mini.isMinimized()) mini.restore();
      mini.setAlwaysOnTop(true, "floating");
      mini.setContentProtection?.(true);
      mini.showInactive();
      if (hideFull && !keepMeetingVisible && full.isVisible()) full.hide();
      if (sharing) placeForSource();
    } finally { switching = false; }
  };
  const restore = () => {
    if (disposed || switching || full.isDestroyed()) return;
    switching = true;
    try {
      if (!sharing) compact = false;
      if (full.isMinimized()) full.restore();
      full.show();
      full.focus();
      if (!mini.isDestroyed() && !sharing) mini.hide();
    } finally { switching = false; }
  };
  const checkVisibility = () => {
    if (!ready || disposed || switching || full.isDestroyed()) return;
    if (!full.isVisible() || full.isMinimized() || !full.isFocused()) {
      if (!compact || (!mini.isDestroyed() && !mini.isVisible())) enter();
    }
  };
  const requestClose = (event) => {
    if (disposed) return;
    event.preventDefault();
    restore();
    full.close(); // Existing beforeunload opens the leave/end confirmation.
  };
  const minimizeFull = () => enter(true);
  const blurFull = () => enter();
  const focusFull = () => {
    if (switching || disposed) return;
    if (sharing) { enter(); return; }
    compact = false;
    if (!mini.isDestroyed()) mini.hide();
  };
  const miniHidden = () => { if (compact) enter(); };
  const displayRemoved = (_event, removed) => {
    if (!sharing || !compact || disposed || full.isDestroyed() || mini.isDestroyed()) return;
    const bar = mini.getBounds();
    const displays = placement.getDisplays?.();
    if (!displays?.length) return;
    const overlap = bounds => Math.max(0, Math.min(bar.x + bar.width, bounds.x + bounds.width) - Math.max(bar.x, bounds.x)) *
      Math.max(0, Math.min(bar.y + bar.height, bounds.y + bounds.height) - Math.max(bar.y, bounds.y));
    const remaining = Math.max(...displays.map(({ bounds }) => overlap(bounds)));
    if (remaining > 0 && remaining >= overlap(removed.bounds)) return;
    placementGeneration++;
    placeSharingBar(getWorkArea(full.getBounds()));
  };
  full.on("minimize", minimizeFull);
  full.on("blur", blurFull);
  full.on("focus", focusFull);
  full.on("hide", blurFull);
  main.on("minimize", checkVisibility);
  main.on("hide", checkVisibility);
  mini.on("hide", miniHidden);
  mini.on("minimize", miniHidden);
  mini.on("close", requestClose);
  mini.on("will-move", userMove);
  placement.screen?.on('display-removed', displayRemoved);
  const timer = setInterval(checkVisibility, 500);
  timer.unref?.();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    full.removeListener("minimize", minimizeFull);
    full.removeListener("blur", blurFull);
    full.removeListener("focus", focusFull);
    full.removeListener("hide", blurFull);
    main.removeListener("minimize", checkVisibility);
    main.removeListener("hide", checkVisibility);
    mini.removeListener("hide", miniHidden);
    mini.removeListener("minimize", miniHidden);
    mini.removeListener("close", requestClose);
    mini.removeListener("will-move", userMove);
    placement.screen?.removeListener('display-removed', displayRemoved);
    if (!mini.isDestroyed()) mini.destroy();
  };
  full.once("closed", dispose);
  return {
    isCompact: () => compact, restore, checkVisibility,
    /** @param {boolean} value @param {SharingSource | null} [nextSource] */
    setSharing(value, nextSource = null, keepVisible = false) {
      if (disposed || (sharing === value && (!value || (source === nextSource && keepMeetingVisible === keepVisible)))) return;
      const starting = value && (!sharing || (keepMeetingVisible && !keepVisible));
      const endingWhiteboard = !value && keepMeetingVisible;
      sharing = value;
      keepMeetingVisible = value && keepVisible;
      source = value ? nextSource : null;
      lookupStarted = false;
      placementGeneration++;
      compact = false;
      if (sharing) enter(starting);
      else if (endingWhiteboard) {
        if (full.isVisible() && !full.isMinimized() && full.isFocused()) focusFull();
        else checkVisibility();
      } else restore();
    },
    markReady() {
      ready = true;
      mini.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      if (sharing && !compact) enter(true);
      else if (!full.isVisible() || full.isMinimized() || !full.isFocused()) enter();
    },
  };
}
