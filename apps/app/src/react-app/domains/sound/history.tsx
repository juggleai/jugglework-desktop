import { useState, useSyncExternalStore, type ReactNode } from "react";
import { AudioLines, History as HistoryIcon, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { chatProject, projects, selectProject, snapshot, subscribe, type Draft, type Editor, type Version } from "./project";

type PickerProps = {
  workspace: string;
  session: string;
  open(card: { id: string; title: string }): void;
  close(): void;
};

export function ProjectPicker({ workspace, session, open, close }: PickerProps) {
  const raw = useSyncExternalStore(subscribe, () => snapshot(workspace), () => null);
  const library = projects(raw);
  const [error, setError] = useState("");

  function choose(id?: string) {
    try {
      const card = id ? selectProject(workspace, session, id) : chatProject.create(workspace, session, "");
      open(card);
      close();
    } catch { setError("无法打开声音项目，请重试。"); }
  }

  return <Dialog open onOpenChange={value => { if (!value) close(); }}>
    <DialogContent data-sound-picker="" className="max-h-[85dvh] grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto p-4 sm:max-w-lg sm:p-6">
      <DialogTitle className="flex items-center gap-2"><AudioLines className="size-5" />声音工作台</DialogTitle>
      <DialogDescription>项目按工作区分组，草稿和版本仅在各自的会话中可见。</DialogDescription>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">新建声音项目</h3>
        <Button type="button" disabled={!library || !workspace || !session} onClick={() => choose()}><Plus />创建并打开</Button>
      </div>
      {(!library || error) && <p role="alert" className="text-destructive">{error || "无法读取本机项目列表。"}</p>}
      <div className="space-y-2 border-t pt-4">
        <h3 className="font-medium">编辑已有项目</h3>
        {library && !library.projects.length && <p className="py-3 text-muted-foreground">这个工作区还没有声音项目。</p>}
        <div className="max-h-[42dvh] space-y-1 overflow-y-auto overscroll-contain p-0.5">
          {library?.projects.map(card => {
            const active = library.sessions[session] === card.id;
            return <button key={card.id} type="button" disabled={!session || !workspace} aria-current={active} onClick={() => choose(card.id)}
              className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-start transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring">
              <span className="grid size-14 shrink-0 place-items-center rounded-lg bg-muted ring-1 ring-inset ring-foreground/5 sm:size-16">
                <AudioLines aria-hidden className="size-6 text-muted-foreground" strokeWidth={1.4} />
              </span>
              <span className="truncate font-medium" title={card.title}>{card.title}</span>
              {active && <span className="shrink-0 rounded-md bg-teal-600/10 px-1.5 py-0.5 text-xs text-teal-700 dark:text-teal-300">当前项目</span>}
            </button>;
          })}
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}

type HistoryProps = {
  store: Editor;
  pair: [number, number] | null;
  onClose: () => void;
  renderAudio: (version: Version) => ReactNode;
};

type Field = keyof Draft;
const labels: Record<Field, string> = {
  mode: "模式", modelKey: "模型", voiceRef: "音色", text: "配音文案", speed: "语速", format: "输出格式",
  language: "语言", description: "声音描述", sampleText: "试听文案", candidateCount: "候选数量",
};
const fields = Object.keys(labels) as Field[];
const modes = { "text-to-speech": "配音", "voice-clone": "音色克隆", "voice-design": "音色设计" };

function display(draft: Draft, field: Field) {
  if (field === "mode") return modes[draft.mode];
  if (field === "speed") return `${draft.speed}×`;
  if (field === "format") return draft.format.toUpperCase() || "默认";
  if (field === "modelKey" && draft.modelKey) return JSON.parse(draft.modelKey).join(" / ");
  if (field === "voiceRef" && draft.voiceRef) {
    const kind = draft.voiceRef.startsWith("preset-") ? "预设音色" : "已保存音色";
    return `${kind} · ${draft.voiceRef.slice(-6)}`;
  }
  return draft[field] === "" ? "未设置" : draft[field];
}

type ComparisonProps = Pick<HistoryProps, "store" | "onClose"> & { versions: Version[]; draft: Draft };

function Comparison({ store, versions, draft, onClose }: ComparisonProps) {
  const [checked, setChecked] = useState<Field[]>([]);
  const [failed, setFailed] = useState(false);
  const [left, right] = versions;
  const changes = right ? fields.filter(key => left.draft[key] !== right.draft[key]) : [];
  const columns = right ? "grid grid-cols-2 gap-3" : "grid grid-cols-1";

  function restore(id: number) {
    try {
      if (checked.length) store.restore(id, checked);
      else store.restore(id);
    } catch { setFailed(true); return; }
    onClose();
  }

  return <>
    <div className="sticky top-0 z-10 space-y-2 border-b bg-popover py-2">
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
        <span>{right ? `共 ${changes.length} 项差异` : "版本详情"} · 勾选字段可单独恢复</span>
        {!!checked.length && <Button type="button" size="xs" variant="ghost" onClick={() => setChecked([])}>清空选择</Button>}
      </div>
      <div className={columns}>
        {versions.map(version => {
          const action = checked.length ? `恢复所选（${checked.length}）` : "恢复整版";
          const unchanged = (checked.length ? checked : fields).every(key => version.draft[key] === draft[key]);
          return <div key={version.id} className="flex flex-wrap items-center justify-between gap-1">
            <span className="font-medium">V{version.id}</span>
            <Button type="button" size="sm" variant="outline" aria-label={`从 V${version.id} ${action}`}
              disabled={unchanged} onClick={() => restore(version.id)}><RotateCcw />{action}</Button>
          </div>;
        })}
      </div>
      {failed && <p role="alert" className="text-xs text-destructive">无法恢复此版本，请重新打开版本历史后再试。</p>}
    </div>
    {[...changes, ...fields.filter(key => !changes.includes(key))].map(field => {
      const different = changes.includes(field);
      return <div key={field} className={different ? "mb-1 rounded-xl bg-teal-600/5 p-2" : "border-t p-2"}>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
          <input type="checkbox" className="accent-primary" checked={checked.includes(field)} onChange={event => {
            const selected = event.currentTarget.checked;
            setChecked(keys => selected ? [...keys, field] : keys.filter(key => key !== field));
          }} />
          {labels[field]}
          {different && <span className="text-teal-700 dark:text-teal-300">有差异</span>}
        </label>
        <div className={columns}>
          {versions.map(version => <div key={version.id} className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
            <span className="sr-only">V{version.id}：</span>{display(version.draft, field)}
          </div>)}
        </div>
      </div>;
    })}
  </>;
}

function VersionBrowser({ store, pair, onClose, renderAudio }: HistoryProps) {
  const { versions, draft } = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [selection, setSelection] = useState(pair);
  if (!versions.length) return <p className="py-6 text-center text-muted-foreground">本会话还没有版本记录。</p>;

  const recent = versions.slice(-2);
  const selected = selection ? selection.map(id => versions.find(v => v.id === id)) : recent;
  const visible = selected.filter(v => v !== undefined);
  const missing = selection && (visible.length !== 2 || visible[0] === visible[1]);

  function choose(id: number, side: number) {
    // Picking the opposite column swaps the versions instead of comparing one to itself.
    const other = selected[1 - side];
    const next = other && other.id !== id ? other : [...visible, ...recent].find(v => v.id !== id);
    if (next) setSelection(side === 0 ? [id, next.id] : [next.id, id]);
  }

  return <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-4 border-t pt-3 md:grid-cols-[13rem_minmax(0,1fr)] md:grid-rows-1">
    <div className="max-h-[20dvh] space-y-1 overflow-y-auto overscroll-contain pe-1 md:max-h-none md:border-e md:pe-3">
      {versions.slice().reverse().map(version => <div key={version.id}
        className={selected.includes(version) ? "space-y-1 rounded-xl bg-muted p-2" : "space-y-1 rounded-xl p-2 hover:bg-muted/40"}>
        <div className="truncate font-medium">V{version.id} · {version.label}</div>
        <div className="text-xs text-muted-foreground">{new Date(version.createdAt).toLocaleString("zh-CN")}</div>
        {versions.length > 1 && <div className="flex gap-1 pt-1">
          {["左侧", "右侧"].map((name, side) => {
            const active = selected[side] === version;
            return <Button key={name} type="button" size="xs" variant={active ? "default" : "outline"}
              aria-label={`将 V${version.id} 设为${name}版本`} aria-pressed={active} onClick={() => choose(version.id, side)}>{name}</Button>;
          })}
        </div>}
      </div>)}
    </div>
    {missing ? <div className="space-y-3 overflow-y-auto py-2">
      <p role="alert" className="text-muted-foreground">无法对比指定版本，请选择两个不同的已有版本。</p>
      <Button type="button" variant="outline" onClick={() => setSelection(null)}>查看最近版本</Button>
    </div> : <div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain pe-1">
      <div className="grid gap-3 pb-2 sm:grid-flow-col sm:auto-cols-fr">
        {visible.map(version => <div className="min-w-0 space-y-2" key={version.id}>{renderAudio(version)}</div>)}
      </div>
      <Comparison key={visible.map(v => v.id).join(":")} versions={visible} store={store} draft={draft} onClose={onClose} />
    </div>}
  </div>;
}

export function History(props: HistoryProps) {
  return <Dialog open onOpenChange={value => { if (!value) props.onClose(); }}>
    <DialogContent data-sound-history="" className="max-h-[85dvh] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-4 p-4 sm:max-w-4xl sm:p-6">
      <div className="space-y-2 pe-6">
        <DialogTitle className="flex items-center gap-2"><HistoryIcon className="size-5" />版本历史</DialogTitle>
        <DialogDescription>选择左右两个版本，对比文案、参数和已有音频。恢复只更新当前草稿，版本快照不含参考录音。</DialogDescription>
      </div>
      <VersionBrowser key={props.pair?.join(":") ?? "recent"} {...props} />
    </DialogContent>
  </Dialog>;
}
