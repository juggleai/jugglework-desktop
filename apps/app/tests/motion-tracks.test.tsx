/** @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MotionThumbnail } from '../src/react-app/domains/session/chat/motion-thumbnail';
import { MotionAudioLane } from '../src/react-app/domains/session/chat/motion-audio-lane';

let root: ReactTestRenderer;
const restore: (() => void)[] = [];
function stub(name: string, value: unknown) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  restore.push(() => saved ? Object.defineProperty(globalThis, name, saved) : Reflect.deleteProperty(globalThis, name));
}
beforeEach(() => stub('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => {
  await act(async () => root?.unmount());
  restore.splice(0).reverse().forEach(fn => fn());
});

const scene = { id: 'a', frames: 30, title: '开场', titleX: 0.25, titleY: 0.75 };
test('文字卡定位；可见后才读视频，首帧和中途卸载均释放资源', async () => {
  let visible!: (entries: { isIntersecting: boolean }[]) => void;
  const disconnect = mock(() => {});
  stub('IntersectionObserver', class {
    constructor(fn: typeof visible) { visible = fn; }
    observe() {}
    disconnect = disconnect;
  });
  const video = Object.assign(new EventTarget(), { videoWidth: 640, videoHeight: 360, src: '',
    play: mock(() => {}), pause: mock(() => {}), removeAttribute: mock(() => {}), load: mock(() => {}) });
  stub('document', { createElement: () => video });
  const drawImage = mock(() => {});
  const load = mock(async (path: string) => new Blob([path]));
  const render = (media?: string) => <MotionThumbnail scene={{ ...scene, media }} loadAsset={p => load(p)} />;
  const revoke = URL.revokeObjectURL;
  const revoked: string[] = [];
  URL.revokeObjectURL = url => { revoked.push(url); revoke(url); };
  restore.push(() => { URL.revokeObjectURL = revoke; });
  await act(async () => { root = create(render(), { createNodeMock: () => ({ getContext: () => ({ drawImage }) }) }); });
  expect(root.root.findByProps({ children: scene.title }).props.style).toMatchObject({ left: '25%', top: '75%' });
  await act(async () => root.update(render('a.mp4')));
  expect(load).not.toHaveBeenCalled();
  await act(async () => visible([{ isIntersecting: true }]));
  await act(async () => root.update(render('a.mp4')));
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { video.dispatchEvent(new Event('loadeddata')); });
  expect(drawImage).toHaveBeenCalledTimes(1);
  expect(revoked).toEqual([video.src]);
  await act(async () => root.update(render('b.mp4')));
  await act(async () => root.unmount());
  expect(revoked).toHaveLength(2);
  expect(video.play).not.toHaveBeenCalled();
  expect(video.pause).toHaveBeenCalledTimes(2);
  expect(video.load).toHaveBeenCalledTimes(2);
  expect(disconnect).toHaveBeenCalled();
});

test('图片并发受限，离开时移除排队请求', async () => {
  const images: EventTarget[] = [];
  stub('Image', class extends EventTarget {
    naturalWidth = 32;
    naturalHeight = 32;
    constructor() { super(); images.push(this); }
    removeAttribute() {}
  });
  const drawImage = mock(() => {});
  const load = mock(async () => new Blob(['img']));
  await act(async () => {
    root = create(<>{Array.from({ length: 12 }, (_, i) =>
      <MotionThumbnail key={i} scene={{ ...scene, media: `${i}.png` }} loadAsset={load} />)}</>,
    { createNodeMock: () => ({ getContext: () => ({ drawImage }) }) });
  });
  const initial = images.length;
  expect(initial).toBeLessThan(11);
  await act(async () => { images[0].dispatchEvent(new Event('load')); });
  expect(drawImage).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  expect(load).toHaveBeenCalledTimes(initial + 1);
});

const lane = { audio: 'song.wav', volume: 0.6, duration: 4, disabled: false, onVolume() {}, onSeek() {} };
test('按全片秒数循环或裁剪多声道波形，不重复获取', async () => {
  const close = mock(async () => {});
  stub('AudioContext', class {
    close = close;
    async decodeAudioData() {
      return { duration: 2, length: 2, numberOfChannels: 2, getChannelData: (i: number) => i ? [0, -1] : [0, 0] };
    }
  });
  const load = mock(async () => new Blob(['audio']));
  const render = (duration: number) => <MotionAudioLane {...lane} duration={duration} loadAsset={() => load()} />;
  await act(async () => { root = create(render(4)); });
  const heights = () => root.root.findByType('path').props.d.match(/v\d+/g);
  expect([0, 256, 512, 768].map(i => heights()[i])).toEqual(['v2', 'v40', 'v2', 'v40']);
  await act(async () => root.update(render(1)));
  expect(new Set(heights())).toEqual(new Set(['v2']));
  expect(load).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

test('空轨、过大、解码失败降级并关闭上下文', async () => {
  const close = mock(async () => {});
  stub('AudioContext', class {
    close = close;
    async decodeAudioData() { throw Error(); }
  });
  const load = mock(async (path: string) => path === 'big' ? { size: 1e9 } as Blob : new Blob(['bad']));
  const render = (audio?: string) => <MotionAudioLane {...lane} audio={audio} loadAsset={load} />;
  await act(async () => { root = create(render()); });
  expect(root.root.findByType('button').props.disabled).toBe(true);
  expect(load).not.toHaveBeenCalled();
  await act(async () => root.update(render('big')));
  expect(JSON.stringify(root.toJSON())).toContain('已跳过波形');
  await act(async () => root.update(render('bad')));
  expect(JSON.stringify(root.toJSON())).toContain('无法生成波形');
  expect(close).toHaveBeenCalledTimes(1);
});

test('按全宽定位、音量松手只提交一次、静音恢复', () => {
  const onSeek = mock((ratio: number) => {});
  const onVolume = mock((value: number) => {});
  const render = (volume: number) => <MotionAudioLane {...lane} volume={volume} onVolume={onVolume} onSeek={onSeek} />;
  act(() => { root = create(render(0.6)); });
  root.root.findByProps({ 'aria-label': '音轨定位' }).props.onClick({ clientX: 150,
    currentTarget: { getBoundingClientRect: () => ({ left: 50, width: 400 }) } });
  expect(onSeek).toHaveBeenCalledWith(0.25);
  const slider = root.root.findByType('input');
  for (const value of ['0.4', '0.2']) act(() => { slider.props.onChange({ currentTarget: { value } }); });
  expect(onVolume).not.toHaveBeenCalled();
  act(() => { slider.props.onPointerUp(); slider.props.onBlur(); });
  act(() => root.update(render(0.2)));
  root.root.findByProps({ children: '静音' }).props.onClick();
  act(() => root.update(render(0)));
  root.root.findByProps({ children: '取消静音' }).props.onClick();
  expect(onVolume.mock.calls).toEqual([[0.2], [0], [0.2]]);
});
