import React, { useEffect, useRef, useState } from 'react';
import type { StudioValue } from './hyperframes-project';
import { t } from '@/i18n';
import { useLocale } from '@/i18n/use-locale';

import { StoryboardImport, type StoryboardProps, type ShotTarget } from './storyboard-import';
import { exportedClip, receiptKey, renderClip } from './animation-clip';
import { MotionEditorShell } from '../chat/motion-editor-shell';
import { MotionTransport } from '../chat/motion-transport';
import { MotionTimeline } from '../chat/motion-timeline';

type StudioProps = StoryboardProps & {
  value: StudioValue; expanded?: boolean; onToggleExpanded?: () => void; onEdit?: () => void;
  initial?: ShotTarget; onApplied?: React.ComponentProps<typeof StoryboardImport>['onApplied'];
};
export function HyperFramesStudio({ value, ...props }: StudioProps) {
  return <Player key={JSON.stringify([value.workspaceId,value.sessionId,value.projectId])} value={value} {...props} />;
}

function Player({ value, client, workspaces, expanded, onToggleExpanded, onEdit, initial, onApplied }: StudioProps) {
  const { revision, duration, fps, frames } = value;
  const [position, seek] = useState(0);
  const [playing, play] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const key = receiptKey(value);
  const exported = exportedClip(value);
  const lock = useRef(false);
  const time = Math.min(position,duration);
  const index = Math.min(frames.length-1,Math.floor(time*fps));
  const zh = useLocale() === 'zh';
  const label = (cn:string,en:string) => zh ? cn : en;
  useEffect(() => {
    seek(t => t >= duration ? 0 : t);
  }, [revision,duration]);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now(), delta = (now-last)*speed/1000;
      last = now;
      seek(t => (t+delta)%duration);
    }, 1000/(fps*Math.max(1,speed)));
    return () => clearInterval(timer);
  }, [playing,speed,duration,fps,revision]);
  async function confirmExport() {
    if (exported) return exported;
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    play(false);
    try {
      const result = await renderClip(value);
      setFailed(undefined);
      return result;
    } catch {
      setFailed(key);
    } finally { lock.current = false; setBusy(false); }
  }
  const track = React.useMemo(() => ({
    id: value.projectId, revision, fps,
    scenes: [{ id: value.projectId, title: label('独立动效', 'Animation'), frames: Math.ceil(duration * fps) }],
  }), [value.projectId, revision, fps, duration, zh]);
  return <MotionEditorShell label={label('动效编辑器', 'Animation editor')} previewRatio={value.width / value.height}
    expanded={expanded} onToggleExpanded={onToggleExpanded}
    header={<>
      <strong>{t('hyperframes.title')} · v{revision}</strong>
      <span className="text-xs">{label('独立动效', 'Animation')}</span>
    </>}
    canvas={<img className="w-full object-contain" alt={label('动画预览','Animation preview')} src={`data:image/jpeg;base64,${frames[index]}`} />}
    transport={<MotionTransport position={time} end={duration} fps={1} step="any" duration={duration} play={play} playing={playing}
      seek={seek} speed={speed} setSpeed={setSpeed} zh={zh} />}
    timeline={<MotionTimeline project={track} filmstrip={frames} frame={index} playing={playing} disabled={busy}
      onSeek={frame => { play(false); seek(frame / fps); }} />}
    inspector={<div className="flex flex-wrap items-center gap-3">
      <span className="text-xs text-gray-10">{value.width} × {value.height} · {label('预览','Preview')} {fps} fps · MP4 24 fps</span>
      {onEdit && <button className="rounded border px-2 py-1" disabled={busy} onClick={() => { play(false); onEdit(); }}>
        {label('在会话中编辑动效', 'Edit animation in chat')}
      </button>}
      {client && workspaces && <StoryboardImport key={key} value={value} render={confirmExport} client={client}
        initial={initial} onApplied={onApplied} workspaces={workspaces} />}
    </div>}
    footer={<>
      <button type="button" disabled={busy || !!exported} onClick={confirmExport}
        className="rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50">
        {busy ? label('等待确认或导出中…','Confirming or exporting…') : exported ? label('已导出','Exported') : label('导出 MP4','Export MP4')}
      </button>
      {(exported || failed === key) && <p role="status" className="break-all text-xs">{exported?.path || label('未确认导出结果。工程已保留，请先查看工作区 artifacts 目录。','Export not confirmed. Project retained. Check artifacts first.')}</p>}
    </>}
  />;
}
