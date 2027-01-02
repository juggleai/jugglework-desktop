// @ts-ignore -- Colocated tests execute in Bun.
import { afterEach, expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Player, readSample } from "./player";

const wav = new TextEncoder().encode("RIFF\0\0\0\0WAVE");
const mp3 = Uint8Array.of(0xff, 0xfb, 0x90, 0);
const original = globalThis.AudioContext;
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let closed = 0;
let tree: ReactTestRenderer | undefined;

function decoder(duration: number, gain = 0.2) {
  class Decoder {
    async decodeAudioData(data: ArrayBuffer) {
      structuredClone(data, { transfer: [data] });
      if (duration < 0) throw Error("decode failed");
      return {
        duration, length: 288, numberOfChannels: 2,
        getChannelData: (c: number) => new Float32Array(288).fill(c ? gain : 0, 144),
      };
    }
    async close() { closed++; }
  }
  Object.assign(globalThis, { AudioContext: Decoder });
}

afterEach(async () => {
  if (tree) await act(() => tree?.unmount());
  if (actEnvironment === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  else Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  tree = undefined;
  closed = 0;
  if (original) globalThis.AudioContext = original;
  else Reflect.deleteProperty(globalThis, "AudioContext");
});

test("样本预检保留原始字节，支持双声道、分块编码和时长边界", async () => {
  decoder(3);
  const file = new File([wav, new Uint8Array(25001)], "录音.WAV");
  const sample = await readSample(file);
  expect(sample.mime).toBe("audio/wav");
  expect(sample.duration).toBe(3);
  expect(sample.bytes).toEqual(await file.arrayBuffer());
  expect(sample.base64).toBe(Buffer.from(sample.bytes).toString("base64"));
  decoder(30);
  const tagged = new File(["ID3\x04\0\0\0\0\0\x01X", mp3], "sample.mp3");
  expect((await readSample(tagged)).mime).toBe("audio/mpeg");
  expect(closed).toBe(2);
});

test("拒绝超限、伪装格式、解码失败、超时和静音样本", async () => {
  decoder(5);
  const sample = new File([mp3], "sample.mp3");
  await expect(readSample(new File([new Uint8Array(10 * 1024 ** 2 + 1)], "x.wav"))).rejects.toThrow("10 MiB");
  await expect(readSample(new File(["OggS"], "x.mp3", { type: "audio/mpeg" }))).rejects.toThrow("格式");
  await expect(readSample(new File([wav], "x.mp3"))).rejects.toThrow("格式");
  expect(closed).toBe(0);
  decoder(-1);
  await expect(readSample(sample)).rejects.toThrow("解码");
  for (const seconds of [2.99, 30.01, NaN]) {
    decoder(seconds);
    await expect(readSample(sample)).rejects.toThrow("时长");
  }
  decoder(5, 0);
  await expect(readSample(sample)).rejects.toThrow("静音");
  expect(closed).toBe(5);
});

function media() {
  return {
    src: "", paused: true, currentTime: 0, duration: 10,
    async play() { this.paused = false; },
    pause() { this.paused = true; },
    removeAttribute() { this.src = ""; },
    load() { this.currentTime = 0; },
  };
}

test("自定义与原生控件互斥播放，私有回退禁止下载，换源与卸载释放媒体", async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const first = media(), second = media();
  let plays = 0;
  const view = (data: ArrayBuffer) => <>
    <Player title="预览" data={data} filename="预览.wav" onPlay={() => plays++} />
    <Player title="私有" data={mp3.buffer} />
  </>;
  decoder(-1);
  await act(async () => {
    tree = create(view(new ArrayBuffer(4)), {
      createNodeMock: el => (el.props as { "aria-label": string })["aria-label"] === "预览" ? first : second,
    });
  });
  const root = tree!.root;
  const old = first.src;
  decoder(10);
  await act(async () => tree!.update(view(wav.buffer)));
  expect(first.src).not.toBe(old);
  const [custom, native] = root.findAllByType("audio");
  expect(custom.props.controls).toBe(false);
  expect(native.props.controls).toBe(true);
  expect(native.props.controlsList).toContain("nodownload");
  expect(root.findAllByProps({ "aria-label": "另存为" })).toHaveLength(1);
  await act(async () => {
    await root.findByProps({ "aria-label": "播放" }).props.onClick();
    custom.props.onPlay({ currentTarget: first });
    custom.props.onDurationChange({ currentTarget: first });
  });
  expect(plays).toBe(1);
  await act(() => root.findByProps({ "aria-label": "播放进度" }).props.onChange({ currentTarget: { valueAsNumber: 4 } }));
  expect(first.currentTime).toBe(4);
  await act(async () => {
    await second.play();
    native.props.onPlay({ currentTarget: second });
  });
  expect(first.paused).toBe(true);
  await act(() => tree!.unmount());
  tree = undefined;
  expect(second.paused).toBe(true);
  expect([first.src, second.src]).toEqual(["", ""]);
  expect(closed).toBe(3);
});
