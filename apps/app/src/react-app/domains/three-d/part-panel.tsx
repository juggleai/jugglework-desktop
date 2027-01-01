import { useEffect, useRef, useState } from "react";
import { Copy, Eye, EyeOff, Move3D, Rotate3D, Scaling, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "./messages";
import { defaultPart, updateHistory, validParts, type History, type PartEdit, type PartEdits } from "./edits";
import type { Viewer } from "./viewer";
import type { PartInfo } from "./parts";

const modes = { translate: Move3D, rotate: Rotate3D, scale: Scaling };
type Mode = keyof typeof modes;
const axes = { translate: ["x", "y", "z"], rotate: ["rx", "ry", "rz"], scale: ["sx", "sy", "sz"] } as const;
const limits = { translate: [-4, 4, .01], rotate: [-180, 180, 1], scale: [.05, 5, .01] };

export function useParts(viewer: Viewer, history: History, change: (next: History) => void, active: boolean, open: () => void) {
  const [selected, select] = useState<number>();
  const [mode, setMode] = useState<Mode>("translate");
  const [problem, error] = useState("");
  const parts = history.value.parts ?? {};
  const sources = viewer.parts;
  const item = (id: number) => parts[id] ?? defaultPart(id);
  const ids = [...sources.map((_, i) => i), ...Object.keys(parts).map(Number).filter(i => i >= sources.length)].filter(i => !parts[i]?.deleted);
  const current = selected !== undefined && ids.includes(selected) ? selected : undefined;
  function commit(next: PartEdits, merge = false) {
    if (!validParts(next, sources)) { error(t("three_d.parts_limit")); return false; }
    error("");
    const value: History["value"] = { ...history.value, parts: next };
    if (!Object.keys(next).length) delete value.parts;
    change(updateHistory(history, value, merge));
    return true;
  }
  function patch(id: number, edit: Partial<PartEdit>, merge = false) {
    return commit({ ...parts, [id]: { ...item(id), ...edit } }, merge);
  }
  const handlers = useRef({ open, patch, history });
  handlers.current = { open, patch, history };
  useEffect(() => {
    const tools = viewer.partTools();
    return tools.observe({
      pick(id) { error(""); select(id); if (id !== undefined) handlers.current.open(); },
      move(id, pose) {
        if (!handlers.current.patch(id, pose)) viewer.edit({ ...handlers.current.history.value, parts: { ...handlers.current.history.value.parts } });
      },
    });
  }, [viewer]);
  useEffect(() => {
    viewer.partTools().select(active ? current : undefined, mode);
  }, [viewer, current, mode, active]);
  function duplicate(id: number) {
    let copy = sources.length;
    while (parts[copy]) copy++;
    const part = item(id);
    const x = Number((part.x + (part.x > 3.7 ? -.3 : .3)).toFixed(5));
    if (commit({ ...parts, [copy]: { ...part, hidden: false, x } })) select(copy);
  }
  function remove(id: number) {
    const next = { ...parts };
    if (id < sources.length) next[id] = { ...item(id), deleted: true };
    else delete next[id];
    if (commit(next)) select(undefined);
  }
  function reset(id: number) {
    const next = { ...parts };
    if (id < sources.length) delete next[id];
    else next[id] = defaultPart(item(id).source);
    commit(next);
  }
  return { ids, item, patch, remove, duplicate, reset, sources, mode, setMode, current, problem,
    select: (id: number) => { error(""); select(id); }, surfaces: viewer.surfaces, overrides: history.value.surfaces };
}

type State = ReturnType<typeof useParts>;
type Branch = { name: string; groups: Map<number, Branch>; leaves: number[] };
function tree(ids: number[], item: State["item"], sources: PartInfo[]) {
  const group = (name: string): Branch => ({ name, groups: new Map(), leaves: [] });
  const root = group("");
  for (const id of ids) {
    let parent = root;
    for (const g of sources[item(id).source].groups) {
      if (!parent.groups.has(g.id)) parent.groups.set(g.id, group(g.name));
      parent = parent.groups.get(g.id)!;
    }
    parent.leaves.push(id);
  }
  return root;
}

export function PartPanel({ state }: { state: State }) {
  const { ids, item, patch, sources, current, mode, setMode, surfaces, overrides } = state;
  const list = useRef<HTMLDivElement>(null);
  const dragging = useRef<"idle" | "start" | "merge">("idle");
  useEffect(() => {
    if (current === undefined) return;
    const target = list.current?.querySelector<HTMLElement>(`[data-part="${current}"]`);
    for (let node = target?.parentElement; node && node !== list.current; node = node.parentElement) {
      if (node instanceof HTMLDetailsElement) node.open = true;
    }
    target?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const name = (id: number) => sources[item(id).source].name + (id < sources.length ? "" : ` · ${t("three_d.part_copy")} ${id - sources.length + 1}`);
  const visible = ids.filter(id => !item(id).hidden).length;
  const surface = (id: number) => {
    const p = item(id), slot = sources[p.source].surface;
    return { ...surfaces[slot], ...overrides[slot], ...p.surface };
  };
  function rows(branch: Branch, depth = 0): React.ReactNode {
    return <>
      {[...branch.groups].map(([id, child]) => <details key={`g${id}`} open className={depth < 4 ? "ms-1 border-s ps-1" : ""}>
        <summary className="cursor-pointer truncate py-1.5 text-muted-foreground" title={child.name}>{child.name}</summary>
        {rows(child, depth + 1)}
      </details>)}
      {branch.leaves.map(id => {
        const hidden = item(id).hidden;
        const label = t(hidden ? "three_d.part_show" : "three_d.part_hide") + " · " + name(id);
        return <div key={id} data-part={id} className={`flex items-center gap-1 rounded-md px-1.5 ${current === id ? "bg-teal-600/15" : "hover:bg-muted"}`}>
          <button type="button" aria-pressed={current === id} title={name(id)} onClick={() => state.select(id)}
            className={`flex min-w-0 flex-1 items-center gap-2 py-1.5 text-start ${hidden ? "opacity-50" : ""}`}>
            <span className="size-2.5 shrink-0 rounded-full border" style={{ backgroundColor: surface(id).color }} />
            <span className="truncate">{name(id)}</span>
          </button>
          <button type="button" aria-label={label} title={label} disabled={!hidden && visible === 1} className="rounded p-1 hover:bg-background disabled:opacity-30"
            onClick={() => patch(id, { hidden: !hidden })}>{hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}</button>
        </div>;
      })}
    </>;
  }
  function slider(label: string, value: number, min: number, max: number, step: number, edit: (n: number) => Partial<PartEdit>) {
    return <label key={label} className="grid grid-cols-[auto_minmax(2rem,1fr)_3rem] items-center gap-2">
      {label}<input type="range" aria-label={label} min={min} max={max} step={step} value={value} className="w-full accent-teal-600"
        onPointerDown={() => { dragging.current = "start"; }} onPointerUp={() => { dragging.current = "idle"; }}
        onPointerCancel={() => { dragging.current = "idle"; }} onBlur={() => { dragging.current = "idle"; }}
        onChange={event => { patch(current!, edit(event.target.valueAsNumber), dragging.current === "merge");
          if (dragging.current === "start") dragging.current = "merge"; }} />
      <span className="text-end tabular-nums">{Number(value.toFixed(3))}</span>
    </label>;
  }
  const part = current === undefined ? undefined : item(current);
  const [min, max, step] = limits[mode];
  return <div className="space-y-3">
    <div className="flex justify-between font-medium"><span>{t("three_d.part_tree")}</span><span>{visible} / {ids.length}</span></div>
    <div ref={list} className="max-h-40 overflow-auto rounded-lg border bg-background p-1">{rows(tree(ids, item, sources))}</div>
    {state.problem && <p role="alert">{state.problem}</p>}
    {current === undefined || !part ? <p className="leading-5 text-muted-foreground">{t("three_d.part_hint")}</p> : <>
      <div className="flex items-center gap-1">
        <strong className="me-auto truncate" title={name(current)}>{name(current)}</strong>
        <Button size="icon-sm" variant="ghost" title={t("three_d.part_duplicate")} aria-label={t("three_d.part_duplicate")} onClick={() => state.duplicate(current)}><Copy /></Button>
        <Button size="icon-sm" variant="ghost" title={t("three_d.part_reset")} aria-label={t("three_d.part_reset")} onClick={() => state.reset(current)}><Undo2 /></Button>
        <Button size="icon-sm" variant="ghost" disabled={!part.hidden && visible === 1} title={t("three_d.part_delete")} aria-label={t("three_d.part_delete")} onClick={() => state.remove(current)}><Trash2 /></Button>
      </div>
      {part.hidden && <Button className="w-full" size="sm" variant="outline" onClick={() => patch(current, { hidden: false })}>{t("three_d.part_show")}</Button>}
      <div className="flex gap-1 rounded-lg bg-muted p-1">
        {(["translate", "rotate", "scale"] as const).map(key => {
          const Icon = modes[key];
          return <button type="button" key={key} aria-pressed={mode === key} onClick={() => setMode(key)}
            className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md py-1.5 aria-pressed:bg-background aria-pressed:shadow-sm">
            <Icon className="size-3.5" />{t(`three_d.part_${key}`)}
          </button>;
        })}
      </div>
      {axes[mode].map(key => slider(key.at(-1)!.toUpperCase() + (mode === "rotate" ? "°" : ""), part[key], min, max, step, n => ({ [key]: n })))}
      <label className="flex items-center gap-2 border-t pt-3 font-medium">{t("three_d.part_color")}
        <input aria-label={t("three_d.part_color")} type="color" className="ms-auto h-7 w-10 cursor-pointer" value={surface(current).color}
          onChange={e => patch(current, { surface: { ...part.surface, color: e.target.value } })} />
      </label>
      {(["metalness", "roughness"] as const).map(key => slider(t(`three_d.${key}`), surface(current)[key], 0, 1, .01, n => ({ surface: { ...part.surface, [key]: n } })))}
      <Button className="w-full" size="sm" variant="outline" disabled={!Object.keys(part.surface).length} onClick={() => patch(current, { surface: {} })}>{t("three_d.part_inherit")}</Button>
    </>}
  </div>;
}
