import { useEffect, useRef, useState } from "react";
import { Boxes, FileSliders, Move3D, Paintbrush, Redo2, Share, Sun, Undo2 } from "lucide-react";
import { PartPanel, useParts } from "./part-panel";
import { Button } from "@/components/ui/button";
import { t } from "./messages";
import { spriteMetadata, studioPresets } from "./assets-config";
import { GameImport } from "./game-import";
import { original, updateHistory, type Edits, type Surface } from "./edits";
import type { EditorProject } from "./use-project";
import { download } from "./preview";
import type { Viewer } from "./viewer";

type Props = { path: string; viewer: Viewer } & EditorProject;
const select = "min-w-0 w-full truncate rounded-lg border bg-background p-2";
const tabs = ["pose", "parts", "studio", "surface", "project", "export"] as const;
const icons = { pose: Move3D, parts: Boxes, studio: Sun, surface: Paintbrush, project: FileSliders, export: Share };

export function Editor({ path, viewer, history, change, status, saveFile, loadFile }: Props) {
  const [tab, setTab] = useState<typeof tabs[number]>("pose");
  const [index, setIndex] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const drag = useRef<"idle" | "start" | "moving">("idle");
  const v = history.value;
  const parts = useParts(viewer, history, change, tab === "parts", () => setTab("parts"));
  useEffect(() => { drag.current = "idle"; }, [tab]);
  const update = (patch: Partial<Edits>) => {
    change(updateHistory(history, { ...v, ...patch }, drag.current === "moving"));
    if (drag.current === "start") drag.current = "moving";
  };
  const surface = { ...viewer.surfaces[index], ...v.surfaces[index] };
  function paint(patch: Partial<Surface>) {
    update({ surfaces: { ...v.surfaces, [index]: { ...v.surfaces[index], ...patch } } });
  }
  function range(label: string, value: number, min: number, max: number, step: number, set: (n: number) => void, disabled = false) {
    return <label className="grid grid-cols-[auto_minmax(2rem,1fr)_3rem] items-center gap-2">
      {label}<input className="w-full accent-teal-600" aria-label={label} type="range" disabled={disabled}
        min={min} max={max} value={value} step={step}
        onPointerDown={() => { drag.current = "start"; }} onPointerUp={() => { drag.current = "idle"; }}
        onPointerCancel={() => { drag.current = "idle"; }} onBlur={() => { drag.current = "idle"; }}
        onChange={event => set(event.target.valueAsNumber)} />
      <span className="text-end tabular-nums text-muted-foreground">{disabled ? "—" : Number(value.toFixed(2))}</span>
    </label>;
  }
  const color = (label: string, value: string, set: (hex: string) => void) => <label className="flex items-center gap-2">
    {label}<span className="ms-auto font-mono text-muted-foreground">{value}</span>
    <input type="color" aria-label={label} value={value} className="h-7 w-10 cursor-pointer" onChange={e => set(e.target.value)} />
  </label>;
  const toggle = (field: "ground" | "grid" | "shadow") => <label className="flex items-center gap-2">
    <input type="checkbox" checked={v[field]} className="accent-teal-600" onChange={e => update({ [field]: e.target.checked })} />{t(`three_d.${field}`)}
  </label>;
  return <div className="flex min-h-0 flex-1 flex-col max-md:max-h-80">
    <div className="flex shrink-0 gap-0.5 border-b bg-background p-1.5">
      {tabs.map(id => {
        const Icon = icons[id];
        return <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}
          className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-lg py-1.5 text-[11px] font-medium text-muted-foreground hover:bg-muted aria-pressed:bg-teal-600/10 aria-pressed:text-teal-700 dark:aria-pressed:text-teal-300">
          <Icon className="size-4" /><span className="max-w-full truncate" title={t(`three_d.${id}`)}>{t(`three_d.${id}`)}</span>
        </button>;
      })}
    </div>
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3" key={tab}>
      {tab === "pose" && <>
        <h4 className="font-semibold">{t("three_d.rotate")}</h4>
        {(["rx", "ry", "rz"] as const).map(axis => <div key={axis}>{range(axis[1].toUpperCase() + "°", v[axis], -180, 180, 1, n => update({ [axis]: n }))}</div>)}
        {range(t("three_d.scale"), v.scale, 0.1, 2, 0.01, scale => update({ scale }))}
        <h4 className="border-t pt-3 font-semibold">{t("three_d.position")}</h4>
        {(["x", "y", "z"] as const).map(axis => <div key={axis}>{range(axis.toUpperCase(), v[axis], -1, 1, 0.01, n => update({ [axis]: n }), axis === "y" && v.ground)}</div>)}
        {toggle("ground")}{toggle("grid")}
        <Button variant="outline" size="sm" className="w-full" onClick={() => viewer.view("reset")}>{t("three_d.fit")}</Button>
      </>}
      {tab === "parts" && <PartPanel state={parts} />}
      {tab === "studio" && <>
        <div className="grid grid-cols-2 gap-2">
          {studioPresets.map(({ id, patch }) => <Button key={id} type="button" variant="outline" size="sm"
            className="h-auto whitespace-normal" onClick={() => update(patch)}>{t(`three_d.preset_${id}`)}</Button>)}
        </div>
        {range(t("three_d.intensity"), v.intensity, 0, 5, 0.05, intensity => update({ intensity }))}
        {range(t("three_d.azimuth"), v.azimuth, -180, 180, 1, azimuth => update({ azimuth }))}
        {range(t("three_d.elevation"), v.elevation, 10, 89, 1, elevation => update({ elevation }))}
        {range(t("three_d.ambient"), v.ambient, 0, 3, 0.05, ambient => update({ ambient }))}
        {toggle("shadow")}{toggle("grid")}
        <label className="grid gap-2 border-t pt-3">{t("three_d.background")}
          <select className={select} value={v.background} onChange={e => update({ background: e.target.value as Edits["background"] })}>
            {(["transparent", "solid", "gradient"] as const).map(k => <option key={k} value={k}>{t(`three_d.${k}`)}</option>)}
          </select>
        </label>
        {v.background !== "transparent" && color(t("three_d.start_color"), v.start, start => update({ start }))}
        {v.background === "gradient" && color(t("three_d.end_color"), v.end, end => update({ end }))}
      </>}
      {tab === "surface" && (viewer.surfaces.length ? <>
        <select className={select} aria-label={t("three_d.surface")} value={index} onChange={e => setIndex(Number(e.target.value))}>
          {viewer.surfaces.map((item, i) => <option key={i} value={i}>{i + 1} · {item.name || "PBR"}</option>)}
        </select>
        {color(t("three_d.base_color"), surface.color, color => paint({ color }))}
        {range(t("three_d.metalness"), surface.metalness, 0, 1, 0.01, metalness => paint({ metalness }))}
        {range(t("three_d.roughness"), surface.roughness, 0, 1, 0.01, roughness => paint({ roughness }))}
        <Button variant="outline" size="sm" disabled={!v.surfaces[index]} onClick={() => {
          const surfaces = { ...v.surfaces }; delete surfaces[index]; update({ surfaces });
        }}>{t("three_d.reset_surface")}</Button>
        <p className="text-muted-foreground">{t("three_d.texture_hint")}</p>
      </> : <p>{t("three_d.no_surface")}</p>)}
      {tab === "project" && <>
        <p className="leading-5 text-muted-foreground">{t("three_d.local_edits")}</p>
        <Button size="sm" className="w-full" onClick={() => {
          try {
            const stem = path.split(/[\\/]/).pop()!.replace(/\.glb$/i, "");
            download(new Blob([saveFile()], { type: "application/json" }), `${stem}.juggle3d.json`);
            setProblem("");
          } catch { setProblem(t("three_d.export_error")); }
        }}>{t("three_d.save_project")}</Button>
        <input ref={file} type="file" hidden accept=".json" onChange={async e => {
          const selected = e.currentTarget.files?.[0]; e.currentTarget.value = "";
          if (!selected) return;
          try { await loadFile(selected); setProblem(""); }
          catch { setProblem(t("three_d.import_error")); }
        }} />
        <Button variant="outline" size="sm" className="w-full" onClick={() => file.current?.click()}>{t("three_d.import_project")}</Button>
        {problem && <p role="alert">{problem}</p>}
      </>}
      {tab === "export" && <>
        {v.parts && <p className="text-muted-foreground">{t("three_d.parts_export")}</p>}
        <Exports viewer={viewer} path={path} />
      </>}
    </div>
    <p role="status" data-project-status={status} className="px-3 py-1 text-xs text-muted-foreground">{t(`three_d.project_${status}`)}</p>
    <div className="flex items-center gap-1 border-t p-2">
      <Button variant="ghost" size="icon-sm" aria-label={t("three_d.undo")} title={t("three_d.undo")} disabled={!history.past.length} onClick={() => change(updateHistory(history, "undo"))}><Undo2 /></Button>
      <Button variant="ghost" size="icon-sm" aria-label={t("three_d.redo")} title={t("three_d.redo")} disabled={!history.future.length} onClick={() => change(updateHistory(history, "redo"))}><Redo2 /></Button>
      <Button variant="ghost" size="sm" className="ms-auto" disabled={v === original} onClick={() => change(updateHistory(history, original))}>{t("three_d.reset_edits")}</Button>
    </div>
  </div>;
}

