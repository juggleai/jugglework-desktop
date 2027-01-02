import { useLayoutEffect, useRef, useState } from "react";
import { AudioLines, Download, Pause, Play, Volume2, VolumeX } from "lucide-react";

function audioType(data: ArrayBuffer) {
  const b = new Uint8Array(data);
  const tag = (start: number, end: number) => String.fromCharCode(...b.subarray(start, end));
  if (tag(0, 4) === "RIFF" && tag(8, 12) === "WAVE") return "audio/wav";

  // An ID3 tag alone doesn't identify the codec. Skip it and check for Layer III.
  let i = 0;
  if (tag(0, 3) === "ID3") {
    if (b.length < 10 || b.subarray(6, 10).some(n => n >= 128)) return "";
    i = 10 + b.subarray(6, 10).reduce((size, n) => size * 128 + n, 0);
    if (b[3] === 4 && (b[5] & 16)) i += 10;
  }
  if (i + 4 <= b.length && b[i] === 0xff && (b[i + 1] & 0xe6) === 0xe2 &&
    (b[i + 1] & 0x18) !== 8 && (b[i + 2] & 0x0c) !== 0x0c && (b[i + 2] >> 4) !== 15) return "audio/mpeg";
  return "";
}

async function decode(data: ArrayBuffer, signal?: AbortSignal) {
  const context = new AudioContext({ sampleRate: 16000 });
  const close = () => { void context.close().catch(() => {}); };
  signal?.addEventListener("abort", close, { once: true });
  try {
    // Web Audio takes ownership of its input; keep the original bytes for saving/upload.
    return await context.decodeAudioData(data.slice(0));
  } finally {
    signal?.removeEventListener("abort", close);
    if (!signal?.aborted) close();
  }
}

function audible(buffer: AudioBuffer) {
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const samples = buffer.getChannelData(c);
    let energy = 0;
    for (let i = 0; i < samples.length; i++) energy += samples[i] ** 2;
    if (Number.isFinite(energy) && energy > samples.length * 1e-6) return true; // -60 dBFS RMS
  }
  return false;
}

