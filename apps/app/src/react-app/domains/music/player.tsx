import { useLayoutEffect, useRef, useState } from "react";
import { encodeWav, renderArrangement, type Arrangement, type Instrumental } from "./instrument";

type Slot = 0 | 1;
type Pair = [Instrumental, Instrumental];
const slots = [0, 1] as const;
const letter = (slot: Slot) => slot ? "B" : "A";
const clock = (seconds: number) => `0:${String(Math.floor(seconds)).padStart(2, "0")}`;

function ramp(param: AudioParam, now: number, target: number, seconds: number) {
  if (typeof param.cancelAndHoldAtTime === "function") param.cancelAndHoldAtTime(now);
  else {
    const value = param.value;
    param.cancelScheduledValues(now);
    param.setValueAtTime(value, now);
  }
  param.linearRampToValueAtTime(target, now + seconds);
}

// Use a fraction of the 32-beat score as the common transport. Only the current
// source and the short outgoing tails run, even when the tempos differ.
function transport(context: AudioContext, pair: Pair, volume: number, ended: () => void) {
  const master = context.createGain();
  master.gain.value = volume;
  master.connect(context.destination);
  const buffers = pair.map(({ left, right, rate }) => {
    const buffer = context.createBuffer(2, left.length, rate);
    buffer.copyToChannel(left, 0);
    buffer.copyToChannel(right, 1);
    return buffer;
  });
  type Voice = { source: AudioBufferSourceNode; gain: GainNode; start: number; duration: number };
  const voices = new Set<Voice>();
  let active: Voice | undefined;

  function release(voice: Voice) {
    voice.source.onended = null;
    voice.source.disconnect();
    voice.gain.disconnect();
    voices.delete(voice);
  }

  function position() {
    if (!active) return;
    return Math.max(0, Math.min(1, (context.currentTime - active.start) / active.duration));
  }

  function fade(now: number, duration: number) {
    if (!active) return;
    ramp(active.gain.gain, now, 0, duration);
    active.source.stop(now + duration + .002);
    active = undefined;
  }

  return {
    position,
    volume(value: number) { ramp(master.gain, context.currentTime, value, .02); },
    pause() { fade(context.currentTime, .012); },
    start(slot: Slot, fraction: number, switching: boolean, failed: () => void) {
      const source = context.createBufferSource(), gain = context.createGain();
      const buffer = buffers[slot];
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(master);
      const now = context.currentTime, offset = fraction * buffer.duration;
      const seconds = switching ? .055 : .012;
      fade(now, seconds);
      const voice = { source, gain, start: now - offset, duration: buffer.duration };
      voices.add(voice);
      active = voice;
      source.onended = () => {
        release(voice);
        if (active !== voice) return;
        active = undefined;
        ended();
      };
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(1, now + seconds);
      source.start(now, offset);
      if (context.state !== "running") {
        void context.resume().catch(() => { if (active === voice) failed(); });
      }
    },
    close() {
      active = undefined;
      for (const voice of voices) {
        release(voice);
        try { voice.source.stop(); } catch { /* start may have failed */ }
      }
      master.disconnect();
      void context.close().catch(() => {});
    },
  };
}

