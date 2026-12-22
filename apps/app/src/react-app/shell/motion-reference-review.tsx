/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { JuggleWorkServerError, type JuggleWorkServerClient, type MotionReferenceJob } from "@/app/lib/jugglework-server";
import type { MotionReferenceSelection } from "@/app/lib/local-workspace-create";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type MotionReferenceClient = Pick<JuggleWorkServerClient,
  "motionReferenceCreate" | "motionReferenceList" | "motionReferenceGet" | "motionReferenceCancel" |
  "motionReferenceSaveCuts" | "motionReferenceMedia">;

const FPS = 30;
const POLL_MS = 1500;
const states: Record<MotionReferenceJob["state"], string> = {
  ingesting: "正在导入", analyzing: "正在分析", review: "待校正", failed: "失败", cancelled: "已取消",
};
const pending = (job: MotionReferenceJob) => job.state === "ingesting" || job.state === "analyzing";
const canCancel = (job: MotionReferenceJob) => pending(job) || job.state === "review";
const message = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;
const normalizeCuts = (cuts: number[], total: number) =>
  [...new Set(cuts.filter(cut => Number.isInteger(cut) && cut > 0 && cut < total))].sort((a, b) => a - b);
type Draft = { revision: number; cuts: number[]; undo: number[][] };

