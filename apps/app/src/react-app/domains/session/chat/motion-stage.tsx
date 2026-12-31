/** @jsxImportSource react */
import { HtmlMotionFrame } from "./html-motion-frame";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { Scene } from './motion-project';
import { MotionImageOverlay, type ImageTransform } from './motion-image-overlay';

const designs = {
  '16:9': { width: 1280, height: 720, ratio: '16 / 9' },
  '9:16': { width: 720, height: 1280, ratio: '9 / 16' },
  '1:1': { width: 720, height: 720, ratio: '1 / 1' },
};
export type MotionAspectRatio = keyof typeof designs;
export const motionDesign = (ratio: MotionAspectRatio = '16:9') => designs[ratio];
type Design = ReturnType<typeof motionDesign>;

type MotionStageProps = {
  preview?: import("../panel/hyperframes-project").StudioValue;
  aspectRatio?: MotionAspectRatio;
  scene: Scene;
  frame: number;
  start: number;
  fps: number;
  speed?: number;
  playing: boolean;
  onPosition?: (titleX: number, titleY: number) => void;
  onLayerPosition?: (id: string, x: number, y: number) => void;
  onImageTransform?: ImageTransform;
  audio?: string;
  volume?: number;
  loadAsset?: (path: string) => Promise<Blob>;
};

