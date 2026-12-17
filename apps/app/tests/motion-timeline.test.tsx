/** @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MotionTimeline } from '../src/react-app/domains/session/chat/motion-timeline';
import { MotionThumbnail } from '../src/react-app/domains/session/chat/motion-thumbnail';
import { MotionAudioLane } from '../src/react-app/domains/session/chat/motion-audio-lane';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const saved = env.IS_REACT_ACT_ENVIRONMENT;
let root: ReactTestRenderer;
beforeEach(() => { env.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => {
  act(() => root?.unmount());
  env.IS_REACT_ACT_ENVIRONMENT = saved;
});

function mount(aspectRatio?: '9:16' | '1:1') {
  const project = { id: 'demo', revision: 1, fps: 30, aspectRatio, audio: 'song.mp3', volume: .3, scenes: [
    { id: 'a', title: '甲', frames: 30 }, { id: 'b', title: '乙', frames: 60 }, { id: 'c', title: '丙', frames: 1 },
  ] };
  const onEdit = mock(), onSeek = mock(), onVolume = mock();
  const view = { scrollLeft: 0, clientWidth: 100, getBoundingClientRect: () => ({ left: 20 }) };
  const render = (frame = 0, playing = false, disabled = false) => <MotionTimeline {...{ project, frame, playing,
    disabled, onEdit, onSeek, onVolume }} />;
  act(() => { root = create(render(), { createNodeMock: node => node.type === 'div' ? view : null }); });
  const find = (label: string) => root.root.findByProps({ 'aria-label': label });
  const audio = () => root.root.findByType(MotionAudioLane);
  const track = () => find('调整甲时长').parent!.parent!.props;
  const target = { setPointerCapture: mock(), hasPointerCapture: () => true, releasePointerCapture: mock() };
  const pointer = (clientX: number, pointerId = 8) => ({ currentTarget: target, button: 0, clientX, pointerId });
  const start = (label: string, x: number) => act(() => { find(label).props.onPointerDown(pointer(x)); });
  const move = (x: number) => act(() => { track().onPointerMove(pointer(x)); });
  const end = (x: number, id = 8) => act(() => { track().onPointerUp(pointer(x, id)); });
  return { find, audio, view, render, target, start, move, end, track, pointer, onEdit, onSeek, onVolume };
}

for (const [ratio, width] of [['9:16', 27], ['1:1', 48]] as const) {
  test(`${ratio} 缩略图完整放入 48px 轨道，时长仍按帧计算`, () => {
    const { find } = mount(ratio);
    const thumbnail = root.root.findAllByType(MotionThumbnail)[0];
    expect(thumbnail.parent!.props.style.maxWidth).toBe(width);
    const [frame, title] = thumbnail.findAllByType('span');
    expect(frame.props.style.aspectRatio).toBe(ratio.replace(':', ' / '));
    expect(parseFloat(title.props.style.fontSize) * 7.2).toBeCloseTo(64);
    expect(find('时间标尺').parent!.props.style.width).toBe(182);
  });
}

test('镜头、音轨、标尺共用时间坐标，缩放后播放跟随', () => {
  const { audio, find, view, render, onSeek, onVolume } = mount();
  expect(root.root.findAllByType(MotionThumbnail)).toHaveLength(3);
  expect(audio().props).toMatchObject({ duration: 91 / 30, volume: .3, audio: 'song.mp3', onVolume });
  find('乙，60 帧').props.onClick({ detail: 1 });
  find('音轨定位').props.onClick({ clientX: 120, currentTarget: { getBoundingClientRect: () => ({ left: 20, width: 100 }) } });
  const ruler = find('时间标尺');
  ruler.props.onClick({ clientX: 70, currentTarget: { getBoundingClientRect: () => ({ left: 20, width: 100 }) } });
  expect(onSeek.mock.calls).toEqual([[30], [90], [45]]);
  expect(ruler.parent!.props.style.width).toBe(182);
  act(() => { root.root.findByProps({ type: 'range', min: -3 }).props.onChange({ currentTarget: { value: '1' } }); });
  expect(ruler.parent!.props.style.width).toBe(364);
  act(() => root.update(render(85, true)));
  expect(view.scrollLeft).toBeGreaterThan(240);
  act(() => root.update(render(0, true)));
  expect(view.scrollLeft).toBe(0);
});

test('拖动排序采用最终索引，只在对应指针松开时提交一次，拖后不触发定位', () => {
  const { start, move, end, find, target, onEdit, onSeek } = mount();
  start('甲，30 帧', 45);
  expect(target.setPointerCapture).toHaveBeenCalledWith(8);
  move(170);
  end(170, 9);
  expect(onEdit).not.toHaveBeenCalled();
  expect(root.root.findByProps({ 'aria-live': 'polite' }).children).toEqual(['移至第 2 镜']);
  end(170);
  end(170);
  find('甲，30 帧').props.onClick({ detail: 1 });
  expect(onSeek).not.toHaveBeenCalled();
  expect(target.releasePointerCapture).toHaveBeenCalledWith(8);
  start('乙，60 帧', 100);
  end(23);
  start('甲，30 帧', 45);
  end(60);
  expect(onEdit.mock.calls).toEqual([[{ sceneId: 'a', moveTo: 1 }], [{ sceneId: 'b', moveTo: 0 }]]);
});

test('调整时长实时预览，限制上下界，回到原点或取消不提交', () => {
  const { start, move, end, track, pointer, audio, onEdit } = mount();
  for (const event of ['onPointerCancel', 'onLostPointerCapture']) {
    start('调整甲时长', 80);
    move(100);
    expect(audio().props.duration).toBe(101 / 30);
    act(() => { track()[event](pointer(100)); });
    end(100);
    expect(audio().props.duration).toBe(91 / 30);
  }
  start('调整甲时长', 80);
  move(100);
  end(80);
  expect(onEdit).not.toHaveBeenCalled();
  for (const x of [0, 999999]) {
    start('调整甲时长', 80);
    end(x);
  }
  expect(onEdit.mock.calls).toEqual([[{ sceneId: 'a', frames: 1 }], [{ sceneId: 'a', frames: 108000 }]]);
});

test('单帧镜头可键盘操作，禁用中断拖动并阻止操作', () => {
  const { start, move, end, find, render, audio, onEdit, onSeek } = mount();
  const key = (key: string) => find('丙，1 帧').props.onKeyDown({ key, preventDefault() {}, stopPropagation() {} });
  for (const name of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) key(name);
  expect(onEdit.mock.calls).toEqual([[{ sceneId: 'c', moveTo: 1 }], [{ sceneId: 'c', frames: 2 }]]);
  start('调整甲时长', 80);
  move(100);
  act(() => root.update(render(0, false, true)));
  end(100);
  key('ArrowUp');
  audio().props.onSeek(.5);
  expect(onEdit).toHaveBeenCalledTimes(2);
  expect(onSeek).not.toHaveBeenCalled();
});
