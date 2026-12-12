import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from "react";
import type { UIMessage } from "ai";

import { getMessagesText } from "@/components/chat/utils";
import { toast } from "@/components/ui/sonner";
import { currentLocale } from "@/i18n";
import { cn } from "@/lib/utils";

const MIN_NAVIGATION_GUTTER_PX = 48;
const MIN_SCROLL_OVERFLOW_PX = 48;
const ACTIVE_LINE_VIEWPORT_RATIO = 0.28;
const ACTIVE_LINE_MAX_PX = 180;
const PREVIEW_MAX_LENGTH = 240;
const NAVIGATION_ITEM_PITCH_REM = 0.625;
const MARKER_SCALES_BY_DISTANCE = [2.8, 2.2, 1.6, 1.25] as const;

export type SessionQuickNavigationEntry = {
  messageId: string;
  preview: string;
};

function userMessagePreview(message: UIMessage) {
  const text = getMessagesText([message]).replace(/\s+/g, " ").trim();
  if (text) {
    return text.length > PREVIEW_MAX_LENGTH
      ? `${text.slice(0, PREVIEW_MAX_LENGTH - 1).trimEnd()}…`
      : text;
  }

  const attachments = message.parts
    .flatMap((part) => part.type === "file" && part.filename?.trim() ? [part.filename.trim()] : [])
    .join(", ");
  return attachments.length > PREVIEW_MAX_LENGTH
    ? `${attachments.slice(0, PREVIEW_MAX_LENGTH - 1).trimEnd()}…`
    : attachments;
}

/** One timeline stop per visible user-authored task turn. */
export function buildSessionQuickNavigationEntries(messages: UIMessage[]): SessionQuickNavigationEntry[] {
  return messages.flatMap((message) => {
    if (message.role !== "user" || !message.id.trim()) return [];
    const preview = userMessagePreview(message);
    return preview ? [{ messageId: message.id, preview }] : [];
  });
}

/** Preserve persisted ordering, preferring live previews and appending new turns. */
export function mergeTaskEntries(index: SessionQuickNavigationEntry[] | undefined, live: SessionQuickNavigationEntry[]) {
  if (!index?.length) return live;
  const entries = new Map(index.map((entry) => [entry.messageId, entry]));
  for (const entry of live) entries.set(entry.messageId, entry);
  return [...entries.values()];
}

/** Resolve the last task turn that has crossed the reading activation line. */
export function resolveActiveQuickNavigationIndex(
  messageTops: number[],
  activationLine: number,
  atBottom: boolean,
) {
  if (messageTops.length === 0) return -1;
  if (atBottom) return messageTops.length - 1;

  let activeIndex = 0;
  for (let index = 0; index < messageTops.length; index += 1) {
    if (messageTops[index] === Number.POSITIVE_INFINITY) continue;
    if ((messageTops[index] ?? Number.POSITIVE_INFINITY) > activationLine) break;
    activeIndex = index;
  }
  return activeIndex;
}

export function resolveVisibleQuickNavigationIndices(
  messageTops: number[],
  contentBottom: number,
  viewportTop: number,
  viewportBottom: number,
) {
  return messageTops.flatMap((turnTop, index) => {
    if (turnTop === Number.POSITIVE_INFINITY) return [];
    const nextTurnTop = messageTops[index + 1];
    const turnBottom = Number.isFinite(nextTurnTop) ? nextTurnTop : contentBottom;
    return turnBottom > viewportTop && turnTop < viewportBottom ? [index] : [];
  });
}

export function shouldShowSessionQuickNavigation(
  entryCount: number,
  scrollOverflow: number,
  leftContentGutter: number,
) {
  return entryCount > 1 &&
    scrollOverflow >= MIN_SCROLL_OVERFLOW_PX &&
    leftContentGutter >= MIN_NAVIGATION_GUTTER_PX;
}

export function resolveQuickNavigationMarkerScale(index: number, interactionIndex: number | null) {
  if (interactionIndex === null) return 1;
  return MARKER_SCALES_BY_DISTANCE[Math.abs(index - interactionIndex)] ?? 1;
}