export function MotionReferenceReview({ client, busy, onContinue }: {
  client: MotionReferenceClient;
  busy: boolean;
  onContinue: (reference: MotionReferenceSelection) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [jobs, setJobs] = useState<MotionReferenceJob[]>([]);
  const [id, setId] = useState<string>();
  const [detail, setDetail] = useState<MotionReferenceJob>();
  const [confirmed, setConfirmed] = useState<MotionReferenceSelection>();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [refresh, setRefresh] = useState(0);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [actionError, setActionError] = useState("");
  const [action, setAction] = useState<"import" | "cancel" | "save">();
  const mutation = useRef<AbortController | null>(null);
  useEffect(() => () => mutation.current?.abort(), []);

  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const { jobs } = await client.motionReferenceList(request.signal);
        if (request.signal.aborted) return;
        setJobs(previous => jobs.map(job => previous.find(item => item.id === job.id && item.revision > job.revision) ?? job));
        setListError("");
        if (jobs.some(pending)) timer = setTimeout(read, POLL_MS);
      } catch (error) {
        if (!request.signal.aborted) setListError(message(error, "无法读取参考任务。"));
      } finally {
        if (!request.signal.aborted) setLoadingList(false);
      }
    }
    void read();
    return () => { request.abort(); clearTimeout(timer); };
  }, [client, refresh]);

  useEffect(() => {
    if (!id || action) return;
    const selectedId = id;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await client.motionReferenceGet(selectedId, request.signal);
        if (request.signal.aborted) return;
        setDetail(next);
        setJobs(previous => previous.some(job => job.id === next.id)
          ? previous.map(job => job.id === next.id ? next : job) : [next, ...previous]);
        setDetailError("");
        if (pending(next)) timer = setTimeout(read, POLL_MS);
      } catch (error) {
        if (request.signal.aborted) return;
        setDetailError(message(error, "无法读取参考任务状态。"));
        if (!(error instanceof JuggleWorkServerError && error.status >= 400 && error.status < 500)) {
          timer = setTimeout(read, POLL_MS);
        }
      }
    }
    void read();
    return () => { request.abort(); clearTimeout(timer); };
  }, [id, action, refresh, client]);

  const job = detail?.id === id ? detail : undefined;
  const locked = busy || !!action;
  const total = job?.totalFrames ?? 0;
  const draft = job ? drafts[job.id] : undefined;
  const cuts = draft?.cuts ?? normalizeCuts(job?.cuts ?? [], total);
  const staleDraft = !!draft && draft.revision !== job?.revision;

  function select(nextId: string) {
    if (nextId !== id) { setDetail(undefined); setDetailError(""); }
    setActionError("");
    setId(nextId);
  }

  async function run(kind: NonNullable<typeof action>, task: (signal: AbortSignal) => Promise<void>) {
    if (busy || mutation.current) return;
    const request = new AbortController();
    mutation.current = request;
    setAction(kind);
    setActionError("");
    try { await task(request.signal); }
    catch (error) {
      if (!request.signal.aborted) setActionError(message(error, "操作失败，请重试。"));
    } finally {
      if (mutation.current === request) mutation.current = null;
      if (!request.signal.aborted) setAction(undefined);
    }
  }

  function importSource() {
    let input: File | { url: string };
    if (file) {
      if (!/\.mp4$/i.test(file.name) || !file.size) { setActionError("请选择非空的 MP4 文件。"); return; }
      input = file;
    } else {
      try {
        const parsed = new URL(url.trim());
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error();
        input = { url: url.trim() };
      } catch { setActionError("请输入有效的 HTTPS 视频直链。"); return; }
    }
    void run("import", async signal => {
      const created = await client.motionReferenceCreate(input, signal);
      if (signal.aborted) return;
      select(created.id);
      clearFile();
      setUrl("");
      setRefresh(value => value + 1);
    });
  }

  function clearFile() {
    setFile(null);
    if (fileInput.current) fileInput.current.value = "";
  }

  function updateDraft(next: Draft) {
    if (job) setDrafts(previous => ({ ...previous, [job.id]: next }));
  }

  function save() {
    if (job?.state !== "review" || locked || staleDraft || detailError) return;
    if (confirmed?.id === job.id && confirmed.revision === job.revision &&
        cuts.length === (job.cuts?.length ?? 0) && cuts.every((cut, index) => cut === job.cuts?.[index])) {
      onContinue(confirmed);
      return;
    }
    void run("save", async signal => {
      const saved = await client.motionReferenceSaveCuts(job.id, { revision: job.revision, cuts }, signal);
      if (signal.aborted) return;
      if (saved.id !== job.id || saved.state !== "review") throw new Error("服务端未确认切点，请刷新任务后重试。");
      setDetail(saved);
      if (draft) updateDraft({ ...draft, revision: saved.revision, cuts: saved.cuts ?? cuts });
      const reference = { id: saved.id, revision: saved.revision };
      setConfirmed(reference);
      onContinue(reference);
    });
  }

  return <section className="space-y-3 rounded-xl border border-dls-border p-4">
    <h2 className="font-semibold">从参考视频开始</h2>
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); importSource(); }}>
      <label className="grid min-w-0 gap-1">本地 MP4
        <input ref={fileInput} type="file" accept=".mp4,video/mp4" disabled={locked}
          onChange={event => { const next = event.target.files?.[0] ?? null; setFile(next); if (next) setUrl(""); }} />
        {file && <span className="break-all text-xs text-dls-secondary">{file.name}</span>}
      </label>
      <label className="grid min-w-0 flex-1 gap-1">HTTPS 视频直链
        <input type="text" inputMode="url" value={url} disabled={locked} placeholder="https://…/video.mp4"
          className="rounded-lg border border-dls-border bg-transparent px-3 py-2"
          onChange={event => { setUrl(event.target.value); clearFile(); }} />
      </label>
      <Button type="submit" disabled={locked || (!file && !url.trim())}>开始分析</Button>
    </form>
    {action === "import" && <Button variant="outline" onClick={() => {
      mutation.current?.abort();
      mutation.current = null;
      setAction(undefined);
      setRefresh(value => value + 1);
    }}>停止提交</Button>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">参考任务</h3>
      <Button variant="outline" disabled={locked} onClick={() => { setActionError(""); setRefresh(value => value + 1); }}>刷新任务</Button>
    </div>
    {!jobs.length && !listError && <p className="text-dls-secondary">{loadingList ? "正在读取参考任务…" : "暂无参考任务"}</p>}
    {!!jobs.length && <ul className="max-h-40 space-y-1 overflow-y-auto">
      {jobs.map(item => <li key={item.id}>
        <button type="button" disabled={locked} aria-pressed={id === item.id} onClick={() => select(item.id)}
          className="w-full break-all rounded-lg px-3 py-2 text-left hover:bg-dls-hover aria-pressed:bg-dls-hover">
          {item.id} · {states[item.id === job?.id ? job.state : item.state]}
        </button>
      </li>)}
    </ul>}
    {action && <p role="status">{{ import: "正在提交参考视频…", cancel: "正在取消任务…", save: "正在提交切点…" }[action]}</p>}
    {id && !job && !detailError && <p role="status">正在读取任务状态…</p>}
    {job && <div className="flex flex-wrap items-center gap-3">
      <p role="status">{states[job.state]}{job.error ? `：${job.error}` : ""}</p>
      {job.state === "failed" && <p>如果直链无法打开，请改用本地 MP4。</p>}
      {canCancel(job) && !detailError && <Button variant="outline" disabled={locked}
        onClick={() => void run("cancel", async signal => {
          await client.motionReferenceCancel(job.id, signal);
          if (signal.aborted) return;
          setDetail(undefined);
          setId(undefined);
          setRefresh(value => value + 1);
        })}>取消任务</Button>}
    </div>}
    {job?.state === "review" && (total > 0 ? <>
      <CutEditor key={job.id} client={client} job={job} cuts={cuts} total={total} disabled={locked}
        canUndo={!!draft?.undo.length} onUndo={() => {
          if (draft?.undo.length) updateDraft({ ...draft, cuts: normalizeCuts(draft.undo.at(-1)!, total), undo: draft.undo.slice(0, -1) });
        }} onEdit={next => updateDraft({ revision: draft?.revision ?? job.revision, cuts: next, undo: [...(draft?.undo ?? []), cuts] })} />
      {staleDraft && <div className="flex flex-wrap items-center gap-2">
        <p role="alert">服务端切点版本已更新；你的草稿仍保留。</p>
        <Button variant="outline" disabled={locked || !!detailError} onClick={() => {
          if (draft) updateDraft({ ...draft, revision: job.revision, cuts: normalizeCuts(draft.cuts, total) });
        }}>保留草稿并采用新版本</Button>
      </div>}
      <Button disabled={locked || staleDraft || !!detailError} onClick={save}>确认切点并继续创建</Button>
    </> : <p role="alert">任务未返回可校正的帧数，请刷新任务。</p>)}
    {[listError, detailError, actionError].filter(Boolean).map((error, index) =>
      <p key={index} role="alert" className="break-all text-destructive">{error}</p>)}
  </section>;
}

