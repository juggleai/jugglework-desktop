/** @jsxImportSource react */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

type Props = {
  audio?: string;
  volume: number;
  duration: number;
  disabled: boolean;
  loadAsset?: (path: string) => Promise<Blob>;
  onVolume: (volume: number) => void;
  onSeek: (ratio: number) => void;
};

type Wave = { peaks: Float32Array; seconds: number };
const clamp = (value: number) => Math.min(1, Math.max(0, value));

function summarize(buffer: AudioBuffer): Wave {
  if (!buffer.length || !(buffer.duration > 0)) throw Error('音频为空');
  const peaks = new Float32Array(Math.min(8192, buffer.length));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const samples = buffer.getChannelData(c);
    for (let i = 0; i < peaks.length; i++) {
      const end = Math.floor((i + 1) * samples.length / peaks.length);
      let peak = peaks[i];
      for (let j = Math.floor(i * samples.length / peaks.length); j < end; j++) {
        peak = Math.max(peak, Math.abs(samples[j]));
      }
      peaks[i] = clamp(peak);
    }
  }
  return { peaks, seconds: buffer.duration };
}

// Each column spans a time interval. A whole loop or more needs only its global peak.
const columns = 1024;
function waveform({ peaks, seconds }: Wave, duration: number) {
  const step = duration / seconds * peaks.length / columns;
  const max = Math.max(...peaks);
  let path = '';
  for (let x = 0; x < columns; x++) {
    let peak = max;
    if (step < peaks.length) {
      peak = 0;
      for (let i = Math.floor(x * step); i < (x + 1) * step; i++) peak = Math.max(peak, peaks[i % peaks.length]);
    }
    const height = Math.max(1, Math.round(peak * 20));
    path += `M${x} ${20 - height}v${height * 2}`;
  }
  return path;
}

function Waveform({ audio, duration, loadAsset }: Required<Pick<Props, 'audio' | 'duration' | 'loadAsset'>>) {
  const [wave, setWave] = useState<Wave | string>('正在生成波形…');
  const loader = useRef(loadAsset);
  useLayoutEffect(() => { loader.current = loadAsset; }, [loadAsset]);
  useEffect(() => {
    let disposed = false;
    let context: AudioContext | undefined;
    function release() {
      void context?.close().catch(() => {});
      context = undefined;
    }
    async function decode() {
      try {
        const blob = await loader.current(audio);
        if (disposed) return;
        if (blob.size > 16 * 1024 * 1024) {
          setWave('音频较大，已跳过波形');
          return;
        }
        const data = await blob.arrayBuffer();
        if (disposed) return;
        context = new AudioContext({ sampleRate: 12000 });
        const buffer = await context.decodeAudioData(data);
        if (!disposed) setWave(summarize(buffer));
      } catch {
        if (!disposed) setWave('无法生成波形');
      } finally { release(); }
    }
    void decode();
    return () => { disposed = true; release(); };
  }, [audio]);
  const path = useMemo(() => typeof wave === 'string' ? '' : waveform(wave, duration), [wave, duration]);
  return typeof wave === 'string' ? <span>{wave}</span> :
    <svg aria-hidden="true" width="100%" height="36" viewBox={`0 0 ${columns} 40`} preserveAspectRatio="none">
      <path stroke="currentColor" d={path} />
    </svg>;
}

function Volume({ volume, disabled, onVolume }: Pick<Props, 'volume' | 'disabled' | 'onVolume'>) {
  const [draft, setDraft] = useState<number>();
  const pending = useRef<number | undefined>(undefined);
  const restore = useRef(0.5);
  useLayoutEffect(() => { if (volume > 0) restore.current = volume; }, [volume]);
  function cancel() {
    pending.current = undefined;
    setDraft(undefined);
  }
  function commit() {
    const value = pending.current;
    cancel();
    if (!disabled && value !== undefined && value !== volume) onVolume(value);
  }
  return <>
    <button type="button" disabled={disabled} onClick={() => onVolume(volume ? 0 : restore.current)}>
      {volume ? '静音' : '取消静音'}
    </button>
    <input aria-label="音量" type="range" min={0} max={1} step={0.01} disabled={disabled} value={draft ?? volume}
      style={{ width: 90 }} onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onChange={e => { pending.current = clamp(Number(e.currentTarget.value)); setDraft(pending.current); }}
      onPointerUp={commit} onPointerCancel={cancel} onKeyUp={commit} onBlur={commit} />
    <span>{Math.round((draft ?? volume) * 100)}%</span>
  </>;
}

export function MotionAudioLane({ audio, volume, duration, disabled, loadAsset, onVolume, onSeek }: Props) {
  const seekable = !disabled && Number.isFinite(duration) && duration > 0;
  return <div style={{ width: '100%', fontSize: 12 }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 26 }}>
      <span title={audio} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {audio ? `配乐 · ${audio.split('/').pop()}` : '配乐'}
      </span>
      {audio && <Volume key={audio} volume={clamp(volume)} disabled={disabled} onVolume={onVolume} />}
    </div>
    <button type="button" aria-label="音轨定位" disabled={!seekable || !audio}
      style={{ display: 'block', width: '100%', height: 40, padding: 0, border: 0, borderRadius: 5,
        color: 'inherit', background: 'rgba(32,174,157,.15)', cursor: seekable && audio ? 'crosshair' : 'default' }}
      onClick={event => {
        const { left, width } = event.currentTarget.getBoundingClientRect();
        if (audio && seekable && width > 0) onSeek(clamp((event.clientX - left) / width));
      }}>
      {!audio ? '暂无配乐' : !loadAsset ? '无法读取配乐' :
        <Waveform key={audio} audio={audio} duration={duration} loadAsset={loadAsset} />}
    </button>
  </div>;
}
