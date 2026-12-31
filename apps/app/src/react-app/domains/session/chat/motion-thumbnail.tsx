/** @jsxImportSource react */
import { HtmlMotionFrame } from "./html-motion-frame";
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Scene } from './motion-project';
import { MotionImageOverlay } from './motion-image-overlay';
import { motionDesign, motionTextStyle, type MotionAspectRatio } from './motion-stage';

type Props = { scene: Scene; aspectRatio?: MotionAspectRatio; fps?: number; loadAsset?: (path: string) => Promise<Blob> };

// Bound both the asset reads and the number of live decoders across all shots.
const waiting = new Set<() => Promise<void>>();
let active = 0;
function pump() {
  while (active < 3 && waiting.size) {
    const job = waiting.values().next().value!;
    waiting.delete(job);
    active++;
    void job().finally(() => { active--; pump(); });
  }
}

async function drawFrame(canvas: HTMLCanvasElement, path: string, blob: Blob, signal: AbortSignal, seconds: number) {
  const video = blob.type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(path)
    ? document.createElement('video') : null;
  const source = video ?? new Image();
  const url = URL.createObjectURL(blob);
  const ready = video ? 'loadeddata' : 'load';
  let finish: (success: boolean) => void;
  const loaded = new Promise<boolean>(resolve => { finish = resolve; });
  const cancel = () => finish(false);
  const complete = () => finish(true);
  const onReady = () => {
    if (!video || !seconds) return complete();
    const time = video.duration > 0 ? seconds % video.duration : seconds;
    if (!time) return complete();
    video.addEventListener('seeked', complete);
    video.currentTime = time;
  };
  const timeout = setTimeout(cancel, 15000);
  try {
    signal.addEventListener('abort', cancel);
    source.addEventListener(ready, onReady, { once: true });
    source.addEventListener('error', cancel);
    if (video) {
      video.muted = true;
      video.preload = 'auto';
    }
    source.src = url;
    if (!await loaded || signal.aborted) return;
    const w = 'videoWidth' in source ? source.videoWidth : source.naturalWidth;
    const h = 'videoHeight' in source ? source.videoHeight : source.naturalHeight;
    if (!w || !h) return;
    const scale = Math.min(1, 384 / Math.max(w, h));
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
    source.removeEventListener(ready, onReady);
    video?.removeEventListener('seeked', complete);
    source.removeEventListener('error', cancel);
    URL.revokeObjectURL(url);
    video?.pause();
    source.removeAttribute('src');
    video?.load();
  }
}

function Frame({ path, seconds, loadAsset }: { path: string; seconds: number; loadAsset: NonNullable<Props['loadAsset']> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const loader = useRef(loadAsset);
  useLayoutEffect(() => { loader.current = loadAsset; }, [loadAsset]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const controller = new AbortController();
    const { signal } = controller;
    const job = async () => {
      try {
        const blob = await loader.current(path);
        if (!signal.aborted) await drawFrame(canvas, path, blob, signal, seconds);
      } catch { /* Keep the title card for unreadable assets. */ }
    };
    waiting.add(job);
    pump();
    return () => { waiting.delete(job); controller.abort(); };
  }, [path, seconds]);
  return <canvas ref={ref} aria-hidden="true" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />;
}

export function MotionThumbnail({ scene, aspectRatio = '16:9', loadAsset, fps = 30 }: Props) {
  const design = motionDesign(aspectRatio);
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => setVisible(entries[entries.length - 1].isIntersecting));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const seconds = (scene.mediaOffsetFrames ?? 0) / fps;
  const images = (above: boolean) => visible && scene.images?.filter(image => image.aboveText === above).map(image =>
    <MotionImageOverlay key={JSON.stringify([image.id, image.path])} image={image} loadAsset={loadAsset} thumbnail />);
  return <span ref={ref} style={{ display: 'block', position: 'relative', width: '100%', aspectRatio: design.ratio,
    containerType: 'inline-size', overflow: 'hidden', borderRadius: 4, background: 'linear-gradient(135deg,#273650,#121827)', pointerEvents: 'none' }}>
    {visible && scene.composition?.kind === "html" && <HtmlMotionFrame thumbnail source={scene.composition} seconds={seconds} />}
    {visible && scene.media && loadAsset && <Frame key={`${scene.media}:${seconds}`} seconds={seconds} path={scene.media} loadAsset={loadAsset} />}
    {images(false)}
    {!scene.composition && <span style={{ ...motionTextStyle(scene, design), ...(aspectRatio === '16:9' && !scene.images?.length && !scene.layers?.length && scene.titleSize === undefined && {
      maxWidth: '96%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11, textShadow: '0 1px 4px black',
    } as const) }}>{scene.title}</span>}
    {scene.layers?.map(layer => <span key={layer.id} style={motionTextStyle(layer, design)}>{layer.text}</span>)}
    {images(true)}
  </span>;
}
