/** @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MotionStage } from '../src/react-app/domains/session/chat/motion-stage';
import { MotionThumbnail } from '../src/react-app/domains/session/chat/motion-thumbnail';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const saved = env.IS_REACT_ACT_ENVIRONMENT;
let root: ReactTestRenderer;
beforeEach(() => { env.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => {
  act(() => root?.unmount());
  env.IS_REACT_ACT_ENVIRONMENT = saved;
});

const image = { id: 'a', path: 'assets/a.png', kind: 'logo' as const, x: .5, y: .5, width: .25, opacity: .4, aboveText: true };
const scene = { id: 's', title: '标题', frames: 24, images: [image] };
const base = { scene, start: 0, fps: 24, playing: false, frame: 3 };
const loadAsset = async (path: string) => new Blob([path], { type: path.endsWith('.png') ? 'image/png' : 'image/jpeg' });
const overlay = () => root.root.findByProps({ 'data-image-id': image.id }).props;

test('画布与缩略图分组保持数组顺序，淡黑覆盖全部图层', async () => {
  const shot = { ...scene, transition: 'fade' as const,
    layers: [{ id: 't', text: '文字', font: 'mono' as const, x: .5, y: .5, color: '#ffffff', size: 20 }],
    images: [image, { ...image, id: 'b', aboveText: false, path: 'b.jpg' },
      { ...image, id: 'c' }, { ...image, id: 'd', aboveText: false }] };
  for (const thumbnail of [false, true]) {
    const view = thumbnail ? <MotionThumbnail scene={shot} loadAsset={loadAsset} /> :
      <MotionStage {...base} playing scene={shot} loadAsset={loadAsset} onImageTransform={mock()} />;
    await act(async () => { if (thumbnail) root.update(view); else root = create(view); });
    const tree = root.toJSON();
    if (!tree || Array.isArray(tree)) throw Error('missing canvas');
    const order = tree.children?.map(node => typeof node === 'string' ? node : node.props['data-image-id'] ?? node.children?.[0] ?? '淡黑');
    expect(order).toEqual(['b', 'd', '标题', '文字', 'a', 'c', ...(thumbnail ? [] : ['淡黑'])]);
    expect(overlay().style).toMatchObject({ left: '50%', top: '50%', width: '25%', pointerEvents: 'none' });
    expect(overlay().onPointerDown).toBeUndefined();
    expect(root.root.findAllByType('img')[0].props.style).toMatchObject({ opacity: .4, height: 'auto', pointerEvents: 'none' });
    if (!thumbnail) expect(root.root.findByProps({ 'aria-hidden': 'true' }).props.style.opacity).toBe(.5);
  }
});

function pointer(corner?: string) {
  const currentTarget = { parentElement: { getBoundingClientRect: () => ({ width: 800, height: 400 }) },
    getBoundingClientRect: () => ({ width: 200, height: 100 }), focus: mock(), setPointerCapture: mock(),
    hasPointerCapture: () => true, releasePointerCapture: mock() };
  return { target: { dataset: { corner } }, currentTarget, button: 0, isPrimary: true, pointerId: 2, clientX: 0, clientY: 0 };
}

test('移动只在松开时提交，角点缩放保持对角锚点并限制宽度', async () => {
  const commit = mock();
  await act(async () => { root = create(<MotionStage {...base} loadAsset={loadAsset} onImageTransform={commit} />); });
  const down = pointer();
  act(() => overlay().onPointerDown(down));
  expect(down.currentTarget.setPointerCapture).toHaveBeenCalledWith(2);
  act(() => overlay().onPointerMove({ ...down, clientX: 200, clientY: -100 }));
  expect(overlay().style).toMatchObject({ left: '75%', top: '25%' });
  expect(commit).not.toHaveBeenCalled();
  act(() => overlay().onPointerUp({ ...down, clientX: 900, clientY: -500 }));
  act(() => overlay().onLostPointerCapture(down));
  expect(commit.mock.calls).toEqual([['a', 1, 0, .25]]);
  expect(down.currentTarget.releasePointerCapture).toHaveBeenCalledWith(2);
  for (const [corner, sign] of [['nw', -1], ['se', 1]] as const) {
    const resize = pointer(corner);
    act(() => overlay().onPointerDown(resize));
    act(() => overlay().onPointerUp({ ...resize, clientX: sign * 200, clientY: sign * 100 }));
    expect(commit).toHaveBeenLastCalledWith('a', .5 + sign * .125, .5 + sign * .125, .5);
  }
  for (const delta of [-5000, 5000]) {
    const resize = pointer('ne');
    act(() => overlay().onPointerDown(resize));
    act(() => overlay().onPointerUp({ ...resize, clientX: delta }));
    expect(commit.mock.calls.at(-1)?.[3]).toBe(delta < 0 ? .02 : 1);
  }
});

test('取消、丢失捕获、Esc 或播放丢弃草稿，复用加载结果并释放 URL', async () => {
  const commit = mock(), read = mock(loadAsset);
  const view = (playing: boolean) => <MotionStage {...base} playing={playing} loadAsset={path => read(path)} onImageTransform={commit} />;
  await act(async () => { root = create(view(false)); });
  const url = root.root.findByType('img').props.src;
  const event = pointer('sw');
  for (const stop of [() => overlay().onPointerCancel(event), () => overlay().onLostPointerCapture(event),
    () => overlay().onKeyDown({ key: 'Escape', preventDefault: mock(), stopPropagation: mock() }), () => root.update(view(true))]) {
    act(() => overlay().onPointerDown(event));
    act(() => overlay().onPointerMove({ ...event, clientX: -200 }));
    expect(overlay().style.width).not.toBe('25%');
    act(stop);
    expect(overlay().style.width).toBe('25%');
  }
  expect(read).toHaveBeenCalledTimes(1);
  expect(commit).not.toHaveBeenCalled();
  expect(overlay().onPointerDown).toBeUndefined();
  const revoke = URL.revokeObjectURL;
  const released: string[] = [];
  URL.revokeObjectURL = src => { released.push(src); revoke(src); };
  try {
    act(() => root.update(<MotionStage {...base} scene={{ ...scene, images: [] }} />));
    expect(released).toEqual([url]);
  } finally { URL.revokeObjectURL = revoke; }
});
