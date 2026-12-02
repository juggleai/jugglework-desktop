/** @jsxImportSource react */
// Participant drawing layer over a remote share tile.
//
// Formal ink is never drawn here: it arrives in the shared video. The layer
// only shows the participant's own draft and not-yet-presented strokes, and is
// mounted only while the sharer's source allows participants to draw.
import { useEffect, useMemo, useRef, useState } from "react";
import { MEETING_ANNOTATION_COLORS } from "@jugglework/types/meeting-annotation";
import type { MediaTile } from "../zego-adapter";
import { subscribeMeetingCollabNotices } from "./notices";
import { meetingCollabEnabled } from "./meeting-annotation-collab";
import { videoContentRect } from "./geometry";
import { createViewerStage, type PreviewElement, type ViewerStage, type ViewerTool } from "./stage";

/** How often to read the sharer's presentedRevision while a stroke waits to be presented. */
const PRESENT_POLL_MS = 1_000;
import { createAnnotationTransport, meetingAnnotationHttp } from "./transport";
import { createViewerSource, type ViewerState } from "./viewer-source";
import { annotationEndText } from "./end-reason";
import { AnnotationToolbar } from "../../annotation/annotation-toolbar";
import { annotationArrowHeadSize, annotationInkStyle } from "../window-annotation-events";

export type AnnotationStageProps = {
  tile: MediaTile;
  meetingId: string;
  chatroomId: string;
  selfSessionId: string;
  /** The sharer's current participant session; drawing binds to its source only. */
  owner: { userId: string; sessionId: string };
  /** User-facing notice (rejected stroke, annotation ended). */
  onNotice?(message: string): void;
};

/**
 * The picture size of the share. A remote track's getSettings() carries no
 * width/height, so the sibling <video> is the source of truth; the track
 * settings are only a fallback.
 */
function pictureSize(layer: HTMLElement | null, tile: MediaTile) {
  const video = layer?.parentElement?.querySelector("video");
  if (video && video.videoWidth > 0 && video.videoHeight > 0) return { width: video.videoWidth, height: video.videoHeight };
  const settings = tile.stream.getVideoTracks()[0]?.getSettings();
  return { width: settings?.width ?? 0, height: settings?.height ?? 0 };
}