const cover = { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' } as const;

type TrackProps = Pick<MotionStageProps, 'speed' | 'playing' | 'loadAsset' | 'volume'> & {
  path: string;
  seconds: number;
  offsetFrames?: number;
  music?: boolean;
};

// Key each track by its path, so inline loader callbacks don't restart playback.
function Track({ path, seconds, offsetFrames = 0, playing, speed = 1, music, volume = 0.5, loadAsset }: TrackProps) {
  const [asset, setAsset] = useState<{ url: string; video: boolean }>();
  const [failed, setFailed] = useState(false);
  const media = useRef<HTMLMediaElement | null>(null);
  const attach = useCallback((node: HTMLMediaElement | null) => { media.current = node; }, []);
  const loader = useRef(loadAsset);
  const available = !!loadAsset;
  useLayoutEffect(() => { loader.current = loadAsset; }, [loadAsset]);

  useEffect(() => {
    const read = loader.current;
    if (!read || failed) {
      setAsset(undefined);
      return;
    }
    let disposed = false;
    let url: string | undefined;
    async function load(readBlob: NonNullable<TrackProps['loadAsset']>) {
      try {
        const blob = await readBlob(path);
        if (disposed) return;
        url = URL.createObjectURL(blob);
        setAsset({ url, video: blob.type.startsWith('video/') || /\.mp4$/i.test(path) });
      } catch {
        if (!disposed) setFailed(true);
      }
    }
    void load(read);
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, available, failed]);

  const url = available && !failed ? asset?.url : undefined;
  useLayoutEffect(() => {
    const node = media.current;
    if (!node) return;
    return () => {
      node.pause();
      node.removeAttribute('src');
      node.load();
    };
  }, [url]);

  function seek(node: HTMLMediaElement, exact: boolean) {
    const time = node.duration > 0 ? seconds % node.duration : seconds;
    // Let the native clock run between seeks instead of decoding anew every frame.
    if (Math.abs(node.currentTime - time) > (exact ? 0 : 0.1)) node.currentTime = time;
  }

  const previous = useRef<{ seconds: number; offsetFrames: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const node = media.current;
    if (!node) return;
    node.volume = music ? Math.min(1, Math.max(0, volume)) : 0;
    const last = previous.current;
    seek(node, !playing || !last || seconds < last.seconds || offsetFrames !== last.offsetFrames);
    previous.current = { seconds, offsetFrames };
  });

  useEffect(() => {
    const node = media.current;
    if (!node) return;
    node.playbackRate = speed;
    if (!playing) return node.pause();
    let active = true;
    node.play().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [playing, url, speed]);

  if (failed || !available) {
    return <small role="alert" style={{ position: 'absolute', bottom: music ? 24 : 4, left: 8, zIndex: 1 }}>
      {music ? '音乐' : '画面'}加载失败
    </small>;
  }
  if (!url) return null;
  const onError = () => setFailed(true);
  const shared = {
    src: url, loop: true, onError,
    onLoadedMetadata: () => { if (media.current) seek(media.current, true); },
  };
  if (music) return <audio {...shared} ref={attach} />;
  if (asset?.video) return <video {...shared} ref={attach} muted playsInline style={cover} />;
  return <img src={url} alt="" style={cover} onError={onError} />;
}

type Point = { x: number; y: number };
const unit = (v = 0.5) => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5;
type Layer = NonNullable<Scene['layers']>[number];
const fonts = { sans: 'sans-serif', serif: 'serif', mono: 'monospace' };
export function motionTextStyle(item: Scene | Layer, design: Design, draft?: Point) {
  const { x, y, font, size = 64, color } = 'title' in item ? {
    x: item.titleX, y: item.titleY, font: item.titleFont, size: item.titleSize, color: item.titleColor,
  } : item;
  return {
    position: 'absolute', left: `${unit(draft?.x ?? x) * 100}%`, top: `${unit(draft?.y ?? y) * 100}%`, translate: '-50% -50%',
    width: 'max-content', maxWidth: '87.5%', fontSize: `${Math.min(144, Math.max(12, size)) / design.width * 100}cqw`, fontWeight: 600,
    fontFamily: font && fonts[font], color: color && /^#[\da-f]{6}$/i.test(color) ? color : 'white',
    textAlign: 'center', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  } as const;
}

function EditableTitle({ item, design, onPosition }: {
  design: Design;
  item: Scene | Layer; onPosition: NonNullable<MotionStageProps['onPosition']>;
}) {
  const title = 'title' in item ? item.title : item.text;
  const position = 'title' in item ? { x: unit(item.titleX), y: unit(item.titleY) } : { x: unit(item.x), y: unit(item.y) };
  const [draft, setDraft] = useState<Point>();
  const drag = useRef<{ id: number; node: HTMLDivElement; at: (e: PointerEvent) => Point } | null>(null);
  function release() {
    const active = drag.current;
    drag.current = null;
    if (active?.node.hasPointerCapture(active.id)) active.node.releasePointerCapture(active.id);
  }
  useLayoutEffect(() => release, []);
  function cancel(id: number) {
    if (drag.current?.id !== id) return;
    release();
    setDraft(undefined);
  }
  function commit({ x, y }: Point) {
    if (x !== position.x || y !== position.y) onPosition(x, y);
  }
  const hint = '拖动标题，方向键微调，Shift 加速，Home 回中，Esc 取消拖动';
  return <>
    {draft && <div aria-hidden="true" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <div style={{ position: 'absolute', top: '50%', width: '100%', borderTop: '1px dashed #67e8f9' }} />
      <div style={{ position: 'absolute', left: '50%', height: '100%', borderLeft: '1px dashed #67e8f9' }} />
    </div>}
    <div tabIndex={0} role="group" aria-label={`${title}：${hint}`} title={hint}
      style={{ ...motionTextStyle(item, design, draft), touchAction: 'none', userSelect: 'none',
        cursor: draft ? 'grabbing' : 'grab', boxShadow: '0 0 0 2px #67e8f9', textShadow: '0 1px 4px black' }}
      onPointerDown={e => {
        if (drag.current || e.button !== 0 || !e.isPrimary) return;
        const node = e.currentTarget;
        const { width, height } = node.parentElement!.getBoundingClientRect();
        if (!width || !height) return;
        const { clientX, clientY, pointerId } = e;
        node.focus({ preventScroll: true });
        node.setPointerCapture(pointerId);
        drag.current = { id: pointerId, node, at: p => ({
          x: unit(position.x + (p.clientX - clientX) / width),
          y: unit(position.y + (p.clientY - clientY) / height),
        }) };
        setDraft(position);
      }}
      onPointerMove={e => { if (drag.current?.id === e.pointerId) setDraft(drag.current.at(e)); }}
      onPointerUp={e => {
        if (drag.current?.id !== e.pointerId) return;
        const next = drag.current.at(e);
        cancel(e.pointerId);
        commit(next);
      }}
      onPointerCancel={e => cancel(e.pointerId)} onLostPointerCapture={e => cancel(e.pointerId)}
      onKeyDown={e => {
        const step = e.shiftKey ? 10 : 1;
        let { x, y } = position;
        switch (e.key) {
          case 'ArrowLeft': x -= step / design.width; break;
          case 'ArrowRight': x += step / design.width; break;
          case 'ArrowUp': y -= step / design.height; break;
          case 'ArrowDown': y += step / design.height; break;
          case 'Home': x = y = 0.5; break;
          case 'Escape': if (!drag.current) return; cancel(drag.current.id); break;
          default: return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (!drag.current) commit({ x: unit(x), y: unit(y) });
      }}>{title}</div>
  </>;
}

export function MotionStage({ preview, scene, aspectRatio, frame, start, fps, playing, speed, audio, volume, loadAsset, onPosition, onLayerPosition, onImageTransform }: MotionStageProps) {
  const design = motionDesign(aspectRatio);
  const last = Math.max(0, scene.frames - 1);
  const local = Math.max(0, Math.min(last, frame - start));
  const intro = Math.min(Math.floor(fps / 2), last);
  const progress = intro && (scene.animation === 'fade' || scene.animation === 'rise')
    ? Math.min(1, local / intro) : 1;
  const fade = scene.transition === 'fade' ? Math.min(Math.floor(fps / 4), Math.floor(last / 2)) : 0;
  const blackout = fade ? 1 - Math.min(local, last - local, fade) / fade : 0;
  const edit = playing || scene.composition ? undefined : onPosition;
  const editLayer = playing || !scene.layers?.length ? undefined : onLayerPosition;
  const editImage = playing ? undefined : onImageTransform;
  const images = (above: boolean) => scene.images?.filter(image => image.aboveText === above).map(image =>
    <MotionImageOverlay key={JSON.stringify([scene.id, image.id, image.path])} image={image}
      loadAsset={loadAsset} onTransform={editImage} />);
  // Preserve the original title-only editor on black frames. Image compositions
  // need a single fade over both image groups and all intervening text.
  const editTextOnly = !scene.images?.length && (edit || editLayer);
  const curtain = fade > 0 && <div aria-hidden="true" style={{ position: 'absolute', inset: 0,
    background: 'black', opacity: blackout, pointerEvents: 'none' }} />;

  return <div style={{ position: 'relative', flexShrink: 0, width: '100%', aspectRatio: design.ratio, overflow: 'hidden',
    containerType: 'inline-size', background: '#020617', color: 'white' }}>
    {preview && <img className="absolute inset-0 h-full w-full object-cover pointer-events-none" alt="动效草稿"
      src={`data:image/jpeg;base64,${preview.frames[Math.min(preview.frames.length - 1,
        Math.floor((((local + (scene.mediaOffsetFrames ?? 0)) / fps) % preview.duration) * preview.fps))]}`} />}
    {!preview && scene.composition?.kind === "html" && <HtmlMotionFrame source={scene.composition} seconds={(local + (scene.mediaOffsetFrames ?? 0)) / fps} />}
    {!preview && scene.media && <Track key={`visual:${scene.media}`} path={scene.media} seconds={(local + (scene.mediaOffsetFrames ?? 0)) / fps}
      offsetFrames={scene.mediaOffsetFrames} playing={playing} speed={speed} loadAsset={loadAsset} />}
    {images(false)}
    {editTextOnly && edit && curtain}
    {preview || scene.composition ? null : edit ? <EditableTitle key={scene.id} design={design} item={scene} onPosition={edit} /> : <div style={{ ...motionTextStyle(scene, design), opacity: progress, pointerEvents: 'none',
      transform: scene.animation === 'rise' ? `translateY(${(1 - progress) * 60 / design.width * 100}cqw)` : undefined }}>
      {scene.title}
    </div>}
    {editTextOnly && !edit && curtain}
    {scene.layers?.map(layer => editLayer
      ? <EditableTitle key={`${scene.id}:${layer.id}`} design={design} item={layer} onPosition={(x, y) => editLayer(layer.id, x, y)} />
      : <div key={layer.id} style={{ ...motionTextStyle(layer, design), pointerEvents: 'none', opacity: editTextOnly && edit ? 1 - blackout : 1 }}>{layer.text}</div>)}
    {images(true)}
    {!editTextOnly && curtain}
    {audio && <Track key={`music:${audio}`} music path={audio} seconds={frame / fps}
      playing={playing} speed={speed} volume={volume} loadAsset={loadAsset} />}
  </div>;
}
