// @ts-ignore -- Colocated tests execute in Bun.
import { afterEach, expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { Arrangement } from "./instrument";
import { Player } from "./player";

const a: Arrangement = { seed: 937, variant: 0, title: "晚潮", bpm: 80 };
const b: Arrangement = { seed: 42, variant: 1, title: "Road/Trip", bpm: 120 };
const globals = ["AudioContext", "IS_REACT_ACT_ENVIRONMENT", "document"].map(key =>
  [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
let tree: ReactTestRenderer | undefined;
const contexts: Context[] = [];

class NodeStub {
  disconnected = false;
  connect() {}
  disconnect() { this.disconnected = true; }
}
class Source extends NodeStub {
  onended: (() => void) | null = null;
  offset = -1;
  stopped?: number;
  start(_when: number, offset: number) { this.offset = offset; }
  stop(when = 0) { this.stopped = when; }
}
class Gain extends NodeStub {
  ramps: number[][] = [];
  gain = {
    value: 0, cancelAndHoldAtTime() {}, setValueAtTime() {},
    linearRampToValueAtTime: (value: number, when: number) => this.ramps.push([value, when]),
  };
}
class Context {
  state = "running";
  currentTime = 0;
  sources: Source[] = [];
  gains: Gain[] = [];
  constructor() { contexts.push(this); }
  createBuffer(_channels: number, frames: number, rate: number) {
    return { duration: frames / rate, copyToChannel() {} };
  }
  createBufferSource() { const node = new Source(); this.sources.push(node); return node; }
  createGain() { const node = new Gain(); this.gains.push(node); return node; }
  async close() { this.state = "closed"; }
}

afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
  contexts.length = 0;
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const label = (name: string) => tree!.root.findByProps({ "aria-label": name });
const click = (name: string) => act(() => { label(name).props.onClick(); });
const change = (name: string, valueAsNumber: number) => act(() => {
  label(name).props.onChange({ currentTarget: { valueAsNumber } });
});
const button = (text: string) => tree!.root.findAllByType("button").find(el => el.children.join("") === text)!;
async function mount(view: React.ReactElement) {
  Object.assign(globalThis, { AudioContext: Context, IS_REACT_ACT_ENVIRONMENT: true });
  await act(() => { tree = create(view); });
  const deadline = Date.now() + 12000;
  while (tree!.root.findAllByProps({ role: "status" }).length) {
    if (Date.now() > deadline) throw Error("render timed out");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  }
  expect(contexts).toHaveLength(0);
}

test("试听独立于受控成品；静音试听 B 时导出仍为完整的 A，下载不受支持时提示", async () => {
  const choices: number[] = [];
  const view = (selected?: 0 | 1) => <Player zh a={{ ...a }} b={{ ...b }} selected={selected} onSelect={i => choices.push(i)} />;
  await mount(view());
  expect(button("导出 WAV").props.disabled).toBe(true);
  await act(() => button("选 A 为成品").props.onClick());
  expect(choices).toEqual([0]);
  expect(button("导出 WAV").props.disabled).toBe(true);
  await act(() => tree!.update(view(0)));
  await click("试听 B · Road/Trip");
  expect(choices).toEqual([0]);
  expect(button("导出 A WAV").props.disabled).toBe(false);
  await change("音量", 0);
  const anchor = { href: "", download: "", clicked: false, removed: false,
    click() { this.clicked = true; }, remove() { this.removed = true; } };
  Object.assign(globalThis, { document: { createElement: () => anchor, body: { appendChild() {} } } });
  await act(() => button("导出 A WAV").props.onClick());
  expect(anchor.clicked && anchor.removed).toBe(true);
  expect(anchor.download).toBe("JuggleMusic-A-晚潮.wav");
  const response = await fetch(anchor.href);
  expect(response.headers.get("content-type")).toBe("audio/wav");
  const wav = await response.arrayBuffer();
  expect(wav.byteLength).toBe(44 + 24 * 24000 * 4);
  expect(new Int16Array(wav, 44).some(n => n > 1000)).toBe(true);
  expect(contexts).toHaveLength(0);
  await act(() => tree!.update(view(1)));
  Object.assign(globalThis, { document: { createElement: () => ({}) } });
  await act(() => button("导出 B WAV").props.onClick());
  expect(tree!.root.findByProps({ role: "alert" }).children.join("")).toContain("无法下载");
}, 20000);

test("不同速度按拍交叉淡化，拖动、暂停续播、旧回调、自然结束与卸载", async () => {
  await mount(<Player zh={false} a={a} b={b} />);
  await click("Play");
  const context = contexts[0];
  const { gains, sources } = context;
  context.currentTime = 6;
  await click("Preview B · Road/Trip");
  expect(sources[1].offset).toBeCloseTo(4);
  expect(gains[1].ramps.at(-1)).toEqual([0, 6.055]);
  expect(gains[2].ramps.at(-1)).toEqual([1, 6.055]);
  expect(sources[0].stopped).toBeGreaterThan(6.055);
  await act(() => sources[0].onended?.());
  expect(sources[0].disconnected).toBe(true);
  await change("Volume", 27);
  expect(gains[0].ramps.at(-1)?.[0]).toBe(.27);
  await change("Seek", 5000);
  expect(sources[2].offset).toBe(8);
  context.currentTime = 7;
  await click("Pause");
  expect(label("Seek").props["aria-valuetext"]).toBe("0:09 / 0:16");
  context.currentTime = 20;
  await click("Play");
  expect(sources[3].offset).toBe(9);
  await act(() => sources[3].onended?.());
  expect(label("Seek").props.value).toBe(10000);
  await click("Play");
  expect(sources[4].offset).toBe(0);
  await act(() => tree!.unmount());
  tree = undefined;
  expect(context.state).toBe("closed");
  expect(sources.every(source => source.disconnected && !source.onended)).toBe(true);
  expect(gains.every(gain => gain.disconnected)).toBe(true);
}, 20000);

test("重命名和切换语言不中断，换种子释放旧资源并禁用旧 WAV", async () => {
  await mount(<Player a={a} b={b} zh selected={1} />);
  await click("播放");
  await act(() => tree!.update(<Player a={{ ...a, title: "Tide" }} b={b} zh={false} selected={1} />));
  expect(label("Pause").props.disabled).toBe(false);
  expect(contexts[0].state).toBe("running");
  await act(() => tree!.update(<Player a={{ ...a, seed: 1 }} b={b} zh={false} selected={1} />));
  expect(contexts[0].state).toBe("closed");
  expect(button("Export B WAV").props.disabled).toBe(true);
  expect(label("Play").props.disabled).toBe(true);
}, 20000);
