/** @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MotionEditorShell } from '../src/react-app/domains/session/chat/motion-editor-shell';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const saved = env.IS_REACT_ACT_ENVIRONMENT;
let root: ReactTestRenderer;
beforeEach(() => { env.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => {
  act(() => root?.unmount());
  env.IS_REACT_ACT_ENVIRONMENT = saved;
});

function Field({ name }: { name: string }) {
  const [value, setValue] = useState('');
  return <input name={name} value={value} onChange={event => setValue(event.target.value)} />;
}
const editor = <MotionEditorShell header="分镜预览" canvas={<video />} transport={<Field name="播放位置" />}
  timeline={<Field name="时间轴" />} inspector={<Field name="镜头标题" />} footer="导出" />;
const button = () => root.root.findByType('button');
const dialog = () => root.root.findByType('dialog');
const click = () => act(() => { button().props.onClick(); });

test('无 DOM 时切换布局仍保留画布、播放位置、时间轴和表单草稿', () => {
  act(() => { root = create(editor); });
  const video = root.root.findByType('video');
  const values = ['128', '第二镜', '未保存的标题'];
  act(() => root.root.findAllByType('input').forEach((field, i) => {
    field.props.onChange({ target: { value: values[i] } });
  }));
  expect(button().children).toEqual(['展开编辑']);
  for (const label of ['退出展开', '展开编辑']) {
    click();
    expect(button().children).toEqual([label]);
    expect(root.root.findByType('video')).toBe(video);
    expect(root.root.findAllByType('input').map(field => field.props.value)).toEqual(values);
  }
});

test('原生模态退出恢复焦点，标题拖动已处理的 Esc 和按键重复不退出', () => {
  const focus = mock(() => {});
  const modal = {
    open: false,
    showModal: mock(() => { modal.open = true; }),
    close: mock(() => { modal.open = false; }),
  };
  act(() => { root = create(editor, { createNodeMock: node => node.type === 'dialog' ? modal : { focus } }); });
  click();
  expect(modal.showModal).toHaveBeenCalledTimes(1);
  const escape = { key: 'Escape', preventDefault: mock(() => {}), stopPropagation: mock(() => {}) };
  act(() => dialog().props.onKeyDown({ ...escape, defaultPrevented: true }));
  act(() => dialog().props.onKeyDown({ ...escape, repeat: true }));
  expect(modal.close).not.toHaveBeenCalled();
  focus.mockClear();
  act(() => dialog().props.onKeyDown(escape));
  expect(modal.close).toHaveBeenCalledTimes(1);
  expect(focus).toHaveBeenCalledTimes(1);
  expect(button().children).toEqual(['展开编辑']);
  click();
  act(() => dialog().props.onClose({ currentTarget: modal }));
  expect(modal.open).toBe(true);
  act(() => dialog().props.onCancel({ preventDefault() {} }));
  expect(modal.open).toBe(false);
  expect(button().children).toEqual(['展开编辑']);
});