function Exports({ viewer, path }: Pick<Props, "viewer" | "path">) {
  const [size, setSize] = useState<128 | 256 | 512>(256);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function save(format: "views" | "sprites" | "scene" | "sprites_json" | "glb") {
    if (busy) return;
    setBusy(true); setFailed(false);
    try {
      const stem = path.split(/[\\/]/).pop()!.replace(/\.glb$/i, "");
      if (format === "glb") {
        download(new Blob([viewer.editedGlb()], { type: "model/gltf-binary" }), `${stem}-edited.glb`);
        return;
      }
      const kind = format === "sprites_json" ? "sprites" : format;
      const base = `${stem}-${kind}${kind === "scene" ? "" : `-${size}`}`;
      const image = `${base}.png`;
      if (format === "sprites_json") {
        const json = JSON.stringify(spriteMetadata(image, size), null, 2);
        download(new Blob([json], { type: "application/json" }), `${base}.json`);
        return;
      }
      const blob = await (kind === "scene" ? viewer.png(true) : viewer.sheet(kind, size));
      download(blob, image);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="min-w-0 space-y-3">
    <Button size="sm" className="w-full" onClick={() => void save("glb")}>{t("three_d.export_glb")}</Button>
    <p className="text-muted-foreground">{t("three_d.glb_hint")}</p>
    <div className="flex gap-2">
      {(["back", "iso"] as const).map(view => <Button key={view} className="flex-1" variant="outline" size="sm" onClick={() => viewer.view(view)}>{t(`three_d.${view}`)}</Button>)}
    </div>
    <Button size="sm" className="w-full" onClick={() => void save("scene")}>{t("three_d.scene_png")}</Button>
    <label className="grid gap-2 border-t pt-3">{t("three_d.tile")}
      <select className={select} value={size} onChange={e => setSize(Number(e.target.value) as typeof size)}>
        {[128, 256, 512].map(n => <option key={n} value={n}>{n} × {n} px</option>)}
      </select>
    </label>
    <GameImport viewer={viewer} size={size} />
    {(["views", "sprites"] as const).map(kind => <div key={kind} className="space-y-1.5">
      <Button variant="outline" size="sm" className="w-full" onClick={() => void save(kind)}>{t(`three_d.${kind}`)}</Button>
      {kind === "sprites" && <Button variant="outline" size="sm" className="w-full" onClick={() => void save("sprites_json")}>{t("three_d.sprites_json")}</Button>}
      <p className="text-muted-foreground">{kind === "views" ? `${size*5} × ${size}` : `${size*4} × ${size*2}`} · {t(`three_d.${kind}_hint`)}</p>
    </div>)}
    <p>{t("three_d.sheet_hint")}</p>
    {failed && <p role="alert">{t("three_d.export_error")}</p>}
  </fieldset>;
}