export function MeetingAnnotationStage(props: AnnotationStageProps) {
  const { tile, meetingId, chatroomId, selfSessionId, owner } = props;
  const notice = useRef(props.onNotice);
  notice.current = props.onNotice;
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<ViewerState>({ status: "none" });
  const [preview, setPreview] = useState<PreviewElement[]>([]);
  const [tool, setTool] = useState<ViewerTool>("pen");
  const [drawing, setDrawing] = useState(false);
  const [, refreshLayout] = useState(0);
  const [color, setColor] = useState<(typeof MEETING_ANNOTATION_COLORS)[number]>(MEETING_ANNOTATION_COLORS[0]);
  const layer = useRef<HTMLDivElement>(null);
  const viewer = useRef<ReturnType<typeof createViewerSource> | null>(null);

  useEffect(() => {
    let alive = true;
    void meetingCollabEnabled(meetingId, selfSessionId).then(value => { if (alive) setEnabled(value); }, () => {});
    return () => { alive = false; };
  }, [meetingId, selfSessionId]);

  useEffect(() => {
    if (!enabled) return;
    const source = createViewerSource({
      meetingId, selfSessionId, owner,
      transport: () => createAnnotationTransport({ http: meetingAnnotationHttp, sessionId: selfSessionId }),
      subscribeNotices: receive => subscribeMeetingCollabNotices(chatroomId, meetingId, receive),
      onState: next => {
        // Explain an end the participant could otherwise only infer from the toggle vanishing.
        if (next.status === "none" && next.endedReason) notice.current?.(annotationEndText(next.endedReason, "viewer"));
        setState(next);
      },
    });
    viewer.current = source;
    source.start();
    return () => { source.stop(); if (viewer.current === source) viewer.current = null; };
  }, [enabled, meetingId, chatroomId, selfSessionId, owner.userId, owner.sessionId]);

  // The stage is disposed on unmount, so an effect owns it: React StrictMode (on in the app) unmounts
  // and remounts effects once, and a memoized stage would stay disposed and ignore every stroke.
  const [stage, setStage] = useState<ViewerStage | null>(null);
  const sourceKey = state.status === "none" ? undefined : state.key;
  useEffect(() => {
    if (!sourceKey) return;
    const next = createViewerStage({
      submit: operation => viewer.current?.submitDetailed(operation) ?? Promise.resolve({ outcome: "rejected" as const }),
      onPreview: setPreview,
      onRejected: () => notice.current?.("这一笔没有被接受，可能是权限已变化或标注已达上限。"),
      selfSessionId,
    });
    setStage(next);
    return () => { next.dispose(); setStage(null); setPreview([]); };
  }, [selfSessionId, sourceKey]);

  const writable = state.status === "ready" && state.writable;
  const presentedRevision = state.status === "none" ? 0 : state.presentedRevision;
  useEffect(() => {
    if (!stage || state.status === "none" || !state.collab) return;
    stage.setScene(state.collab.elements);
  }, [stage, state]);
  // The line stays until the sharer reports (via the server's presentedRevision) that it drew the
  // stroke into the video. A report is not an event and sends no notice, so while a stroke waits we
  // read it once a second; with nothing waiting there are no extra requests. A stroke the sharer
  // never presents is dropped after PRESENT_FALLBACK_MS, so a line cannot stay in front for ever.
  useEffect(() => { stage?.presentedUpTo(presentedRevision); }, [stage, presentedRevision]);
  useEffect(() => {
    if (!stage || !stage.hasPending()) return;
    const timer = setInterval(() => {
      stage.expire();
      if (!stage.hasPending()) { clearInterval(timer); return; }
      void viewer.current?.refreshPresented();
    }, PRESENT_POLL_MS);
    return () => clearInterval(timer);
  }, [stage, preview]);

  const rect = () => {
    const box = layer.current?.getBoundingClientRect();
    const size = pictureSize(layer.current, tile);
    return box ? videoContentRect({ x: box.left, y: box.top, width: box.width, height: box.height }, size) : null;
  };
  useEffect(() => {
    stage?.setInput({ writable: writable && drawing, rect: rect(), color, size: 4, tool });
  });
  const visible = enabled && state.status !== "none";
  useEffect(() => {
    const element = layer.current;
    if (!visible || !element) return;
    const video = element.parentElement?.querySelector("video");
    const refresh = () => refreshLayout(n => n + 1);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(refresh);
    observer?.observe(element);
    video?.addEventListener?.("resize", refresh);
    return () => { observer?.disconnect(); video?.removeEventListener?.("resize", refresh); };
  }, [visible, tile]);
  useEffect(() => { if (!writable) setDrawing(false); }, [writable]);

  if (!enabled || state.status === "none") return null;
  const content = rect();
  const box = layer.current?.getBoundingClientRect();
  return (
    <>
      <div
        ref={layer}
        className="annotation-stage"
        data-drawing={drawing}
        onPointerDown={event => {
          if (!drawing) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          stage?.down({ x: event.clientX, y: event.clientY });
        }}
        onPointerMove={event => { if (drawing) stage?.move({ x: event.clientX, y: event.clientY }); }}
        onPointerUp={event => { if (drawing) stage?.up({ x: event.clientX, y: event.clientY }); }}
        onPointerCancel={() => stage?.cancel()}
      >
        {content && box ? (
          <svg className="annotation-stage-preview" width={box.width} height={box.height} aria-hidden>
            {/* Draw in the sharer's units, then project both ink and geometry like the compositor. */}
            <g transform={`translate(${content.x - box.left} ${content.y - box.top}) scale(${content.width / state.size.width} ${content.height / state.size.height})`}>
              {preview.map(item => <PreviewShape key={item.element.id} {...item}
                map={(x, y) => [x * state.size.width, y * state.size.height]} />)}
            </g>
          </svg>
        ) : null}
      </div>
      <div className="annotation-stage-tools">
        {drawing ? (
          // The sharer's own toolbar, without what a participant cannot do: mouse and laser
          // stay local, and a participant only undoes their own strokes.
          <AnnotationToolbar draggable={false} showClear={false}
            state={{ mode: "draw", tool: { tool, color, size: 4 }, history: { canUndo: state.status === "ready" && state.canUndo, canClear: false },
              capabilities: { tools: VIEWER_TOOLS, history: ["undo"] } }}
            send={command => {
              if (command.type === "tool") {
                if (command.tool.tool !== tool && isViewerTool(command.tool.tool)) setTool(command.tool.tool);
                if (command.tool.color !== color && isViewerColor(command.tool.color)) setColor(command.tool.color);
              } else if (command.type === "undo") void viewer.current?.undo();
              else if (command.type === "exit") setDrawing(false);
            }} />
        ) : null}
        {drawing ? null : (
          <button type="button" className="annotation-stage-toggle" aria-pressed={drawing} disabled={!writable}
            title={writable ? "在共享画面上标注" : state.status === "ready" ? "共享者未允许参会者标注" : "标注同步中"}
            onClick={() => setDrawing(true)}>
            {writable ? "标注" : state.status === "ready" ? "等待共享者允许标注" : "标注同步中"}
          </button>
        )}
      </div>
    </>
  );
}

