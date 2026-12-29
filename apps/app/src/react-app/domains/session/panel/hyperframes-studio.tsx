import React, { useEffect, useRef, useState } from 'react';
import { studio, type StudioValue } from './hyperframes-project';
import { t } from '@/i18n';
import { useLocale } from '@/i18n/use-locale';

export function HyperFramesStudio({ value }: { value: StudioValue }) {
  return <Player key={JSON.stringify([value.workspaceId,value.sessionId,value.projectId])} value={value} />;
}

function Player({ value }: { value: StudioValue }) {
  const { revision, duration, fps, frames } = value;
  const [position, seek] = useState(0);
  const [playing, play] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState(false);
  const [exports, setExports] = useState<Record<number,string>>({});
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
    if (lock.current || exports[revision]) return;
    lock.current = true;
    setBusy(true);
    play(false);
    try {
      const result = await studio('export',value) as {cancelled?:boolean;revision?:number;path?:string;projectId?:string;turnId?:string};
      if (result.cancelled) return;
      const path = result.path;
      if (result.revision !== revision || result.projectId !== value.projectId || result.turnId !== value.turnId || !path) throw Error();
      setExports(prev => ({...prev,[revision]:path}));
    } catch {
      setExports(prev => ({...prev,[revision]:''}));
    } finally { lock.current = false; setBusy(false); }
  }
  const toggle = () => { if (time >= duration) seek(0); play(!playing); };
  return <section className="flex h-full min-h-0 flex-col gap-3 p-3 text-sm text-gray-12">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <strong>{t('hyperframes.title')}</strong>
      <button type="button" disabled={busy || !!exports[revision]} onClick={confirmExport}
        className="rounded-lg bg-gray-12 px-3 py-2 text-gray-1 disabled:opacity-50">
        {busy ? label('等待确认或导出中…','Confirming or exporting…') : exports[revision] ? label('已导出','Exported') : label('导出 MP4','Export MP4')}
      </button>
    </header>
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl bg-black">
      <img className="h-full w-full object-contain" alt={label('动画预览','Animation preview')} src={`data:image/jpeg;base64,${frames[index]}`} />
    </div>
    <input aria-label={label('预览进度','Preview position')} type="range" min={0} max={duration} step="any" value={time}
      onChange={e => { play(false); seek(e.currentTarget.valueAsNumber); }} />
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={toggle}>{playing ? label('暂停','Pause') : label('播放','Play')}</button>
      <button type="button" onClick={() => { seek(0); play(true); }}>{label('重播','Replay')}</button>
      <span className="tabular-nums">{time.toFixed(2)} / {duration.toFixed(2)} s</span>
      <select aria-label={label('播放速度','Speed')} value={speed} onChange={e => setSpeed(Number(e.target.value))}>
        {[0.5,1,1.5,2].map(n => <option key={n} value={n}>{n}×</option>)}
      </select>
      <span className="text-xs text-gray-10">{label('预览','Preview')} {fps} fps · MP4 24 fps</span>
    </div>
    {exports[revision] !== undefined && <p role="status" className="break-all text-xs">{exports[revision] || label('未确认导出结果。工程已保留，请先查看工作区 artifacts 目录。','Export not confirmed. Project retained. Check artifacts first.')}</p>}
  </section>;
}