function base64(data: ArrayBuffer) {
  const bytes = new Uint8Array(data);
  const step = 3 * 8192; // Only the final chunk may need padding.
  let result = "";
  for (let i = 0; i < bytes.length; i += step) {
    result += btoa(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return result;
}

export async function readSample(file: File): Promise<{ mime: string; base64: string; bytes: ArrayBuffer; duration: number }> {
  if (!file.size || file.size > 10 * 1024 * 1024) throw Error("样本不能为空或超过 10 MiB");
  const bytes = await file.arrayBuffer();
  const mime = audioType(bytes);
  if (!mime || !(mime === "audio/wav" ? /\.wav$/i : /\.mp3$/i).test(file.name)) {
    throw Error("请选择格式与扩展名一致的 WAV 或 MP3 文件");
  }
  const buffer = await decode(bytes).catch(() => { throw Error("无法解码样本，请检查音频文件"); });
  const { duration } = buffer;
  if (!Number.isFinite(duration) || duration < 3 || duration > 30) throw Error("样本时长须为 3–30 秒");
  if (!audible(buffer)) throw Error("样本为静音或音量过低，请重新录制");
  return { mime, base64: base64(bytes), bytes, duration };
}

const columns = 144;
function waveform(buffer: AudioBuffer) {
  if (!buffer.length || !buffer.numberOfChannels) throw Error("音频为空");
  const peaks = new Float32Array(columns);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const samples = buffer.getChannelData(c);
    for (let x = 0; x < columns; x++) {
      const end = Math.floor((x + 1) * samples.length / columns);
      for (let i = Math.floor(x * samples.length / columns); i < end; i++) {
        peaks[x] = Math.max(peaks[x], Math.abs(samples[i]));
      }
    }
  }
  const scale = 19 / Math.max(0.01, ...peaks);
  return Array.from(peaks, (peak, x) => {
    const h = Math.max(0.5, Math.round(peak * scale));
    return `M${x * 3 + 1.5} ${20 - h}v${2 * h}`;
  }).join("");
}

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

let active: HTMLAudioElement | undefined;
const icon = "grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground";

export function Player(props: { data: ArrayBuffer; title: string; filename?: string; onPlay?: () => void }) {
  const { data, title, filename, onPlay } = props;
  const audio = useRef<HTMLAudioElement>(null);
  const [path, setPath] = useState<string | null>();
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [error, setError] = useState(false);

  useLayoutEffect(() => {
    const el = audio.current!;
    const url = URL.createObjectURL(new Blob([data], { type: audioType(data) }));
    const controller = new AbortController();
    setPath(undefined);
    setPlaying(false);
    setTime(0);
    setDuration(0);
    setError(false);
    el.disableRemotePlayback = true;
    el.src = url;
    void decode(data, controller.signal).then(buffer => {
      if (!controller.signal.aborted) setPath(waveform(buffer));
    }).catch(() => {
      if (!controller.signal.aborted) setPath(null);
    });
    return () => {
      controller.abort();
      if (active === el) active = undefined;
      el.pause();
      el.removeAttribute("src");
      el.load();
      URL.revokeObjectURL(url);
    };
  }, [data]);

  function toggle() {
    const el = audio.current!;
    if (!el.paused) return el.pause();
    const src = el.src;
    void el.play().catch(reason => {
      if (el.src === src && reason?.name !== "AbortError") setError(true);
    });
  }

  function changeVolume(value: number) {
    const el = audio.current!;
    el.muted = !value;
    if (value) el.volume = value;
    setVolume(value);
  }

  const name = filename?.trim();
  const native = path === null || error;
  const progress = duration ? Math.min(1, time / duration) * 100 : 0;
  const playLabel = playing ? "暂停" : "播放";
  const muteLabel = volume ? "静音" : "取消静音";
  return <div className="min-w-0 space-y-2 rounded-xl border bg-card p-3 text-card-foreground">
    <div className="flex items-center gap-2">
      <AudioLines className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-xs font-medium" title={title}>{title}</span>
      {name && <button type="button" className={icon} title="另存为" aria-label="另存为" onClick={() => {
        const link = document.createElement("a");
        link.href = audio.current!.src;
        link.download = name;
        link.click();
      }}><Download className="size-4" /></button>}
    </div>
    <audio ref={audio} aria-label={title} preload="metadata" controls={native} className={native ? "h-10 w-full" : "hidden"}
      controlsList="nodownload noremoteplayback" draggable={false}
      onContextMenu={event => { if (!name) event.preventDefault(); }}
      onDragStart={event => { if (!name) event.preventDefault(); }}
      onPlay={({ currentTarget: el }) => {
        if (el.paused) return;
        if (active !== el) active?.pause();
        active = el;
        setPlaying(true);
        setError(false);
        onPlay?.();
      }}
      onPause={({ currentTarget: el }) => {
        if (!el.paused) return;
        if (active === el) active = undefined;
        setPlaying(false);
      }}
      onEnded={({ currentTarget: el }) => {
        if (active === el) active = undefined;
        setPlaying(false);
      }}
      onError={() => setError(true)}
      onTimeUpdate={event => setTime(event.currentTarget.currentTime)}
      onDurationChange={({ currentTarget: el }) => setDuration(Number.isFinite(el.duration) ? el.duration : 0)}
      onVolumeChange={({ currentTarget: el }) => setVolume(el.muted ? 0 : el.volume)} />
    {error && <p role="alert" className="text-xs text-destructive">无法播放此音频</p>}
    {!native && <>
      <div className="relative flex h-12 items-center rounded-md bg-muted/50 focus-within:ring-1 focus-within:ring-primary">
        {path ? <>
          <svg aria-hidden="true" className="h-10 w-full" viewBox={`0 0 ${columns * 3} 40`} preserveAspectRatio="none"
            stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d={path} className="text-muted-foreground/45" />
            <path d={path} className="text-primary" style={{ clipPath: `inset(0 ${100 - progress}% 0 0)` }} />
          </svg>
          <span className="absolute inset-y-0 w-px bg-primary" style={{ left: `${progress}%` }} />
        </> : <span role="status" className="mx-auto text-xs text-muted-foreground">正在生成波形…</span>}
        <input type="range" aria-label="播放进度" aria-valuetext={`${clock(time)} / ${clock(duration)}`}
          className="absolute inset-0 m-0 size-full cursor-pointer opacity-0" disabled={!duration}
          min={0} max={duration} step={0.01} value={Math.min(time, duration)} onChange={event => {
            const value = event.currentTarget.valueAsNumber;
            audio.current!.currentTime = value;
            setTime(value);
          }} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-label={playLabel} title={playLabel} onClick={toggle}
          className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground hover:bg-primary/90">
          {playing ? <Pause className="size-4" fill="currentColor" /> : <Play className="size-4" fill="currentColor" />}
        </button>
        <span className="text-xs tabular-nums text-muted-foreground">{clock(time)} / {clock(duration)}</span>
        <div className="ms-auto flex items-center gap-1">
          <button type="button" className={icon} title={muteLabel} aria-label={muteLabel}
            onClick={() => changeVolume(volume ? 0 : audio.current!.volume || 1)}>
            {volume ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
          </button>
          <input type="range" className="h-1 w-16 cursor-pointer accent-primary" aria-label="音量"
            min={0} max={1} step={0.01} value={volume} onChange={event => changeVolume(event.currentTarget.valueAsNumber)} />
        </div>
      </div>
    </>}
  </div>;
}
