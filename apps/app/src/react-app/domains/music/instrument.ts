export type Arrangement = { seed: number; variant: 0 | 1; title: string; bpm: number };

const rate = 24000;
const chords = [
  [38, 57, 61, 64, 66], [42, 57, 61, 64, 69], [35, 54, 57, 62, 66], [40, 55, 59, 62, 66],
  [43, 55, 59, 62, 69], [38, 54, 57, 61, 64], [33, 55, 59, 62, 64], [38, 54, 57, 61, 64],
];
const melody = [
  [[0, 73], [.75, 69], [1.5, 76], [2.5, 74], [3, 69]],
  [[.5, 68], [1, 69], [2, 73], [3.5, 71]],
  [[0, 66], [1, 74], [1.75, 73], [2.5, 69]],
  [[0, 67], [.5, 71], [1.5, 66], [3, 64]],
  [[0, 71], [.75, 74], [1.5, 81], [2.5, 78], [3, 76]],
  [[.5, 73], [1, 69], [2, 64], [3, 66]],
  [[0, 71], [1, 76], [1.5, 74], [2.5, 73], [3, 69]],
  [[0, 66], [.5, 69], [1.5, 64], [2, 62]],
];

function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

type Voice = "keys" | "pluck" | "bass" | "kick" | "hat" | "snare";

