/** @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { t } from '../src/i18n';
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
const region = () => root.root.findByType('section');

test('父级切换编辑器布局时保留画布、播放位置、时间轴和表单草稿', () => {
  const toggle = mock(() => {});
  const render = (expanded: boolean) => <MotionEditorShell {...editor.props} expanded={expanded} onToggleExpanded={toggle} />;
  act(() => { root = create(render(false)); });
  const editorRegion = region();
  expect(editorRegion.props['aria-label']).toBe('分镜编辑器');
  const video = root.root.findByType('video');
  const values = ['128', '第二镜', '未保存的标题'];
  act(() => root.root.findAllByType('input').forEach((field, i) => {
    field.props.onChange({ target: { value: values[i] } });
  }));
  for (const expanded of [false, true, false]) {
    act(() => root.update(render(expanded)));
    const label = t(expanded ? 'session_files.exit_fullscreen' : 'session_files.fullscreen');
    expect(button().props['aria-label']).toBe(label);
    expect(button().props.title).toBe(label);
    expect(button().props['aria-expanded']).toBe(expanded);
    expect(button().findByType('svg').props.className).toContain(expanded ? 'lucide-minimize2' : 'lucide-maximize2');
    expect(region()).toBe(editorRegion);
    expect(root.root.findAllByType('dialog')).toHaveLength(0);
    expect(root.root.findByType('video')).toBe(video);
    expect(root.root.findAllByType('input').map(field => field.props.value)).toEqual(values);
  }
  act(() => button().props.onClick({ defaultPrevented: false }));
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(button().props['aria-expanded']).toBe(false);
});

test('没有提供切换回调时不渲染展开按钮', () => {
  act(() => { root = create(editor); });
  expect(region().findAllByType('button')).toHaveLength(0);
});
