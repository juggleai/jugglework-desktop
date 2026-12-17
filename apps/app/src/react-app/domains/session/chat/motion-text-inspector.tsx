/** @jsxImportSource react */
import type { MotionFont, MotionLayer } from '../../../../app/lib/jugglework-server';
import type { Scene } from './motion-project';

export type TextDraft = Pick<Scene, 'title' | 'titleFont' | 'titleColor' | 'titleSize' | 'titleX' | 'titleY' | 'layers'>;

const fonts: Record<MotionFont, string> = { sans: '无衬线', serif: '衬线', mono: '等宽' };
const colors = ['#ffffff', '#000000', '#facc15', '#fb7185', '#38bdf8'];
const positions = [0.7, 0.3, 0.85, 0.15, 0.6, 0.4, 0.95];
const limit = 7;
const button = 'rounded border px-2 py-1 hover:bg-muted disabled:opacity-40';
type Fields = Omit<MotionLayer, 'id'>;

function TextFields({ label, value, change, primary }: {
  label: string; value: Fields; change: (patch: Partial<Fields>) => void; primary?: boolean;
}) {
  return <div className="grid gap-2">
    <input required pattern=".*\S.*" maxLength={96} name={primary ? 'title' : undefined} aria-label={label}
      className="w-full rounded border bg-transparent p-2" value={value.text}
      onChange={e => change({ text: e.target.value })} />
    <div className="flex flex-wrap items-center gap-1">
      <select aria-label={`${label}字体`} className="rounded border bg-transparent p-1" value={value.font}
        onChange={e => {
          const font = e.target.value;
          if (font === 'sans' || font === 'serif' || font === 'mono') change({ font });
        }}>
        {Object.entries(fonts).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
      <input type="range" className="min-w-16 flex-1" aria-label={`${label}字号`} min={12} max={144} step={1}
        value={value.size} onChange={e => {
          const size = Number(e.target.value);
          if (Number.isInteger(size) && size >= 12 && size <= 144) change({ size });
        }} />
      <span>{value.size}px</span>
      {[32, 48, 64, 96].map(size => <button key={size} type="button" className={button}
        aria-label={`${label}预设字号${size}`} aria-pressed={value.size === size} onClick={() => change({ size })}>{size}</button>)}
    </div>
    <div className="flex items-center gap-2">
      <input type="color" className="h-6 w-8" aria-label={`${label}颜色`} value={value.color} onChange={e => {
        const color = e.target.value;
        if (/^#[0-9a-f]{6}$/i.test(color)) change({ color });
      }} />
      {colors.map(color => <button key={color} type="button" aria-label={`${label}预设颜色${color}`}
        aria-pressed={value.color.toLowerCase() === color} className="size-5 rounded-full border aria-pressed:ring-1 ring-offset-1"
        style={{ backgroundColor: color }} onClick={() => change({ color })} />)}
    </div>
    <div className="grid grid-cols-2 gap-2">
      {(['x', 'y'] as const).map(axis => <label key={axis} className="flex items-center gap-1">
        {axis.toUpperCase()}
        <input type="range" className="min-w-0 flex-1" aria-label={`${label}${axis === 'x' ? '水平' : '垂直'}位置`}
          min={0} max={1} step={0.01} value={value[axis]} onChange={e => {
            const n = Number(e.target.value);
            if (n >= 0 && n <= 1) change({ [axis]: n });
          }} />
        {Math.round(value[axis] * 100)}%
      </label>)}
    </div>
  </div>;
}

export function MotionTextInspector({ draft, update }: { draft: TextDraft; update: (value: TextDraft) => void }) {
  const layers = draft.layers ?? [];
  const setLayers = (next: MotionLayer[]) => update({ ...draft, layers: next });

  function add() {
    if (layers.length >= limit) return;
    const y = positions.find(y => y !== draft.titleY && layers.every(layer => layer.y !== y)) ?? 0.7;
    setLayers([...layers, { id: crypto.randomUUID(), text: '新文本', x: 0.5, y, font: 'sans', size: 32, color: '#ffffff' }]);
  }

  function move(index: number, offset: -1 | 1) {
    const target = index + offset;
    if (target < 0 || target >= layers.length) return;
    const next = [...layers];
    [next[index], next[target]] = [next[target], next[index]];
    setLayers(next);
  }

  return <div className="grid gap-3 text-xs">
    <TextFields primary label="镜头标题" value={{ text: draft.title, font: draft.titleFont ?? 'sans',
      size: draft.titleSize ?? 64, color: draft.titleColor ?? '#ffffff', x: draft.titleX ?? 0.5, y: draft.titleY ?? 0.5 }}
      change={patch => update({ ...draft,
        title: patch.text ?? draft.title, titleFont: patch.font ?? draft.titleFont,
        titleSize: patch.size ?? draft.titleSize, titleColor: patch.color ?? draft.titleColor,
        titleX: patch.x ?? draft.titleX, titleY: patch.y ?? draft.titleY,
      })} />
    {layers.map((layer, index) => {
      const label = `文字图层${index + 1}`;
      return <section key={layer.id} className="grid gap-2 border-t pt-2">
        <div className="flex items-center gap-1">
          <span className="mr-auto">{label}</span>
          <button type="button" className={button} aria-label={`${label}前移`} disabled={index === layers.length - 1}
            onClick={() => move(index, 1)}>前移</button>
          <button type="button" className={button} aria-label={`${label}后移`} disabled={index === 0}
            onClick={() => move(index, -1)}>后移</button>
          <button type="button" className={button} aria-label={`删除${label}`}
            onClick={() => setLayers(layers.filter(item => item.id !== layer.id))}>删除</button>
        </div>
        <TextFields label={label} value={layer} change={patch => setLayers(layers.map(item =>
          item.id === layer.id ? { ...item, ...patch } : item))} />
      </section>;
    })}
    <button type="button" className={button} aria-label="添加文字图层" disabled={layers.length >= limit}
      onClick={add}>添加文字图层（{layers.length}/{limit}）</button>
  </div>;
}
