/** @jsxImportSource react */
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { motionDesign, type MotionAspectRatio } from './motion-stage';

// Keep the dialog in flow even when closed. Only showModal owns the open
// attribute; moving the children into a portal would reset media and inputs.
const styles = `
dialog.motion-editor {
  -webkit-app-region: no-drag;
  position: relative; inset: auto; margin: 0; border: 0;
  width: 100%; height: 100%; min-width: 0; min-height: 0;
  max-width: none; max-height: none; padding: 0 12px 12px;
  display: grid; grid-template-columns: minmax(0, 1fr); container-type: size;
  grid-auto-rows: max-content; align-content: start; gap: 12px;
  overflow: auto; overscroll-behavior: contain;
}
.motion-editor > * { min-width: 0; }
.motion-editor > .motion-preview > div { width: min(100%, calc(52cqh * var(--motion-ratio))); }
.motion-editor::backdrop { background: rgb(2 6 23 / 56%); }
dialog.motion-editor[aria-modal=true] {
  position: fixed; inset: 40px 12px 12px; width: calc(100dvw - 24px); height: calc(100dvh - 52px);
  border-radius: 16px; box-shadow: 0 20px 64px #0004;
}
@media (min-width: 800px) {
  dialog.motion-editor[aria-modal=true] {
    grid-template-columns: minmax(0, 1fr) clamp(290px, 27vw, 380px);
    grid-template-rows: auto minmax(min(200px, 30dvh), 1fr) auto auto auto;
    grid-template-areas: 'head head' 'stage tools' 'play tools' 'tracks tracks' 'export export';
  }
  .motion-editor[aria-modal=true] > header { grid-area: head; }
  .motion-editor[aria-modal=true] > .motion-preview { grid-area: stage; container-type: size; }
  .motion-editor[aria-modal=true] > .motion-preview > div { width: min(100%, calc(100cqh * var(--motion-ratio))); }
  .motion-editor[aria-modal=true] > .motion-play { grid-area: play; }
  .motion-editor[aria-modal=true] > .motion-tracks { grid-area: tracks; max-height: 32dvh; overflow: auto; }
  .motion-editor[aria-modal=true] > aside { grid-area: tools; min-height: 0; overflow: auto; }
  .motion-editor[aria-modal=true] > footer { grid-area: export; max-height: 16dvh; overflow: auto; }
}
`;

export function MotionEditorShell(props: {
  aspectRatio?: MotionAspectRatio;
  header: ReactNode;
  canvas: ReactNode;
  transport: ReactNode;
  timeline: ReactNode;
  inspector: ReactNode;
  footer: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const design = motionDesign(props.aspectRatio);

  function expand() {
    dialog.current?.showModal?.();
    setExpanded(true);
    toggle.current?.focus({ preventScroll: true });
  }

  function collapse() {
    if (dialog.current?.open) dialog.current.close();
    setExpanded(false);
    toggle.current?.focus({ preventScroll: true });
  }

  return <>
    <style>{styles}</style>
    <dialog ref={dialog} aria-label="分镜编辑器" role={expanded ? 'dialog' : 'region'}
      aria-modal={expanded || undefined} className="motion-editor bg-background text-sm text-dls-text"
      onKeyDown={event => {
        // Let the title handle Escape first when it owns a pointer drag.
        if (!expanded || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent?.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) collapse();
      }}
      onCancel={event => {
        if (!expanded || event.defaultPrevented) return;
        event.preventDefault();
        collapse();
      }}
      onClose={event => {
        // A queued close may arrive after a rapid reopen.
        if (expanded && !event.currentTarget.open) collapse();
      }}>
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-dls-border bg-background py-2">
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">{props.header}</div>
        <button ref={toggle} type="button" aria-expanded={expanded} onClick={expanded ? collapse : expand}
          className="shrink-0 rounded-lg border border-dls-border bg-dls-surface px-2.5 py-1.5 text-xs font-medium hover:bg-dls-hover focus-visible:ring-2 focus-visible:ring-primary">
          {expanded ? '退出展开' : '展开编辑'}
        </button>
      </header>
      <div className="motion-preview flex items-center justify-center overflow-hidden rounded-xl bg-slate-950">
        <div style={{ '--motion-ratio': design.width / design.height } as CSSProperties}>{props.canvas}</div>
      </div>
      <div className="motion-play">{props.transport}</div>
      <div className="motion-tracks border-t border-dls-border pt-3">{props.timeline}</div>
      <aside aria-label="镜头属性" className="rounded-xl border border-dls-border bg-dls-surface p-3 empty:hidden">
        {props.inspector}
      </aside>
      <footer className="border-t border-dls-border pt-3 empty:hidden">{props.footer}</footer>
    </dialog>
  </>;
}
