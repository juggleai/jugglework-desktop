/** @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MotionStage } from '../src/react-app/domains/session/chat/motion-stage';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const saved = env.IS_REACT_ACT_ENVIRONMENT;
const scene = { id: 'b', title: '第二镜', frames: 48 };
const base = { scene, frame: 102, start: 96, fps: 24, playing: false };
let root: ReactTestRenderer;

beforeEach(() => { env.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => {
  act(() => root?.unmount());
  env.IS_REACT_ACT_ENVIRONMENT = saved;
});

test('rise and symmetric fades use local frames; one-frame shots stay visible without requests', () => {
  const loadAsset = mock(async () => new Blob());
  const shot = { ...scene, animation: 'rise', transition: 'fade' } as const;
  const render = (frame: number, frames = 48) =>
    <MotionStage {...base} scene={{ ...shot, frames }} frame={frame} loadAsset={loadAsset} />;
  act(() => { root = create(render(102)); });
  const title = () => root.root.findByProps({ children: scene.title }).props.style;
  const black = () => root.root.findByProps({ 'aria-hidden': 'true' }).props.style.opacity;
  expect(title().opacity).toBe(0.5);
  expect(title().transform).toBe('translateY(2.34375cqw)');
  expect(title()).toMatchObject({ left: '50%', top: '50%' });
  expect(black()).toBe(0);
  for (const frame of [99, 140]) {
    act(() => root.update(render(frame)));
    expect(black()).toBe(0.5);
  }
  act(() => root.update(render(96, 1)));
  expect(title().opacity).toBe(1);
  expect(root.root.findAllByProps({ 'aria-hidden': 'true' })).toHaveLength(0);
  expect(loadAsset).not.toHaveBeenCalled();
});

const editor = () => root.root.findByProps({ role: 'group' }).props;
function pointer() {
  const currentTarget = {
    parentElement: { getBoundingClientRect: () => ({ width: 640, height: 360 }) },
    focus() {}, setPointerCapture: mock(() => {}), hasPointerCapture: () => true, releasePointerCapture: mock(() => {}),
  };
  return { currentTarget, pointerId: 3, button: 0, isPrimary: true, clientX: 290, clientY: 170 };
}

test('preview a captured drag relative to the grab point and commit once at release', () => {
  const onPosition = mock(() => {});
  act(() => { root = create(<MotionStage {...base} onPosition={onPosition} />); });
  const down = pointer();
  act(() => editor().onPointerDown(down));
  expect(down.currentTarget.setPointerCapture).toHaveBeenCalledWith(3);
  act(() => editor().onPointerMove({ ...down, clientX: 450, clientY: 80 }));
  expect(editor().style).toMatchObject({ left: '75%', top: '25%' });
  expect(root.root.findByProps({ 'aria-hidden': 'true' }).children).toHaveLength(2);
  act(() => editor().onPointerUp({ ...down, pointerId: 4 }));
  expect(onPosition).not.toHaveBeenCalled();
  act(() => editor().onPointerUp({ ...down, clientX: -200, clientY: 800 }));
  act(() => editor().onLostPointerCapture(down));
  act(() => editor().onPointerUp(down));
  expect(onPosition).toHaveBeenCalledTimes(1);
  expect(onPosition).toHaveBeenCalledWith(0, 1);
  expect(down.currentTarget.releasePointerCapture).toHaveBeenCalledWith(3);
  expect(root.root.findAllByProps({ 'aria-hidden': 'true' })).toHaveLength(0);
});

const key = (key: string, shiftKey = false) => ({ key, shiftKey, preventDefault() {}, stopPropagation() {} });
test('cancel, capture loss, Escape and playback discard the draft', () => {
  const onPosition = mock(() => {});
  act(() => { root = create(<MotionStage {...base} onPosition={onPosition} />); });
  const down = pointer();
  for (const cancel of [() => editor().onPointerCancel(down), () => editor().onLostPointerCapture(down),
    () => editor().onKeyDown(key('Escape')), () => root.update(<MotionStage {...base} playing onPosition={onPosition} />)]) {
    act(() => editor().onPointerDown(down));
    act(() => editor().onPointerMove({ ...down, clientX: 450 }));
    act(cancel);
    expect(root.root.findByProps({ children: scene.title }).props.style.left).toBe('50%');
  }
  expect(onPosition).not.toHaveBeenCalled();
  expect(root.root.findAllByProps({ role: 'group' })).toHaveLength(0);
});

test('edit at the resting position above black frames; nudge by output pixels and recenter', () => {
  const onPosition = mock(() => {});
  const shot = { ...scene, animation: 'rise', transition: 'fade', titleX: 0.75, titleY: 0.25 } as const;
  for (const frame of [96, 143]) {
    const view = <MotionStage {...base} scene={shot} frame={frame} onPosition={onPosition} />;
    act(() => { if (frame === 96) root = create(view); else root.update(view); });
    expect(editor().style).toMatchObject({ left: '75%', top: '25%' });
    expect(editor().style.opacity ?? 1).toBe(1);
    expect(editor().style.transform).toBeUndefined();
    expect(root.root.findByProps({ 'aria-hidden': 'true' }).props.style.opacity).toBe(1);
  }
  act(() => editor().onKeyDown(key('ArrowRight')));
  act(() => editor().onKeyDown(key('ArrowUp', true)));
  act(() => editor().onKeyDown(key('Home')));
  expect(onPosition.mock.calls).toEqual([[0.75 + 1/1280, 0.25], [0.75, 0.25 - 10/720], [0.5, 0.5]]);
  act(() => root.update(<MotionStage {...base} scene={shot} frame={96} />));
  expect(root.root.findAllByProps({ role: 'group' })).toHaveLength(0);
  expect(root.root.findByProps({ children: scene.title }).props.style).toMatchObject({ left: '75%', top: '25%', opacity: 0 });
});

const layer = { id: 'note', text: '备注', x: 0.25, y: 0.75, font: 'mono' as const, size: 32, color: '#ff8800' };
const layered = { ...scene, animation: 'rise' as const, transition: 'fade' as const,
  titleFont: 'serif' as const, titleSize: 96, titleColor: '#123456', layers: [layer, { ...layer, id: 'top', text: '上层' }] };

test('portrait and square use 720 design units across, with independent vertical steps', () => {
  const main = mock(), move = mock();
  const render = (aspectRatio: '9:16' | '1:1', playing: boolean) => <MotionStage {...base} scene={layered}
    aspectRatio={aspectRatio} playing={playing} onPosition={main} onLayerPosition={move} />;
  act(() => { root = create(render('9:16', true)); });
  const text = (children: string) => root.root.findByProps({ children }).props;
  for (const [ratio, height] of [['9:16', 1280], ['1:1', 720]] as const) {
    act(() => root.update(render(ratio, true)));
    expect(root.root.findAllByType('div')[0].props.style.aspectRatio).toBe(ratio.replace(':', ' / '));
    expect(parseFloat(text(scene.title).style.fontSize) * 7.2).toBeCloseTo(96);
    expect(parseFloat(text(scene.title).style.transform.slice(11)) * 7.2).toBeCloseTo(30);
    expect(text(layer.text).style).toMatchObject({ left: '25%', top: '75%' });
    act(() => root.update(render(ratio, false)));
    act(() => text(scene.title).onKeyDown(key('ArrowRight')));
    act(() => text(layer.text).onKeyDown(key('ArrowUp', true)));
    expect(main).toHaveBeenLastCalledWith(0.5 + 1 / 720, 0.5);
    expect(move).toHaveBeenLastCalledWith('note', 0.25, 0.75 - 10 / height);
  }
});

test('static layers follow title in order beneath the scene fade, independent of rise', () => {
  act(() => { root = create(<MotionStage {...base} scene={layered} playing frame={99} onLayerPosition={() => {}} />); });
  const [, main, note, top, fade] = root.root.findAllByType('div');
  expect(main.props.style).toMatchObject({ fontFamily: 'serif', color: '#123456', fontSize: '7.5cqw', opacity: 0.25 });
  expect(note.props.children).toBe(layer.text);
  expect(note.props.style).toMatchObject({ fontFamily: 'monospace', fontSize: '2.5cqw', color: layer.color, opacity: 1 });
  expect(note.props.style.transform).toBeUndefined();
  expect(top.props.children).toBe('上层');
  expect(fade.props.style.opacity).toBe(0.5);
  expect(root.root.findAllByProps({ role: 'group' })).toHaveLength(0);
});

test('drag and nudge only the chosen layer, independent of the title callback', () => {
  const main = mock(() => {}), move = mock(() => {});
  act(() => { root = create(<MotionStage {...base} scene={layered} onPosition={main} onLayerPosition={move} />); });
  const target = (children: string) => root.root.findByProps({ children }).props;
  const down = pointer();
  act(() => target('上层').onPointerDown(down));
  const end = { ...down, clientX: 450, clientY: 80 };
  act(() => target('上层').onPointerMove(end));
  expect(target('上层').style).toMatchObject({ left: '50%', top: '50%' });
  expect(target(layer.text).style).toMatchObject({ left: '25%', top: '75%' });
  expect(move).not.toHaveBeenCalled();
  act(() => target('上层').onPointerUp(end));
  act(() => target(layer.text).onKeyDown(key('ArrowLeft')));
  expect(move.mock.calls).toEqual([['top', 0.5, 0.5], ['note', 0.25 - 1/1280, 0.75]]);
  expect(main).not.toHaveBeenCalled();
});

function player() {
  return { currentTime: 0, duration: 3, volume: 1, play: mock(async () => {}), pause: mock(() => {}),
    removeAttribute: mock((_name: string) => {}), load: mock(() => {}) };
}

test('split clips seek by project frames, wrapping video without shifting music', async () => {
  const video = player(), audio = player();
  await act(async () => {
    root = create(<MotionStage {...base} scene={{ ...scene, media: 'clip.mp4', mediaOffsetFrames: 84 }}
      audio="music.mp3" loadAsset={async () => new Blob()} />, {
      createNodeMock: node => node.type === 'audio' ? audio : video,
    });
  });
  expect(video.currentTime).toBe(0.75);
  expect(audio.currentTime).toBe(1.25);
});

test('seek video locally and loop music globally; release only replaced tracks at a cut', async () => {
  const video = player();
  const audio = player();
  const load = mock(async (path: string) => new Blob([path]));
  const render = (frame: number, start: number, media: string, playing: boolean) =>
    <MotionStage {...base} frame={frame} start={start} scene={{ ...scene, id: String(start), media }}
      playing={playing} audio="song.mp3" loadAsset={path => load(path)} />;
  const revoked: string[] = [];
  const revoke = URL.revokeObjectURL;
  URL.revokeObjectURL = url => { revoked.push(url); revoke(url); };
  try {
    await act(async () => {
      root = create(render(102, 96, 'clip.mp4', false), {
        createNodeMock: node => node.type === 'audio' ? audio : video,
      });
    });
    const clip = root.root.findByType('video').props;
    const song = root.root.findByType('audio').props.src;
    expect(clip.muted && clip.loop).toBe(true);
    expect(video.currentTime).toBe(0.25);
    expect(audio.currentTime).toBe(1.25);
    expect(audio.volume).toBe(0.5);
    await act(async () => root.update(render(132, 96, 'clip.mp4', true)));
    expect(video.currentTime).toBe(1.5);
    expect(audio.currentTime).toBe(2.5);
    await act(async () => root.update(render(144, 144, 'next.png', true)));
    const image = root.root.findByType('img').props.src;
    expect(audio.currentTime).toBe(0);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(3);
    expect(video.removeAttribute).toHaveBeenCalledWith('src');
    expect(video.load).toHaveBeenCalledTimes(1);
    expect(audio.load).not.toHaveBeenCalled();
    expect(revoked).toEqual([clip.src]);
    await act(async () => root.update(render(150, 144, 'next.png', false)));
    expect(audio.pause).toHaveBeenCalledTimes(2);
    expect(audio.currentTime).toBe(0.25);
    act(() => root.unmount());
    expect(audio.load).toHaveBeenCalledTimes(1);
    expect(revoked.sort()).toEqual([clip.src, image, song].sort());
  } finally {
    URL.revokeObjectURL = revoke;
  }
});

test('ignore late results after a cut and keep the title on load failure', async () => {
  let finish!: (blob: Blob) => void;
  const pending = new Promise<Blob>(resolve => { finish = resolve; });
  const render = (media: string) => <MotionStage {...base} scene={{ ...scene, media }}
    loadAsset={path => path === 'old.png' ? pending : Promise.reject(new Error('missing'))} />;
  act(() => { root = create(render('old.png')); });
  await act(async () => root.update(render('missing.png')));
  await act(async () => finish(new Blob()));
  expect(root.root.findAllByType('img')).toHaveLength(0);
  expect(root.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
  expect(JSON.stringify(root.toJSON())).toContain(scene.title);
});
