/** @jsxImportSource react */
import type { CSSProperties, ReactNode } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '../../../../i18n';
import { motionDesign, type MotionAspectRatio } from './motion-stage';

const styles = `
.motion-editor {
  -webkit-app-region: no-drag;
  width: 100%; height: 100%; min-width: 0; min-height: 0;
  container: motion-editor / size;
}
.motion-editor-grid {
  box-sizing: border-box; height: 100%; padding: 0 12px 12px;
  display: grid; grid-template-columns: minmax(0, 1fr);
  grid-auto-rows: max-content; align-content: start; gap: 12px;
  overflow: auto; overscroll-behavior: contain;
}
.motion-editor-grid > * { min-width: 0; }
.motion-editor-grid > .motion-preview > div { width: min(100%, calc(52cqh * var(--motion-ratio))); }
@container motion-editor (min-width: 800px) {
  .motion-editor-grid[data-expanded=true] {
    grid-template-columns: minmax(0, 1fr) clamp(290px, 27cqw, 380px);
    grid-template-rows: auto minmax(min(200px, 30cqh), 1fr) auto auto auto;
    grid-template-areas: 'head head' 'stage tools' 'play tools' 'tracks tracks' 'export export';
  }
  .motion-editor-grid[data-expanded=true] > header { grid-area: head; }
  .motion-editor-grid[data-expanded=true] > .motion-preview { grid-area: stage; container-type: size; }
  .motion-editor-grid[data-expanded=true] > .motion-preview > div { width: min(100%, calc(100cqh * var(--motion-ratio))); }
  .motion-editor-grid[data-expanded=true] > .motion-play { grid-area: play; }
  .motion-editor-grid[data-expanded=true] > .motion-tracks { grid-area: tracks; max-height: 32cqh; overflow: auto; }
  .motion-editor-grid[data-expanded=true] > aside { grid-area: tools; min-height: 0; overflow: auto; }
  .motion-editor-grid[data-expanded=true] > footer { grid-area: export; max-height: 16cqh; overflow: auto; }
}
`;

export function MotionEditorShell(props: {
  expanded?: boolean;
  onToggleExpanded?: () => void;
  label?: string;
  previewRatio?: number;
  aspectRatio?: MotionAspectRatio;
  header: ReactNode;
  canvas: ReactNode;
  transport: ReactNode;
  timeline: ReactNode;
  inspector: ReactNode;
  footer: ReactNode;
}) {
  const expanded = props.expanded ?? false;
  const design = motionDesign(props.aspectRatio);
  const toggleLabel = t(expanded ? 'session_files.exit_fullscreen' : 'session_files.fullscreen');

  return <section aria-label={props.label ?? "分镜编辑器"} className="motion-editor bg-background text-sm text-dls-text">
    <style>{styles}</style>
    <div className="motion-editor-grid" data-expanded={expanded}>
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-dls-border bg-background py-2">
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">{props.header}</div>
        {props.onToggleExpanded && <Button variant="ghost" size="icon-sm" className="shrink-0 mac:titlebar-no-drag"
          aria-expanded={expanded} aria-label={toggleLabel} title={toggleLabel} onClick={props.onToggleExpanded}>
          {expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>}
      </header>
      <div className="motion-preview flex items-center justify-center overflow-hidden rounded-xl bg-slate-950">
        <div style={{ '--motion-ratio': props.previewRatio ?? design.width / design.height } as CSSProperties}>{props.canvas}</div>
      </div>
      <div className="motion-play">{props.transport}</div>
      <div className="motion-tracks border-t border-dls-border pt-3">{props.timeline}</div>
      <aside aria-label="镜头属性" className="rounded-xl border border-dls-border bg-dls-surface p-3 empty:hidden">
        {props.inspector}
      </aside>
      <footer className="border-t border-dls-border pt-3 empty:hidden">{props.footer}</footer>
    </div>
  </section>;
}
