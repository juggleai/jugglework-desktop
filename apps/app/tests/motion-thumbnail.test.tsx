/** @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MotionThumbnail } from '../src/react-app/domains/session/chat/motion-thumbnail';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const saved = env.IS_REACT_ACT_ENVIRONMENT;
const scene = { id: 'split', title: '标题', frames: 30 };
let root: ReactTestRenderer;
beforeEach(() => { env.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => {
  act(() => root.unmount());
  env.IS_REACT_ACT_ENVIRONMENT = saved;
});

test('thumbnail scales title and ordered layers with the same 720p coordinates', () => {
  const layer = { id: 'a', text: '注解', font: 'sans' as const, size: 48, color: '#223344', x: 0.75, y: 0.25 };
  act(() => { root = create(<MotionThumbnail scene={{ ...scene, titleSize: 128, titleFont: 'mono', titleColor: '#abcdef',
    layers: [layer, { ...layer, id: 'b', text: '前景' }] }} />); });
  const [, title, note, top] = root.root.findAllByType('span');
  expect(title.props.style).toMatchObject({ fontFamily: 'monospace', fontSize: '10cqw', color: '#abcdef' });
  expect(note.props.style).toMatchObject({ left: '75%', top: '25%', fontSize: '3.75cqw', color: layer.color });
  expect(top.props.children).toBe('前景');
});

test('wait for the split frame before drawing the MP4 thumbnail', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const video = Object.assign(new EventTarget(), { duration: 2, currentTime: 0, videoWidth: 640, videoHeight: 360,
    pause() {}, removeAttribute() {}, load() {} });
  const drawImage = mock(() => {});
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => video } });
  try {
    await act(async () => {
      root = create(<MotionThumbnail scene={{ ...scene, media: 'clip.mp4', mediaOffsetFrames: 60 }} fps={24}
        loadAsset={async () => new Blob()} />, { createNodeMock: () => ({ getContext: () => ({ drawImage }) }) });
    });
    await act(async () => { video.dispatchEvent(new Event('loadeddata')); });
    expect(video.currentTime).toBe(0.5);
    expect(drawImage).not.toHaveBeenCalled();
    await act(async () => { video.dispatchEvent(new Event('seeked')); });
    expect(drawImage).toHaveBeenCalledTimes(1);
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});