function download(clip: Instrumental, slot: Slot, title: string) {
  const link = document.createElement("a");
  if (!("download" in link)) throw Error("download unavailable");
  const safe = Array.from(title.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim()).slice(0, 60).join("");
  link.download = `JuggleMusic-${letter(slot)}${safe ? `-${safe}` : ""}.wav`;
  const url = URL.createObjectURL(new Blob([encodeWav(clip)], { type: "audio/wav" }));
  try {
    link.href = url;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    // Let the browser consume the URL even if the panel closes immediately.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function Player(props: {
  a: Arrangement; b: Arrangement; zh: boolean; onSelect?: (slot: Slot) => void; selected?: Slot;
}) {
  const { a, b, zh, onSelect, selected } = props;
  const [pair, setPair] = useState<Pair>();
  const [slot, setSlot] = useState<Slot>(0);
  const [progress, setProgress] = useState(0);
  const [volume, setVolume] = useState(.65);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<"render" | "play" | "download">();
  const audio = useRef<ReturnType<typeof transport> | null>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setPair(undefined);
    setError(undefined);
    setPlaying(false);
    setProgress(0);
    setSlot(0);
    async function prepare() {
      try {
        const first = await renderArrangement(a, signal);
        const second = await renderArrangement(b, signal);
        if (!signal.aborted) setPair([first, second]);
      } catch {
        if (!signal.aborted) setError("render");
      }
    }
    const timer = setTimeout(prepare, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      audio.current?.close();
      audio.current = null;
    };
    // Titles and object identity aren't part of the sound.
  }, [a.seed, a.variant, a.bpm, b.seed, b.variant, b.bpm]);

  useLayoutEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const position = audio.current?.position();
      if (position !== undefined) setProgress(position);
    }, 60);
    return () => clearInterval(timer);
  }, [playing]);

  function failed() {
    audio.current?.close();
    audio.current = null;
    setPlaying(false);
    setError("play");
  }

  function start(next: Slot, fraction: number, switching = false) {
    if (!pair) return;
    try {
      if (!audio.current) {
        const context = new AudioContext();
        try {
          audio.current = transport(context, pair, volume, () => {
            setPlaying(false);
            setProgress(1);
          });
        } catch (reason) {
          void context.close().catch(() => {});
          throw reason;
        }
      }
      audio.current.start(next, fraction, switching, failed);
      setProgress(fraction);
      setPlaying(true);
      setError(undefined);
    } catch { failed(); }
  }

  function seek(fraction: number) {
    if (playing && fraction < 1) return start(slot, fraction);
    if (playing) audio.current?.pause();
    setPlaying(false);
    setProgress(fraction);
  }

  function toggle() {
    if (!playing) return start(slot, progress === 1 ? 0 : progress);
    setProgress(audio.current?.position() ?? progress);
    audio.current?.pause();
    setPlaying(false);
  }

  function preview(next: Slot) {
    if (next === slot) return;
    setSlot(next);
    if (playing) {
      const fraction = audio.current?.position() ?? progress;
      if (fraction < 1) start(next, fraction, true);
      else seek(1);
    }
  }

  const tracks = [a, b];
  const clip = pair?.[slot];
  const duration = clip?.duration ?? 0;
  const time = `${clock(progress * duration)} / ${clock(duration)}`;
  const playLabel = playing ? (zh ? "暂停" : "Pause") : (zh ? "播放" : "Play");
  const title = (i: Slot) => tracks[i].title.trim() || (zh ? "未命名" : "Untitled");
  const target = selected === undefined ? undefined : pair?.[selected];
  const messages = {
    render: zh ? "本地合成失败，请重新载入编曲。" : "Synthesis failed. Reload the arrangements.",
    play: zh ? "无法播放，请检查浏览器声音权限后重试。" : "Check browser audio permissions and try again.",
    download: zh ? "无法下载 WAV，请检查浏览器下载设置。" : "WAV download unavailable. Check browser settings.",
  };

  return <section className="jmp-deck" aria-label={zh ? "本地试听" : "Local preview"}>
    <div className="jmp-options">
      {slots.map(i => <button key={i} type="button" aria-pressed={slot === i} onClick={() => preview(i)}
        aria-label={`${zh ? "试听" : "Preview"} ${letter(i)} · ${title(i)}`}>
        <b>{letter(i)}</b><span className="jmp-name" title={title(i)}>{title(i)}
          <small>{tracks[i].variant ? (zh ? "拨弦鼓组" : "Pluck & drums") : (zh ? "电钢琴" : "Electric piano")}
            {pair && ` · ${pair[i].bpm} BPM`}</small>
        </span>
      </button>)}
    </div>
    <div className="jmp-strip">
      <button className="jmp-play" type="button" disabled={!clip} aria-label={playLabel} title={playLabel} onClick={toggle}>
        <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
          <path d={playing ? "M4 2h4v14H4zM11 2h4v14h-4z" : "M4 2v14l12-7z"} />
        </svg>
      </button>
      <div className="jmp-wave">
        {clip ? <>
          <svg viewBox="0 0 288 40" preserveAspectRatio="none" aria-hidden="true" strokeWidth="1.8" stroke="currentColor">
            <path d={clip.waveform} opacity=".34" />
            <path d={clip.waveform} stroke="#83e0c2" style={{ clipPath: `inset(0 ${100 - progress * 100}% 0 0)` }} />
          </svg>
          <i style={{ left: `${progress * 100}%` }} />
          <input type="range" min={0} max={10000} step={1} value={Math.round(progress * 10000)}
            aria-label={zh ? "播放进度" : "Seek"} aria-valuetext={time}
            onChange={e => seek(e.currentTarget.valueAsNumber / 10000)} />
        </> : !error && <span role="status">{zh ? "正在本地合成…" : "Rendering locally…"}</span>}
      </div>
      <span className="jmp-time">{time}</span>
      <label className="jmp-volume">{zh ? "音量" : "Volume"}
        <input type="range" aria-label={zh ? "音量" : "Volume"} min={0} max={100} value={Math.round(volume * 100)} onChange={e => {
          const value = e.currentTarget.valueAsNumber / 100;
          setVolume(value);
          audio.current?.volume(value);
        }} />
      </label>
    </div>
    <div className="jmp-actions">
      {onSelect && <button type="button" disabled={selected === slot} onClick={() => onSelect(slot)}>
        {selected === slot ? (zh ? `${letter(slot)} 已选为成品` : `${letter(slot)} is final`)
          : (zh ? `选 ${letter(slot)} 为成品` : `Set ${letter(slot)} as final`)}
      </button>}
      <span className="jmp-name">{selected === undefined ? (zh ? "尚未选择成品" : "No final selected")
        : `${zh ? "成品" : "Final"} ${letter(selected)} · ${title(selected)}`}</span>
      <button type="button" disabled={!target} onClick={() => {
        if (!target || selected === undefined) return;
        try {
          download(target, selected, title(selected));
          setError(undefined);
        } catch { setError("download"); }
      }}>{zh ? "导出" : "Export"}{selected !== undefined && ` ${letter(selected)}`} WAV</button>
    </div>
    <small>{zh ? "浏览器可能限制下载，请在下载列表中确认。" : "Your browser may block downloads. Check the downloads list."}</small>
    {error && <small role="alert">{messages[error]}</small>}
  </section>;
}