function messageElementsById(container: HTMLElement) {
  const elements = new Map<string, HTMLElement>();
  for (const element of container.querySelectorAll('[data-message-role="user"][data-message-id]')) {
    if (!(element instanceof HTMLElement)) continue;
    const messageId = element.dataset.messageId?.trim();
    if (messageId) elements.set(messageId, element);
  }
  return elements;
}

type SessionQuickNavigationProps = {
  messages: UIMessage[];
  indexedEntries?: SessionQuickNavigationEntry[];
  loadOlder?: () => Promise<boolean>;
  historyCursor: string | null;
  historyGeneration: string;
  containerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  onNavigate: (messageId: string, behavior?: ScrollBehavior) => void;
  leftOffset?: number;
};

export function SessionQuickNavigation({
  messages,
  indexedEntries,
  loadOlder,
  historyCursor,
  historyGeneration,
  containerRef,
  contentRef,
  onNavigate,
  leftOffset = 8,
}: SessionQuickNavigationProps) {
  const entries = useMemo(() => mergeTaskEntries(indexedEntries, buildSessionQuickNavigationEntries(messages)), [indexedEntries, messages]);
  const [pending, setPending] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [visibleTurnIndices, setVisibleTurnIndices] = useState<number[]>([]);
  const [visible, setVisible] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const frameRef = useRef<number | null>(null);
  const zh = currentLocale() === "zh";

  // Each committed page supplies the next cursor. Re-check the DOM before loading more.
  const advanceJump = useEffectEvent((target: string) => {
    const container = containerRef.current;
    if (!container) return;
    if (messageElementsById(container).has(target)) {
      onNavigate(target, "auto");
      setPending(null);
      return;
    }
    let cancelled = false;
    const fail = () => {
      if (cancelled) return;
      setPending(null);
      toast.warning(zh ? "无法定位该任务，请重试" : "Could not locate this task. Try again.");
    };
    if (!loadOlder) fail();
    else void loadOlder().then((loaded) => { if (!loaded) fail(); }, fail);
    return () => { cancelled = true; };
  });
  useEffect(() => {
    if (pending) return advanceJump(pending);
  }, [pending, historyCursor, historyGeneration]);

  const refresh = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const overflow = container.scrollHeight - container.clientHeight;
    const containerRect = container.getBoundingClientRect();
    const contentRect = contentRef.current?.getBoundingClientRect();
    const leftContentGutter = contentRect
      ? Math.max(0, contentRect.left - containerRect.left)
      : 0;
    setVisible(shouldShowSessionQuickNavigation(entries.length, overflow, leftContentGutter));
    if (entries.length === 0) return;

    const elements = messageElementsById(container);
    const messageTops = entries.map((entry) =>
      elements.get(entry.messageId)?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY,
    );
    // The text before the first mounted user row belongs to the preceding task.
    const firstMounted = messageTops.findIndex(Number.isFinite);
    const preceding = firstMounted < 0 ? entries.length - 1 : firstMounted - 1;
    if (preceding >= 0) messageTops[preceding] = Number.NEGATIVE_INFINITY;
    const activationLine = containerRect.top + Math.min(
      ACTIVE_LINE_MAX_PX,
      container.clientHeight * ACTIVE_LINE_VIEWPORT_RATIO,
    );
    const atBottom = overflow - container.scrollTop <= 2;
    const nextIndex = resolveActiveQuickNavigationIndex(messageTops, activationLine, atBottom);
    if (nextIndex >= 0) setActiveIndex(nextIndex);
    setVisibleTurnIndices(resolveVisibleQuickNavigationIndices(
      messageTops,
      contentRect?.bottom ?? containerRect.bottom,
      containerRect.top,
      containerRect.bottom,
    ));
  }, [containerRef, contentRef, entries]);

  const scheduleRefresh = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null;
      refresh();
    });
  }, [refresh]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    scheduleRefresh();
    container.addEventListener("scroll", scheduleRefresh, { passive: true });
    window.addEventListener("resize", scheduleRefresh);
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(scheduleRefresh);
    resizeObserver?.observe(container);
    if (contentRef.current) resizeObserver?.observe(contentRef.current);

    return () => {
      container.removeEventListener("scroll", scheduleRefresh);
      window.removeEventListener("resize", scheduleRefresh);
      resizeObserver?.disconnect();
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [containerRef, contentRef, scheduleRefresh]);

  if (!visible) return null;

  const navigationLabel = zh ? "任务快速导航" : "Task quick navigation";
  const interactionIndex = hoveredIndex ?? focusedIndex;
  return (
    <nav
      aria-label={navigationLabel}
      aria-busy={Boolean(pending)}
      className="pointer-events-none absolute inset-y-5 z-20 flex w-11 items-center py-1"
      style={{ left: `${leftOffset}px` }}
      data-testid="session-quick-navigation"
    >
      <div
        className="grid h-full w-full items-center"
        style={{
          height: `min(${entries.length * NAVIGATION_ITEM_PITCH_REM}rem, 64%)`,
          gridTemplateRows: `repeat(${entries.length}, minmax(0, 1fr))`,
        }}
      >
        {entries.map((entry, index) => {
          const active = visibleTurnIndices.includes(index);
          const interacting = index === interactionIndex;
          const markerScale = resolveQuickNavigationMarkerScale(index, interactionIndex);
          const ratio = entries.length <= 1 ? 0 : index / (entries.length - 1);
          const previewPosition = ratio < 0.2
            ? "top-0"
            : ratio > 0.8
              ? "bottom-0"
              : "top-1/2 -translate-y-1/2";
          const itemLabel = zh
            ? `跳转到第 ${index + 1} 个任务：${entry.preview}`
            : `Jump to task ${index + 1}: ${entry.preview}`;

          return (
            <button
              key={entry.messageId}
              type="button"
              aria-label={itemLabel}
              aria-current={index === activeIndex ? "step" : undefined}
              className="group pointer-events-auto relative flex h-full min-h-1 w-full items-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-2"
              onMouseEnter={() => setHoveredIndex(index)}
              onMouseLeave={() => setHoveredIndex((current) => current === index ? null : current)}
              onFocus={() => setFocusedIndex(index)}
              onBlur={() => setFocusedIndex((current) => current === index ? null : current)}
              onClick={() => {
                setActiveIndex(index);
                setVisibleTurnIndices([index]);
                const container = containerRef.current;
                if (container && messageElementsById(container).has(entry.messageId)) {
                  setPending(null);
                  onNavigate(entry.messageId, "smooth");
                } else {
                  setPending(entry.messageId);
                }
              }}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "block h-0.5 w-1.5 origin-left rounded-full transition-[transform,background-color,opacity] duration-200 ease-out",
                  active || interacting
                    ? "bg-foreground opacity-100"
                    : "bg-muted-foreground/45",
                )}
                style={{ transform: `scaleX(${markerScale})` }}
              />
              <span
                className={cn(
                  "pointer-events-none absolute left-9 z-40 w-[min(22rem,calc(100vw-7rem))] rounded-2xl border border-border/70 bg-popover/95 px-4 py-3 text-left text-popover-foreground opacity-0 shadow-[0_16px_40px_rgba(15,23,42,0.14)] backdrop-blur-xl transition-[opacity,transform] duration-200 group-hover:translate-x-1 group-hover:opacity-100 group-focus-visible:translate-x-1 group-focus-visible:opacity-100 dark:shadow-[0_18px_44px_rgba(0,0,0,0.42)]",
                  previewPosition,
                )}
                role="tooltip"
              >
                <span className="line-clamp-3 block text-sm font-medium leading-6 tracking-[-0.01em]">
                  {entry.preview}
                </span>
                <span className="mt-1.5 block text-[11px] tabular-nums text-muted-foreground">
                  {zh ? `任务 ${index + 1} / ${entries.length}` : `Task ${index + 1} / ${entries.length}`}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