/** What a participant can draw with: no mouse or laser (neither reaches the server). */
const VIEWER_TOOLS: ViewerTool[] = ["pen", "highlighter", "ellipse", "rectangle", "arrow", "eraser"];
const isViewerTool = (value: string): value is ViewerTool => (VIEWER_TOOLS as string[]).includes(value);
const isViewerColor = (value: string): value is (typeof MEETING_ANNOTATION_COLORS)[number] =>
  (MEETING_ANNOTATION_COLORS as readonly string[]).includes(value);

/** Local preview only; the shared video carries the formal ink. */
function PreviewShape({ element, phase, map }: PreviewElement & { map(x: number, y: number): [number, number] }) {
  const common = { fill: "none", stroke: element.color, strokeWidth: element.size, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, opacity: 0.8 };
  if (element.type === "stroke") {
    const style = annotationInkStyle(element);
    // Reduce the overlap if the video carries the stroke before the local preview is removed.
    const opacity = element.highlight ? (phase === "pending" ? 0.20 : style.opacity) : common.opacity;
    return <polyline {...common} strokeWidth={style.strokeWidth} opacity={opacity}
      points={pairs(element.points).map(([x, y]) => map(x, y).join(",")).join(" ")} />;
  }
  const [x1, y1] = map(element.x1, element.y1), [x2, y2] = map(element.x2, element.y2);
  if (element.kind === "rectangle") return <rect {...common} x={Math.min(x1, x2)} y={Math.min(y1, y2)} width={Math.abs(x2 - x1)} height={Math.abs(y2 - y1)} />;
  if (element.kind === "ellipse") return <ellipse {...common} cx={(x1 + x2) / 2} cy={(y1 + y2) / 2} rx={Math.abs(x2 - x1) / 2} ry={Math.abs(y2 - y1) / 2} />;
  const angle = Math.atan2(y2 - y1, x2 - x1), head = annotationArrowHeadSize(element.size);
  const wing = (side: 1 | -1) => [x2 - head * Math.cos(angle - side * Math.PI / 7), y2 - head * Math.sin(angle - side * Math.PI / 7)].join(",");
  return <polyline {...common} points={`${x1},${y1} ${x2},${y2} ${wing(1)} ${x2},${y2} ${wing(-1)}`} />;
}

function pairs(points: number[]) {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < points.length; i += 2) out.push([points[i], points[i + 1]]);
  return out;
}