export const playerStyles = `
.jm .jmp-deck{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;min-width:0;background:#19282e;color:#f4faf9;padding:16px;border-radius:16px;font-size:13px;line-height:1.45;overflow-wrap:anywhere}
.jm .jmp-deck button{display:flex;align-items:center;justify-content:center;gap:10px;min-width:0;height:auto;white-space:normal;font:inherit;color:inherit;background:#ffffff09;border:1px solid #ffffff38;border-radius:9px;cursor:pointer;padding:8px 12px}
.jm .jmp-deck button:disabled{opacity:.55;cursor:default}
.jm .jmp-deck button:hover:not(:disabled){border-color:#83e0c2}
.jm .jmp-deck :focus-visible,.jm .jmp-wave:focus-within{outline:2px solid #ffbf74;outline-offset:2px}
.jm .jmp-options,.jm .jmp-strip,.jm .jmp-actions,.jm .jmp-volume{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.jm .jmp-options button{flex:1 1 165px;text-align:left;justify-content:flex-start}
.jm .jmp-options button[aria-pressed=true]{background:#23443f;border-color:#83e0c2}
.jm .jmp-options b{color:#83e0c2;font-size:18px}
.jm .jmp-name{min-width:0;flex:1 1 120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jm .jmp-deck small{display:block;font-size:12px;color:#bfd1d4;white-space:normal}
.jm .jmp-deck [role=alert]{color:#ffb796}
.jm .jmp-strip .jmp-play{width:40px;height:40px;background:#83e0c2;color:#152b29;border-radius:50%;padding:0}
.jm .jmp-wave{position:relative;display:grid;align-items:center;flex:3 1 130px;min-width:0;min-height:44px}
.jm .jmp-wave svg{width:100%;height:40px}
.jm .jmp-wave i{position:absolute;top:0;bottom:0;width:2px;background:#ffbf74;transform:translateX(-1px)}
.jm .jmp-deck input[type=range]{padding:0;margin:0;cursor:pointer;min-width:0;accent-color:#83e0c2}
.jm .jmp-wave input[type=range]{position:absolute;inset:0;width:100%;height:100%;opacity:0;touch-action:pan-y}
.jm .jmp-volume input[type=range]{width:78px;max-width:100%;height:28px}
.jm .jmp-volume{margin-inline-start:auto;font-size:12px}
.jm .jmp-time{font-size:12px;font-variant-numeric:tabular-nums}
.jm .jmp-actions{padding-top:12px;border-top:1px solid #ffffff24}
.jm .jmp-actions button:last-child{background:#f9be78;color:#202b2e;font-weight:600}
`;
