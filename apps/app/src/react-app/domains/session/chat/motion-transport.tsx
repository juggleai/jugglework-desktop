/** @jsxImportSource react */
import { Pause, Play, RotateCcw } from 'lucide-react';

export function MotionTransport({ playing, play, position, end, fps, duration, step = 1, seek, speed, setSpeed, disabled, zh = true }: {
  playing: boolean; play: (value: boolean) => void; position: number; end: number; fps: number; duration: number;
  step?: number | 'any'; seek: (value: number) => void; speed: number; setSpeed: (rate: number) => void; disabled?: boolean; zh?: boolean;
}) {
  const label = playing ? (zh ? '暂停' : 'Pause') : (zh ? '播放' : 'Play');
  return <div className="flex flex-wrap items-center gap-2 tabular-nums">
    <button type="button" disabled={disabled} aria-label={label} onClick={() => {
      if (!playing && position >= end) seek(0);
      play(!playing);
    }}>{playing ? <Pause size={16}/> : <Play size={16}/>}</button>
    <button type="button" disabled={disabled} aria-label={zh ? '重播' : 'Replay'} onClick={() => {
      seek(0); play(true);
    }}><RotateCcw size={15}/></button>
    <input disabled={disabled} className="min-w-16 flex-1" aria-label={zh ? "播放位置" : "Preview position"}
      type="range" min={0} max={end} step={step} value={position}
      onChange={event => { play(false); seek(event.currentTarget.valueAsNumber); }}/>
    <span>{(position/fps).toFixed(2)} / {duration.toFixed(2)}s</span>
    <select aria-label={zh ? '播放速度' : 'Speed'} className="bg-transparent" value={speed}
      onChange={e => setSpeed(Number(e.currentTarget.value))}>
      {[0.5,1,1.5,2].map(n => <option key={n} value={n}>{n}×</option>)}
    </select>
  </div>;
}