// The prototype's seed (937) keeps its original voicings and melody. Other
// seeds vary the key, inner melody notes and dynamics, identically across A/B.
export async function renderArrangement({ bpm, seed, variant }: Arrangement, signal?: AbortSignal) {
  signal?.throwIfAborted();
  bpm = Number.isFinite(bpm) ? Math.max(70, Math.min(130, bpm)) : 80;
  const beatSeconds = 60 / bpm;
  const frames = Math.round(32 * beatSeconds * rate);
  const left = new Float32Array(frames), right = new Float32Array(frames);
  const original = seed === 937;
  const shift = original ? 0 : (seed >>> 0) % 9 - 4;
  const phrase = random(seed), noise = random(seed);

  const events: Array<{ beat: number; note: number; level: number; pan: number; kind: Voice; seconds: number }> = [];
  function voice(beat: number, note: number, level: number, pan: number, kind: Voice, seconds: number) {
    events.push({ beat, note, level, pan, kind, seconds });
  }

  chords.forEach(([bass, ...chord], bar) => {
    const base = bar * 4;
    voice(base, bass, .4, 0, "bass", 1.95);
    if (variant) {
      voice(base + 2.5, bass + 12, .29, 0, "bass", .7);
      [0, 2, 1, 3, 2, 0, 3, 1].forEach((k, i) => voice(base + i * .5, chord[k], .19, i % 2 ? .32 : -.35, "pluck", .87));
      for (const i of [0, 1.75, 2.5]) voice(base + i, 0, .52, 0, "kick", .48);
      for (const i of [1, 3]) voice(base + i, 0, .18, .1, "snare", .25);
      for (let i = 0; i < 8; i++) voice(base + i * .5, 0, i % 2 ? .065 : .033, -.28, "hat", .11);
    } else {
      chord.forEach((n, i) => voice(base + i * .052, n, .135, (i - 1.5) * .24, "keys", 2.8));
      voice(base + 2.25, chord[2], .14, .37, "keys", 1.7);
      voice(base + 2.75, chord[1], .12, -.4, "keys", 1.5);
    }
    melody[bar].forEach(([dt, note], i) => {
      if (!original && i > 0 && i < melody[bar].length - 1 && phrase() < .55) {
        const tone = chord[Math.floor(phrase() * chord.length)];
        note = tone + 12 * Math.round((note - tone) / 12);
      }
      const accent = original ? 1 : .84 + .28 * phrase();
      voice(base + dt, note, (variant ? .42 : .29) * accent, .03, variant ? "pluck" : "keys", 1.6);
    });
  });

  // Yield between voices so editing or closing the project can cancel a render.
  let deadline = performance.now() + 12;
  for (const { beat, note, level, pan, kind, seconds } of events) {
    if (performance.now() >= deadline) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      deadline = performance.now() + 12;
    }
    const start = Math.round(beat * beatSeconds * rate);
    const length = Math.min(frames - start, Math.floor(seconds * rate));
    const omega = 2 * Math.PI * 440 * 2 ** ((note + shift - 69) / 12);
    let prev = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate, p = omega * t;
      let x: number;
      if (kind === "kick") {
        x = Math.sin(300 * t + 16 * (1 - Math.exp(-36 * t))) * Math.exp(-10 * t);
      } else if (kind === "hat" || kind === "snare") {
        const r = 2 * noise() - 1;
        x = kind === "hat" ? (r - prev) * Math.exp(-44 * t)
          : (.8 * r + .4 * Math.sin(1120 * t)) * Math.exp(-19 * t);
        prev = r;
      } else if (kind === "bass") {
        x = (Math.sin(p) + .18 * Math.sin(p * 2)) * Math.exp(-2.6 * t);
      } else if (kind === "pluck") {
        x = (Math.sin(p) + (.47 * Math.sin(p * 2.001) + .31 * Math.sin(p * 3) + .14 * Math.sin(p * 5))
          * Math.exp(-8 * t)) * Math.exp(-4.5 * t);
      } else {
        x = (Math.sin(p + .53 * Math.sin(p * 2) * Math.exp(-4 * t)) + .17 * Math.sin(p * 1.0025)
          + .1 * Math.sin(p * 4.01) * Math.exp(-6 * t)) * Math.exp(-1.84 * t);
      }
      x *= level * Math.min(1, t * (kind === "keys" ? 95 : 600), (length - i) / 900);
      left[start + i] += x * (1 - pan);
      right[start + i] += x * (1 + pan);
    }
  }

  // Stereo cross-delay followed by an end fade and shared RMS/peak limits.
  let energy = 0, peak = 0;
  const bins = Array<number>(96).fill(0);
  const delay = Math.round(6900 * 80 / bpm);
  for (let i = 0; i < frames; i++) {
    if (i > delay) {
      left[i] += .19 * right[i - delay];
      right[i] += .16 * left[i - delay];
    }
    const fade = Math.min(1, (frames - i) / 15840);
    left[i] *= fade;
    right[i] *= fade;
    const power = left[i] ** 2 + right[i] ** 2;
    bins[Math.floor(i * bins.length / frames)] += power;
    energy += power;
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  }
  const gain = Math.min(.88 / peak, .14 / Math.sqrt(energy / (2 * frames)));
  for (let i = 0; i < frames; i++) {
    left[i] *= gain;
    right[i] *= gain;
  }
  const max = Math.max(...bins);
  const waveform = bins.map((v, i) => {
    const h = Math.round(2 + 17 * Math.sqrt(v / max));
    return `M${i * 3 + 1.5} ${20 - h}v${2 * h}`;
  }).join("");
  return { rate, left, right, bpm, duration: frames / rate, waveform };
}

export type Instrumental = Awaited<ReturnType<typeof renderArrangement>>;

// Interleaved signed PCM16, taken before the player's monitor volume.
export function encodeWav({ rate, left, right }: Instrumental): ArrayBuffer {
  const size = left.length * 4;
  const data = new DataView(new ArrayBuffer(44 + size));
  const tag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) data.setUint8(offset + i, text.charCodeAt(i));
  };
  tag(0, "RIFF");
  data.setUint32(4, 36 + size, true);
  tag(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 2, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * 4, true);
  data.setUint16(32, 4, true);
  data.setUint16(34, 16, true);
  tag(36, "data");
  data.setUint32(40, size, true);
  for (let i = 0; i < left.length; i++) {
    data.setInt16(44 + i * 4, Math.round(left[i] * 32767), true);
    data.setInt16(46 + i * 4, Math.round(right[i] * 32767), true);
  }
  return data.buffer;
}