function useReferenceMedia(client: MotionReferenceClient, id: string, name: string) {
  const [result, setResult] = useState<{ name: string; url?: string; error?: true }>();
  useEffect(() => {
    const request = new AbortController();
    let url: string | undefined;
    void client.motionReferenceMedia(id, name, request.signal).then(blob => {
      if (request.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setResult({ name, url });
    }).catch(() => { if (!request.signal.aborted) setResult({ name, error: true }); });
    return () => { request.abort(); if (url) URL.revokeObjectURL(url); };
  }, [client, id, name]);
  return result?.name === name ? result : undefined;
}

function Thumbnail({ client, id, name, index }: { client: MotionReferenceClient; id: string; name: string; index: number }) {
  const media = useReferenceMedia(client, id, name);
  return <li className="w-24 shrink-0 text-xs">
    {media?.url ? <img src={media.url} alt={`参考缩略图 ${index + 1}`} className="aspect-video w-full rounded object-contain" />
      : <span>{media?.error ? "缩略图加载失败" : "加载缩略图…"}</span>}
  </li>;
}

function CutEditor({ client, job, cuts, total, disabled, canUndo, onEdit, onUndo }: {
  client: MotionReferenceClient; job: MotionReferenceJob; cuts: number[]; total: number; disabled: boolean;
  canUndo: boolean; onEdit: (cuts: number[]) => void; onUndo: () => void;
}) {
  const source = useReferenceMedia(client, job.id, "source");
  const video = useRef<HTMLVideoElement>(null);
  const [frame, setFrame] = useState(0);
  const [videoError, setVideoError] = useState(false);
  const clamp = (value: number) => Math.max(0, Math.min(total - 1, value));
  function seek(value: number) {
    const next = clamp(value);
    setFrame(next);
    if (video.current) { video.current.pause(); video.current.currentTime = next / FPS; }
  }
  return <div className="space-y-3">
    <p>{job.aspectRatio && `${job.aspectRatio} · `}{total} 帧 · {FPS} fps</p>
    {source?.url && <video key={source.url} ref={video} src={source.url} controls playsInline preload="metadata"
      aria-label="参考原片" className="max-h-72 w-full rounded-lg bg-black"
      onError={() => setVideoError(true)} onLoadedMetadata={() => { setVideoError(false); if (video.current) video.current.currentTime = clamp(frame) / FPS; }}
      onTimeUpdate={event => setFrame(clamp(Math.floor(event.currentTarget.currentTime * FPS + 1e-4)))} />}
    {!source && <p role="status">正在加载参考原片…</p>}
    {(source?.error || videoError) && <p role="alert">无法播放参考原片。</p>}
    {!!job.thumbnails?.length && <div className="space-y-1">
      <p className="text-xs text-dls-secondary">自动分析缩略图</p>
      <ul aria-label="参考缩略图" className="flex gap-2 overflow-x-auto">
        {job.thumbnails.map((name, index) => <Thumbnail key={`${index}:${name}`} client={client} id={job.id} name={name} index={index} />)}
      </ul>
    </div>}
    <label className="flex items-center gap-2">定位到帧
      <input type="range" min={0} max={total - 1} step={1} value={clamp(frame)} disabled={disabled}
        onChange={event => seek(Number(event.target.value))} className="min-w-0 flex-1" />
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <span>第 {clamp(frame)} 帧（{(clamp(frame) / FPS).toFixed(3)} 秒）</span>
      <Button variant="outline" disabled={disabled || frame <= 0} onClick={() => seek(frame - 1)}>上一帧</Button>
      <Button variant="outline" disabled={disabled || frame >= total - 1} onClick={() => seek(frame + 1)}>下一帧</Button>
      <Button variant="outline" disabled={disabled || frame <= 0 || frame >= total || cuts.includes(frame)}
        onClick={() => onEdit(normalizeCuts([...cuts, frame], total))}>添加切点</Button>
      <Button variant="outline" disabled={disabled || !canUndo} onClick={onUndo}>撤销</Button>
    </div>
    <p>切点（{cuts.length}）</p>
    {!!cuts.length && <ul className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
      {cuts.map(cut => <li key={cut} className="flex items-center gap-1 rounded-lg border border-dls-border px-2">
        <Button variant="ghost" disabled={disabled} onClick={() => seek(cut)}>第 {cut} 帧</Button>
        <Button variant="ghost" disabled={disabled} aria-label={`删除第 ${cut} 帧切点`}
          onClick={() => onEdit(cuts.filter(value => value !== cut))}>删除</Button>
      </li>)}
    </ul>}
  </div>;
}

export function MotionReferenceCreateDialog({ busy, error, onPick, onClose, onCreate }: {
  busy: boolean; error: string | null; onPick: () => Promise<string | null>; onClose: () => void; onCreate: (folder: string) => void;
}) {
  const [folder, setFolder] = useState("");
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState("");
  async function pick() {
    setPicking(true);
    setPickError("");
    try { const next = await onPick(); if (next) setFolder(next); }
    catch { setPickError("无法选择目录，请重试。"); }
    finally { setPicking(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy && !picking) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>从参考视频创建工程</DialogTitle>
        <DialogDescription>按已确认的切点创建分镜，不会复制参考视频或原声。</DialogDescription>
      </DialogHeader>
      <fieldset disabled={busy || picking} className="grid min-w-0 gap-3 text-sm">
        <div className="flex items-center gap-3">
          <Button variant="outline" onClick={pick}>选择空目录</Button>
          <span className="truncate text-dls-secondary" title={folder}>{folder || "尚未选择"}</span>
        </div>
        <Button disabled={!folder || busy || picking} onClick={() => { if (folder && !busy && !picking) onCreate(folder); }}>创建视频工程</Button>
        {(pickError || error) && <p role="alert" className="break-all text-destructive">{pickError || error}</p>}
      </fieldset>
    </DialogContent>
  </Dialog>;
}
