/** @jsxImportSource react */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { MotionImageLayer } from '../../../../app/lib/jugglework-server';

export type ImageTransform = (id: string, x: number, y: number, width: number) => void;
type Bounds = Pick<MotionImageLayer, 'x' | 'y' | 'width'>;
type Props = {
  image: MotionImageLayer;
  loadAsset?: (path: string) => Promise<Blob>;
  onTransform?: ImageTransform;
  thumbnail?: boolean;
};
const clamp = (value: number, min = 0) => Math.max(min, Math.min(1, value));
const corners = ['nw', 'ne', 'sw', 'se'] as const;
type Corner = typeof corners[number];
type Pointer = PointerEvent<HTMLSpanElement>;

// Key by path at the call site. Inline loader callbacks must not restart a read.
export function MotionImageOverlay({ image, loadAsset, onTransform, thumbnail }: Props) {
  const loader = useRef(loadAsset);
  useLayoutEffect(() => { loader.current = loadAsset; }, [loadAsset]);
  const available = !!loadAsset;
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const read = loader.current;
    if (!read || failed) {
      setUrl(undefined);
      return;
    }
    let disposed = false;
    let src: string | undefined;
    async function load(readBlob: NonNullable<Props['loadAsset']>) {
      try {
        const blob = await readBlob(image.path);
        if (disposed) return;
        src = URL.createObjectURL(blob);
        setUrl(src);
      } catch { if (!disposed) setFailed(true); }
    }
    void load(read);
    return () => {
      disposed = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [available, failed, image.path]);

  const [draft, setDraft] = useState<Bounds>();
  const drag = useRef<{ id: number; node: HTMLSpanElement; at: (e: Pointer) => Bounds } | null>(null);
  const editable = !!onTransform && available && !failed;
  function release() {
    const active = drag.current;
    drag.current = null;
    if (active?.node.hasPointerCapture(active.id)) active.node.releasePointerCapture(active.id);
  }
  useLayoutEffect(() => {
    if (!editable) setDraft(undefined);
    return release;
  }, [editable]);
  function cancel(id: number) {
    if (drag.current?.id !== id) return;
    release();
    setDraft(undefined);
  }
  function begin(e: Pointer) {
    if (!editable || drag.current || !e.isPrimary || e.button !== 0) return;
    const node = e.currentTarget;
    const stage = node.parentElement!.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    if (!stage.width || !stage.height || !box.width || !box.height) return;
    const corner = (e.target as HTMLElement).dataset.corner as Corner | undefined;
    const sx = corner?.endsWith('w') ? -1 : 1;
    const sy = corner?.startsWith('n') ? -1 : 1;
    const { clientX, clientY, pointerId } = e;
    const { x, y, width } = image;
    node.focus({ preventScroll: true });
    node.setPointerCapture(pointerId);
    drag.current = { id: pointerId, node, at: p => {
      const dx = p.clientX - clientX, dy = p.clientY - clientY;
      if (!corner) return { x: clamp(x + dx / stage.width), y: clamp(y + dy / stage.height), width };
      // Project the pointer onto the image diagonal, keeping the opposite corner fixed.
      const change = (sx * dx * box.width + sy * dy * box.height) / (box.width ** 2 + box.height ** 2);
      const next = clamp(width * (1 + change), 0.02);
      const half = (next - width) / 2;
      return { width: next, x: clamp(x + sx * half), y: clamp(y + sy * half * stage.width / stage.height * box.height / box.width) };
    } };
    setDraft({ x, y, width });
  }

  if (!available || failed) return thumbnail ? null : <small role="alert" style={{ position: 'absolute', pointerEvents: 'none' }}>图片加载失败：{image.path}</small>;
  if (!url) return null;
  const { x, y, width } = draft ?? image;
  return <span data-image-id={image.id} style={{ position: 'absolute', left: `${clamp(x) * 100}%`, top: `${clamp(y) * 100}%`,
    width: `${clamp(width, 0.02) * 100}%`, translate: '-50% -50%', pointerEvents: 'none', userSelect: 'none',
    touchAction: 'none', cursor: draft ? 'grabbing' : 'grab', outline: editable ? '1px dashed #67e8f9' : undefined }}
    {...(editable ? {
      role: 'group', tabIndex: 0, 'aria-label': `${image.path}，拖动图片或拖动角点等比缩放，Esc 取消`,
      onPointerDown: begin,
      onPointerMove: (e: Pointer) => { if (drag.current?.id === e.pointerId) setDraft(drag.current.at(e)); },
      onPointerUp: (e: Pointer) => {
        if (drag.current?.id !== e.pointerId) return;
        const next = drag.current.at(e);
        cancel(e.pointerId);
        if (next.x !== image.x || next.y !== image.y || next.width !== image.width) onTransform?.(image.id, next.x, next.y, next.width);
      },
      onPointerCancel: (e: Pointer) => cancel(e.pointerId), onLostPointerCapture: (e: Pointer) => cancel(e.pointerId),
      onKeyDown: (e: KeyboardEvent<HTMLSpanElement>) => {
        if (e.key !== 'Escape' || !drag.current) return;
        e.preventDefault();
        e.stopPropagation();
        cancel(drag.current.id);
      },
    } : {})}>
    <img src={url} alt="" draggable={false} onError={() => setFailed(true)} style={{ display: 'block', width: '100%', height: 'auto',
      opacity: clamp(image.opacity), pointerEvents: editable && image.opacity > 0 ? 'auto' : 'none' }} />
    {editable && <span title="移动图片" style={{ position: 'absolute', top: 0, left: '50%', translate: '-50% -50%',
      width: 18, height: 8, background: '#67e8f9', borderRadius: 3, pointerEvents: 'auto' }} />}
    {editable && corners.map(corner => <span key={corner} data-corner={corner} style={{ position: 'absolute',
      left: corner.endsWith('w') ? 0 : '100%', top: corner.startsWith('n') ? 0 : '100%', translate: '-50% -50%',
      width: 10, height: 10, background: 'white', border: '1px solid #0891b2', borderRadius: 2,
      cursor: `${corner}-resize`, pointerEvents: 'auto' }} />)}
  </span>;
}
