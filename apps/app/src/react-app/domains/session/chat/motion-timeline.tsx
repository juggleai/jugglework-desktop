/** @jsxImportSource react */
import { memo, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { timeline, type MotionProject } from './motion-project';
import { MotionThumbnail } from './motion-thumbnail';
import { motionDesign } from './motion-stage';
import { MotionAudioLane } from './motion-audio-lane';

type Props = {
  project: MotionProject;
  frame: number;
  playing: boolean;
  disabled: boolean;
  onSeek: (frame: number) => void;
  filmstrip?: string[];
  onOpenComposition?: (source: NonNullable<MotionProject["scenes"][number]["composition"]>, sceneId: string) => void;
  onEdit?: (patch: { sceneId: string; moveTo?: number; frames?: number }) => void;
  loadAsset?: (path: string) => Promise<Blob>;
  onVolume?: (volume: number) => void;
};

type Drag = {
  pointer: number;
  target: HTMLElement;
  origin: number;
  index: number;
  resize: boolean;
  moved: boolean;
};

const clamp = (value: number, max: number) => Math.max(1, Math.min(max, value));
const shortcuts = '回车定位 · ← → 排序 · ↑ ↓ 增减一帧';

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

const Filmstrip = memo(function Filmstrip({ frames, cells }: { frames: string[]; cells: number }) {
  return <div className="flex h-full">
    {Array.from({ length: cells }, (_, i) =>
      <img key={i} className="min-w-0 flex-1 object-cover" alt="" draggable={false}
        src={'data:image/jpeg;base64,' + frames[Math.floor(i * frames.length / cells)]} />)}
  </div>;
});

export function MotionTimeline({ project, frame, playing, disabled, onSeek, filmstrip, onOpenComposition, onEdit, loadAsset, onVolume }: Props) {
  const { fps, aspectRatio } = project;
  const design = motionDesign(aspectRatio);
  const trackHeight = 48;
  const thumbnailWidth = trackHeight * design.width / design.height;
  const shots = useMemo(() => timeline(project), [project]);
  const total = shots.at(-1)?.end ?? 0;
  const [zoom, setZoom] = useState(0);
  const [pending, setPreview] = useState<{ index: number; frames?: number; moveTo?: number }>();
  const preview = pending && shots[pending.index] ? pending : undefined;
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const scale = Math.min(60 * 2 ** zoom / fps, 8_000_000 / Math.max(total, 1));
  const length = preview?.frames ? total + preview.frames - shots[preview.index].frames : total;
  const width = length * scale;
  const head = Math.max(0, Math.min(width - 1, frame * scale));
  const duration = length / fps;
  const step = Math.max(1, Math.ceil(56 / (scale * fps)), Math.ceil(duration / 500));

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || !playing || drag.current) return;
    if (head < node.scrollLeft || head >= node.scrollLeft + node.clientWidth - 4) {
      node.scrollLeft = Math.max(0, head - node.clientWidth / 4);
    }
  }, [head, playing]);

  function clear() {
    const active = drag.current;
    drag.current = null;
    if (active?.target.hasPointerCapture(active.pointer)) active.target.releasePointerCapture(active.pointer);
  }

  useLayoutEffect(() => {
    setPreview(undefined);
    return clear;
  }, [disabled, project.id, project.revision, zoom]);

  function cancel() {
    clear();
    setPreview(undefined);
  }

  function position(event: PointerEvent) {
    return event.clientX + (viewport.current?.scrollLeft ?? 0);
  }

  function begin(event: PointerEvent<HTMLElement>, index: number, resize: boolean) {
    if (disabled || event.button !== 0 || drag.current) return;
    event.currentTarget.parentElement?.querySelector('button')?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    suppressClick.current = resize;
    drag.current = { pointer: event.pointerId, target: event.currentTarget, origin: position(event), index, resize, moved: false };
  }

  function update(event: PointerEvent, finish: boolean) {
    const active = drag.current;
    if (!onEdit || disabled || !active || active.pointer !== event.pointerId) return;
    const { index, resize } = active;
    const shot = shots[index];
    const delta = position(event) - active.origin;
    active.moved ||= Math.abs(delta) >= (resize ? 1 : 4);
    if (finish) cancel();
    if (!active.moved) return;
    suppressClick.current = true;
    if (resize) {
      const frames = clamp(shot.frames + Math.round(delta / scale), fps * 3600);
      if (!finish) setPreview({ index, frames });
      else if (frames !== shot.frames) onEdit({ sceneId: shot.id, frames });
    } else {
      // Exclude the source so the insertion slot is already the final index.
      const cursor = (position(event) - (viewport.current?.getBoundingClientRect().left ?? 0)) / scale;
      const moveTo = shots.filter((item, i) => i !== index && item.start + item.frames / 2 < cursor).length;
      if (!finish) setPreview({ index, moveTo });
      else if (moveTo !== index) onEdit({ sceneId: shot.id, moveTo });
    }
  }

  function seek(ratio: number) {
    if (!disabled && total && Number.isFinite(ratio)) onSeek(Math.max(0, Math.min(total - 1, Math.floor(ratio * total))));
  }

  const destination = preview?.moveTo;
  const marker = destination === undefined ? undefined :
    destination > preview!.index ? shots[destination].end : shots[destination].start;
  return <section aria-label="时间轴" style={{ minWidth: 0, width: '100%', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, height: 28 }}>
      <span aria-live="polite" style={{ flex: 1, overflow: 'hidden', whiteSpace: 'nowrap' }}>
        {preview ? (preview.frames ? `时长 ${preview.frames} 帧` : `移至第 ${destination! + 1} 镜`) :
          `${clock(frame / fps)} / ${clock(duration)}`}
      </span>
      <label style={{ display: 'flex', gap: 4 }}>缩放<input type="range" min={-3} max={4} value={zoom}
        disabled={disabled || !!preview} onChange={e => setZoom(Number(e.currentTarget.value))} style={{ width: 84 }} /></label>
    </div>
    <div ref={viewport} style={{ overflowX: 'auto', scrollbarWidth: 'thin' }}>
      <div style={{ position: 'relative', width, isolation: 'isolate' }}>
        <button type="button" aria-label="时间标尺" disabled={disabled}
          onClick={e => {
            const rect = e.currentTarget.getBoundingClientRect();
            seek((e.clientX - rect.left) / rect.width);
          }} style={{ position: 'relative', display: 'block', width: '100%', height: 20, padding: 0, border: 0,
            background: 'transparent', color: 'inherit', overflow: 'hidden', cursor: 'crosshair' }}>
          {Array.from({ length: Math.ceil(duration / step) }, (_, i) => <span key={i} style={{ position: 'absolute',
            left: i * step * fps * scale, bottom: 2, borderLeft: '1px solid', paddingLeft: 3, opacity: .65, fontSize: 10 }}>
            {clock(i * step)}
          </span>)}
        </button>
        <div style={{ position: 'relative', display: 'flex', height: trackHeight, marginBottom: 4, userSelect: 'none' }}
          onDragStart={e => e.preventDefault()} onPointerMove={e => update(e, false)} onPointerUp={e => update(e, true)}
          onPointerCancel={e => { if (drag.current?.pointer === e.pointerId) cancel(); }}
          onLostPointerCapture={e => { if (drag.current?.pointer === e.pointerId) cancel(); }}>
          {shots.map((shot, index) => {
            const frames = preview?.index === index ? preview.frames ?? shot.frames : shot.frames;
            const pixels = frames * scale;
            const cells = Math.min(filmstrip?.length ?? 0, 24, Math.ceil(pixels / thumbnailWidth));
            const current = frame >= shot.start && frame < shot.end;
            return <div key={shot.id} style={{ position: 'relative', flex: `0 0 ${pixels}px`, minWidth: 0 }}>
              <button type="button" aria-label={`${shot.title}，${frames} 帧`} aria-current={current} disabled={disabled}
                title={`${shot.composition ? "动效 · " : ""}${shot.title} · ${frames} 帧\n${onEdit ? shortcuts : "点击定位"}`} onPointerDown={onEdit ? e => begin(e, index, false) : undefined}
                onDoubleClick={shot.composition && onOpenComposition ? () => {
                  if (!disabled && !suppressClick.current) onOpenComposition(shot.composition!, shot.id);
                } : undefined}
                onClick={e => { if (!onEdit && e.detail) {
                    const rect = e.currentTarget.getBoundingClientRect();
                    seek((e.clientX - rect.left) / rect.width);
                  } else if (!disabled && (!e.detail || !suppressClick.current)) onSeek(shot.start); }}
                onKeyDown={e => {
                  if (e.key === 'Escape') return cancel();
                  if (!onEdit || disabled || drag.current || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    const moveTo = index + (e.key === 'ArrowLeft' ? -1 : 1);
                    if (shots[moveTo]) onEdit({ sceneId: shot.id, moveTo });
                  } else {
                    const next = clamp(frames + (e.key === 'ArrowUp' ? 1 : -1), fps * 3600);
                    if (next !== frames) onEdit({ sceneId: shot.id, frames: next });
                  }
                }} style={{ position: 'relative', display: 'block', width: '100%', height: '100%', minWidth: 0,
                  touchAction: 'none', padding: 0, border: 0, borderRadius: 5, overflow: 'hidden', cursor: onEdit ? 'grab' : 'crosshair',
                  background: current ? '#385aac' : '#364259', color: 'white', opacity: preview?.index === index ? .7 : 1 }}>
                {filmstrip ? <Filmstrip frames={filmstrip} cells={cells}/> : <span style={{ display: 'block', width: '100%', maxWidth: thumbnailWidth, pointerEvents: 'none' }}>
                  <MotionThumbnail scene={shot} aspectRatio={aspectRatio} fps={fps} loadAsset={loadAsset} />
                </span>}
                <span style={{ position: 'absolute', inset: 0, boxShadow: current ? 'inset 0 0 0 2px #80bcff' : 'inset 0 0 0 1px #ffffff33',
                  display: 'flex', alignItems: 'center', paddingLeft: pixels > 115 ? thumbnailWidth + 7 : 0, whiteSpace: 'nowrap' }}>
                  {filmstrip && <span className="rounded bg-black/70 px-1">动效</span>}{shot.composition && "动效 "}{!filmstrip && pixels > 115 && `${frames} 帧`}
                </span>
              </button>
              {onEdit && <span aria-label={`调整${shot.title}时长`} title="拖动调整时长" onPointerDown={e => begin(e, index, true)}
                style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: '30%', maxWidth: 10, cursor: 'ew-resize',
                  touchAction: 'none', background: '#ffffff40', borderRadius: 3 }} />}
            </div>;
          })}
          {marker !== undefined && <div style={{ position: 'absolute', left: marker * scale, insetBlock: 0, width: 3,
            background: '#52e3bf', pointerEvents: 'none', transform: 'translateX(-50%)' }} />}
        </div>
        {onVolume && <MotionAudioLane audio={project.audio} volume={project.volume ?? .5} duration={duration} disabled={disabled}
          loadAsset={loadAsset} onVolume={onVolume} onSeek={seek} />}
        <div aria-hidden="true" style={{ position: 'absolute', top: 0, bottom: 0, left: head, width: 2, zIndex: 5,
          background: '#ff5969', pointerEvents: 'none' }} />
      </div>
    </div>
    <div style={{ opacity: .65, fontSize: 11, marginTop: 3 }}>{onEdit ? shortcuts + (onOpenComposition && shots.some(s => s.composition) ? " · 双击动效镜头编辑" : "") : "点击轨道定位 · 拖动进度条预览"}</div>
  </section>;
}
