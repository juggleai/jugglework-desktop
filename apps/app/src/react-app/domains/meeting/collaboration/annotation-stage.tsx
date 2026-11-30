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
import { createViewerStage, type PreviewElement, type ViewerTool } from "./stage";
import { createAnnotationTransport, meetingAnnotationHttp } from "./transport";
import { createViewerSource, type ViewerState } from "./viewer-source";
import { annotationEndText } from "./end-reason";

export type AnnotationStageProps = {
  tile: MediaTile;
  meetingId: string;
  chatroomId: string;
  selfSessionId: string;
  /** The sharer's current participant session; drawing binds to its source only. */
  owner: { userId: string; sessionId: string };
  /** User-facing notice (rejected stroke, annotation ended). */
  onNotice?(message: string): void;
  /** The local user hosts the meeting and may end this source for everyone. */
  isHost?: boolean;
};

/** Video size as rendered by the sibling <video>, from the track settings. */
function trackSize(tile: MediaTile) {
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

  const stage = useMemo(() => createViewerStage({
    submit: operation => viewer.current?.submit(operation) ?? Promise.resolve("rejected" as const),
    onPreview: setPreview,
    onRejected: () => notice.current?.("这一笔没有被接受，可能是权限已变化或标注已达上限。"),
    selfSessionId,
  }), [selfSessionId]);
  useEffect(() => () => stage.dispose(), [stage]);

  const writable = state.status === "ready" && state.writable;
  // Accepted strokes leave the preview once the sharer presented a scene containing them.
  useEffect(() => {
    if (state.status === "none" || !state.collab) return;
    stage.setScene(state.collab.elements);
    stage.presented(new Set(state.collab.elements.map(e => e.id)));
  }, [stage, state]);

  const rect = () => {
    const box = layer.current?.getBoundingClientRect();
    const size = trackSize(tile);
    return box ? videoContentRect({ x: box.left, y: box.top, width: box.width, height: box.height }, size) : null;
  };
  useEffect(() => {
    stage.setInput({ writable: writable && drawing, rect: rect(), color, size: 4, tool });
  });
  useEffect(() => {
    const element = layer.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    // Any layout change cancels the current draft (setInput sees a new rect).
    const observer = new ResizeObserver(() => stage.setInput({ writable: writable && drawing, rect: rect(), color, size: 4, tool }));
    observer.observe(element);
    return () => observer.disconnect();
  });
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
          stage.down({ x: event.clientX, y: event.clientY });
        }}
        onPointerMove={event => { if (drawing) stage.move({ x: event.clientX, y: event.clientY }); }}
        onPointerUp={event => { if (drawing) stage.up({ x: event.clientX, y: event.clientY }); }}
        onPointerCancel={() => stage.cancel()}
      >
        {content && box ? (
          <svg className="annotation-stage-preview" width={box.width} height={box.height} aria-hidden>
            {preview.map(element => <PreviewShape key={element.id} element={element}
              map={(x, y) => [content.x - box.left + x * content.width, content.y - box.top + y * content.height]} />)}
          </svg>
        ) : null}
      </div>
      <div className="annotation-stage-tools">
        {drawing ? TOOLS.map(([value, label]) => (
          <button key={value} type="button" className="annotation-stage-tool" aria-pressed={tool === value}
            title={label} onClick={() => setTool(value)}>{label}</button>
        )) : null}
        {drawing ? MEETING_ANNOTATION_COLORS.map(value => (
          <button key={value} type="button" className="annotation-stage-color" aria-label={`颜色 ${value}`} aria-pressed={color === value}
            style={{ background: value }} onClick={() => setColor(value)} />
        )) : null}
        {drawing ? (
          <button type="button" className="annotation-stage-undo" disabled={!state.canUndo}
            title="撤销我的上一笔" onClick={() => void viewer.current?.undo()}>撤销</button>
        ) : null}
        {props.isHost ? (
          <button type="button" className="annotation-stage-undo" title="结束这个共享画面上所有人的标注，共享继续"
            onClick={() => void viewer.current?.hostClose().then(ok => { if (!ok) notice.current?.("无法结束标注，请重试。"); })}>结束标注</button>
        ) : null}
        <button type="button" className="annotation-stage-toggle" aria-pressed={drawing} disabled={!writable}
          title={writable ? (drawing ? "停止在共享画面上标注" : "在共享画面上标注") : state.status === "ready" ? "共享者未允许参会者标注" : "标注同步中"}
          onClick={() => setDrawing(value => !value)}>
          {drawing ? "停止标注" : writable ? "标注" : state.status === "ready" ? "等待共享者允许标注" : "标注同步中"}
        </button>
      </div>
    </>
  );
}

const TOOLS: ReadonlyArray<[ViewerTool, string]> = [
  ["pen", "笔"], ["highlighter", "荧光笔"], ["rectangle", "矩形"], ["ellipse", "椭圆"], ["arrow", "箭头"], ["eraser", "橡皮"],
];

/** Local preview only; the shared video carries the formal ink. */
function PreviewShape({ element, map }: { element: PreviewElement; map(x: number, y: number): [number, number] }) {
  const common = { fill: "none", stroke: element.color, strokeWidth: element.size, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, opacity: 0.8 };
  if (element.type === "stroke") {
    return <polyline {...common} strokeWidth={element.highlight ? element.size * 4 : element.size} opacity={element.highlight ? 0.35 : 0.8}
      points={pairs(element.points).map(([x, y]) => map(x, y).join(",")).join(" ")} />;
  }
  const [x1, y1] = map(element.x1, element.y1), [x2, y2] = map(element.x2, element.y2);
  if (element.kind === "rectangle") return <rect {...common} x={Math.min(x1, x2)} y={Math.min(y1, y2)} width={Math.abs(x2 - x1)} height={Math.abs(y2 - y1)} />;
  if (element.kind === "ellipse") return <ellipse {...common} cx={(x1 + x2) / 2} cy={(y1 + y2) / 2} rx={Math.abs(x2 - x1) / 2} ry={Math.abs(y2 - y1) / 2} />;
  const angle = Math.atan2(y2 - y1, x2 - x1), head = Math.max(12, element.size * 3.5);
  const wing = (side: 1 | -1) => [x2 - head * Math.cos(angle - side * Math.PI / 7), y2 - head * Math.sin(angle - side * Math.PI / 7)].join(",");
  return <polyline {...common} points={`${x1},${y1} ${x2},${y2} ${wing(1)} ${x2},${y2} ${wing(-1)}`} />;
}

function pairs(points: number[]) {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < points.length; i += 2) out.push([points[i], points[i + 1]]);
  return out;
}
