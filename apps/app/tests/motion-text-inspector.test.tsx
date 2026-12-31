/** @jsxImportSource react */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MotionTextInspector, type TextDraft } from '../src/react-app/domains/session/chat/motion-text-inspector';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const saved = env.IS_REACT_ACT_ENVIRONMENT;
let root: ReactTestRenderer;
let draft: TextDraft;
const view = () => <form><MotionTextInspector draft={draft} update={next => {
  draft = next;
  root.update(view());
}} /></form>;
const field = (label: string) => root.root.findByProps({ 'aria-label': label }).props;
const change = (label: string, value: string) => act(() => { field(label).onChange({ target: { value } }); });
const click = (label: string) => act(() => { field(label).onClick(); });

beforeEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = true;
  draft = { title: '开场', titleX: 0 };
  act(() => { root = create(view()); });
});
afterEach(() => {
  act(() => root.unmount());
  env.IS_REACT_ACT_ENVIRONMENT = saved;
});

test('主标题受控，使用舞台默认样式并兼容外层表单', () => {
  expect(field('镜头标题')).toMatchObject({ name: 'title', value: '开场', required: true, maxLength: 96 });
  expect(field('镜头标题字体').value).toBe('sans');
  expect(field('镜头标题字号').value).toBe(64);
  expect(field('镜头标题颜色').value).toBe('#ffffff');
  change('镜头标题', '片尾');
  change('镜头标题字体', 'serif');
  click('镜头标题预设字号96');
  click('镜头标题预设颜色#facc15');
  expect(draft).toMatchObject({ title: '片尾', titleFont: 'serif', titleSize: 96, titleColor: '#facc15', titleX: 0 });
  draft = { title: '外部替换' };
  act(() => root.update(view()));
  expect(field('镜头标题').value).toBe('外部替换');
  click('添加文字图层');
  expect(root.root.findAllByType('form')).toHaveLength(1);
  expect(root.root.findAllByType('button').every(b => b.props.type === 'button')).toBe(true);
});

test('拒绝无效样式与越界位置，接受字号边界', () => {
  click('添加文字图层');
  const original = draft;
  for (const label of ['镜头标题', '文字图层1']) {
    for (const size of ['11', '12.5', '145', 'NaN']) change(label + '字号', size);
    change(label + '颜色', '#ff00ff;');
    change(label + '字体', 'other');
    change(label + '水平位置', '-1');
    change(label + '垂直位置', '1.01');
  }
  expect(draft).toBe(original);
  change('镜头标题字号', '12');
  change('文字图层1字号', '144');
  expect(draft.titleSize).toBe(12);
  expect(draft.layers![0].size).toBe(144);
});

test('图层独立编辑，前后移动保持身份和样式，删除不影响其他图层', () => {
  click('添加文字图层');
  click('添加文字图层');
  const [first, second] = draft.layers!;
  expect(first.y).not.toBe(second.y);
  change('文字图层1', '字幕');
  change('文字图层1水平位置', '0.8');
  change('文字图层1垂直位置', '0');
  change('文字图层1字体', 'mono');
  change('文字图层1颜色', '#ab12EF');
  const edited = { ...first, text: '字幕', x: 0.8, y: 0, font: 'mono', color: '#ab12EF' };
  expect(field('文字图层1后移').disabled).toBe(true);
  expect(field('文字图层2前移').disabled).toBe(true);
  click('文字图层1前移');
  expect(draft.layers).toEqual([second, edited]);
  click('文字图层2后移');
  expect(draft.layers).toEqual([edited, second]);
  click('删除文字图层1');
  expect(draft).toEqual({ title: '开场', titleX: 0, layers: [second] });
});

test('最多七个额外图层，删除后可以补回', () => {
  for (let i = 0; i < 7; i++) click('添加文字图层');
  expect(field('添加文字图层').disabled).toBe(true);
  click('添加文字图层');
  expect(draft.layers).toHaveLength(7);
  click('删除文字图层3');
  expect(field('添加文字图层').disabled).toBe(false);
  click('添加文字图层');
  expect(new Set(draft.layers!.map(item => item.id)).size).toBe(7);
});
