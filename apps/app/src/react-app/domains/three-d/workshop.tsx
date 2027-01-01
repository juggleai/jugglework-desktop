import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Box, Folder, Image as ImageIcon, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { JuggleWorkServerError } from "@/app/lib/jugglework-server";
import type { ModelMedia, ThreeDJob, ThreeDMode } from "./media";
import { Button } from "@/components/ui/button";
import { cn, formatFileSize } from "@/lib/utils";
import { t } from "./messages";
import { useWorkspaceDir } from "../session/files/use-workspace-tree";
import { ThreeDPreview, type ModelInfo } from "./preview";
import { Editor } from "./editor";
import { ChatScope, useEditorProject } from "./use-project";
import { registerPrompt } from "./chat-project";
import { currentChatImage, encodeChatImage, ReferenceImage, useChatImage } from "./chat-image";
import { draftScope, workspaceGlb } from "./model-cache";
import { promptLimit } from "./project-library";
import type { Viewer } from "./viewer";

export type WorkshopProps = {
  client: { model3d: ModelMedia };
  tree: Parameters<typeof useWorkspaceDir>[0];
  workspaceId: string; workspaceRoot: string; sessionId: string; activePath?: string;
};

const imageFile = /\.(png|jpe?g|webp)$/i;
const safePath = (value: string) => !/[\\:\u0000-\u001f]/.test(value) && value.split("/").every(part => part && !part.startsWith("."));
const pending = (job: ThreeDJob) => ["submitting", "queued", "running", "downloading"].includes(job.status);
const statusLabel = (job: ThreeDJob) => job.error?.code === "3d_not_approved" ? t("three_d.declined") : t(`three_d.${job.status}`);
const field = "w-full rounded-lg border bg-background p-2 text-sm outline-none focus:ring-2 focus:ring-teal-500/50";

function ImagePicker({ tree, workspaceRoot, path, change }: Pick<WorkshopProps, "tree" | "workspaceRoot"> & {
  path: string; change: (path: string) => void;
}) {
  const [dir, setDir] = useState("");
  const listing = useWorkspaceDir(tree, workspaceRoot, dir, Boolean(tree));
  const entries = listing.data?.entries.filter(item => safePath(item.path) && (item.type === "directory" || imageFile.test(item.name)));
  return <div className="space-y-2">
    <input className={field} value={path} maxLength={1024} placeholder="artifacts/model.png" aria-label={t("three_d.source")}
      onChange={event => change(event.target.value)} />
    {tree && <div className="max-h-40 overflow-y-auto rounded-lg border p-1">
      <button type="button" className="flex w-full items-center gap-2 p-1 text-muted-foreground" disabled={!dir}
        onClick={() => setDir(dir.split("/").slice(0, -1).join("/"))}><ArrowUp className="size-4" /><span className="truncate">/{dir}</span></button>
      {entries?.map(item => <button type="button" key={item.path} title={item.path} aria-pressed={item.path === path}
        className="flex w-full items-center gap-2 rounded-md p-1 hover:bg-muted aria-pressed:bg-accent"
        onClick={() => item.type === "directory" ? setDir(item.path) : change(item.path)}>
        {item.type === "directory" ? <Folder className="size-4" /> : <ImageIcon className="size-4" />}<span className="truncate">{item.name}</span>
      </button>)}
      {listing.isError ? <button type="button" onClick={() => void listing.refetch()}>{t("common.retry")}</button>
        : listing.isPending ? t("common.loading") : !entries?.length ? t("three_d.no_results") : null}
    </div>}
    <p className="text-muted-foreground">{t("three_d.image_limits")}</p>
  </div>;
}

type Choice = { id: string } | { path: string };

export default function Workshop({ client, workspaceId, workspaceRoot, sessionId, tree, activePath = "", projectScope, initialPrompt, restoredPath, onOpened }: WorkshopProps & {
  projectScope?: string; initialPrompt?: string; restoredPath?: string; onOpened?: (workspaceId: string, path: string) => void;
}) {
  const cache = useQueryClient();
  const chatScope = useContext(ChatScope);
  const image = useChatImage();
  // The active file and job history belong to the session, not the new chat project.
  const initialFile = initialPrompt || image ? "" : activePath;
  const [mode, setMode] = useState<ThreeDMode>(image || imageFile.test(initialFile) ? "image-to-3d" : "text-to-3d");
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [source, setSource] = useState(imageFile.test(initialFile) ? initialFile : "");
  const [modelKey, setModelKey] = useState("");
  const [restore] = useState(() => projectScope && workspaceGlb(restoredPath) ? restoredPath : undefined);
  const [choice, choose] = useState<Choice | null>(!restore && /\.glb$/i.test(initialFile) ? { path: initialFile } : null);
  const [library, setLibrary] = useState(false);
  const [info, setInfo] = useState<ModelInfo>();
  const [editing, setEditing] = useState(false);
  useLayoutEffect(() => {
    if (chatScope) return registerPrompt(chatScope, { text: prompt, update(value) {
      if (mode !== "text-to-3d") { setMode("text-to-3d"); setModelKey(""); }
      setEditing(false); setPrompt(value);
    } });
  }, [chatScope, prompt, mode]);
  const [stage, setStage] = useState<{ path: string; viewer: Viewer }>();
  const [thumbs, setThumbs] = useState<Map<string, string>>(() => new Map());
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  // Follow the new task separately: only a usable result may replace the open GLB.
  const [following, follow] = useState<{ job: ThreeDJob & { createdAt: number }; ticket: number }>();
  const revision = useRef(0);
  const valid = (ticket: number) => ticket === revision.current && currentChatImage(chatScope) === image;
  useLayoutEffect(() => {
    follow(undefined);
    setNotice("");
    if (image) {
      setMode("image-to-3d"); setEditing(false); setSource(""); setModelKey("");
    }
    return () => { revision.current++; };
  }, [image, chatScope, workspaceId, sessionId]);
  const text = mode === "text-to-3d";
  const models = useQuery({ queryKey: ["3d-models", workspaceId, mode], retry: false, gcTime: 0,
    queryFn: () => client.model3d.models(mode), refetchOnWindowFocus: false });
  const options = models.data?.models ?? [];
  const selected = modelKey ? options.find(m => JSON.stringify(m.ref) === modelKey)
    : options.find(m => m.ref.modelID.endsWith("-flash")) ?? options[0];
  const key = ["3d-history", workspaceId, sessionId];
  const history = useQuery({ queryKey: key, queryFn: () => client.model3d.jobs(),
    retry: false, gcTime: 0, refetchInterval: q => !q.state.error && (q.state.data?.items.some(pending) ||
      (following && pending(following.job) && !q.state.data?.items.some(job => job.id === following.job.id))) ? 5000 : false });
  const items = history.data?.items ?? [];
  const submitted = following?.job;
  const found = submitted && items.find(job => job.id === submitted.id);
  const jobs = submitted && !found ? [submitted, ...items] : items;
  const tracked = found ?? submitted;
  const candidate = tracked?.status === "completed" ? tracked.artifact?.path : undefined;
  useLayoutEffect(() => {
    if (!tracked || pending(tracked) || candidate) return;
    setNotice(tracked.status === "submission_unknown" ? t("three_d.uncertain") : statusLabel(tracked));
    follow(undefined);
  }, [tracked, candidate]);
  // A cached string isn't permission to preview a file. Match it against the
  // active file or this workspace's authorized history/library first.
  const restoring = !choice && !!restore;
  const allowed = models.isSuccess && history.isSuccess;
  const lookup = restoring && allowed && restore !== activePath && !jobs.some(job => job.artifact?.path === restore);
  const assets = useQuery({ queryKey: ["three-d-assets", workspaceId], queryFn: () => client.model3d.assets(),
    enabled: library || lookup, retry: false });
  const missing = lookup && (!assets.isSuccess || !assets.data.items.some(item => item.path === restore));
  const restored = restoring && allowed && !missing ? restore : undefined;
  const selection = choice ?? (restored ? { path: restored } : null);
  const previous = selection ? "id" in selection ? jobs.find(j => j.id === selection.id) : jobs.find(j => j.artifact?.path === selection.path)
    : restoring || initialPrompt || chatScope ? undefined : jobs[0];
  const previousPath = selection && "path" in selection ? selection.path : previous?.artifact?.path;
  const path = candidate ?? previousPath;
  const current = candidate || !previousPath ? tracked ?? previous : previous;
  const setViewer = useCallback((viewer?: Viewer) => setStage(viewer && path ? { path, viewer } : undefined), [path]);
  const viewer = stage && stage.path === path ? stage.viewer : undefined;
  const project = useEditorProject(viewer, draftScope(projectScope, JSON.stringify([workspaceId, path])), projectScope);
  const showEditor = editing && !!path && !!viewer && !!project;
  const asset = path ? assets.data?.items.find(item => item.path === path) : undefined;
  const mutationKey = ["3d-submit", workspaceId, sessionId];
  const busy = useIsMutating({ mutationKey }) > 0;
  const submitting = jobs.some(j => j.status === "submitting");
  const ready = !busy && !submitting && !models.isError && history.isSuccess && Boolean(selected) &&
    (text ? Boolean(prompt.trim()) : !!image || (imageFile.test(source) && safePath(source)));
  const submit = useMutation({
    mutationKey, retry: false, networkMode: "always", gcTime: 0,
    mutationFn: async (ticket: number) => {
      if (!selected || !valid(ticket)) return;
      const common = { sessionId, model: selected.ref, clientRequestId: crypto.randomUUID() };
      if (!text && image) {
        const sourceImage = await encodeChatImage(image.file).catch(() => undefined);
        if (!valid(ticket)) return;
        if (!sourceImage) { setNotice(t("three_d.chat_image_error")); return; }
        return client.model3d.generate({ ...common, mode: "image-to-3d", sourceImage });
      }
      return client.model3d.generate(text ? { ...common, mode: "text-to-3d", prompt: prompt.trim() }
        : { ...common, mode: "image-to-3d", sourceImagePath: source });
    },
    onSuccess(result, ticket) {
      if (!result || !valid(ticket)) return;
      if (!result.ok) { setNotice(t(result.error === "3d_not_approved" ? "three_d.declined" : "three_d.setup")); return; }
      const job = result.job;
      if (job.status === "failed" || job.status === "submission_unknown") {
        setNotice(job.status === "failed" ? statusLabel(job) : t("three_d.uncertain")); return;
      }
      const entry = { ...job, createdAt: Date.now() };
      cache.setQueryData<Awaited<ReturnType<ModelMedia["jobs"]>>>(key, old => ({
        items: [entry, ...(old?.items.filter(item => item.id !== job.id) ?? [])].slice(0, 50),
      }));
      setLibrary(false);
      if (chatScope) follow({ job: entry, ticket });
      else choose({ id: job.id });
    },
    onError(error, ticket) {
      if (!valid(ticket)) return;
      setNotice(error instanceof JuggleWorkServerError && error.status < 500
        ? error.code === "3d_not_approved" ? t("three_d.declined")
          : error.code === "invalid_3d_image" ? t(image && !text ? "three_d.chat_image_error" : "three_d.image_limits") : t("three_d.rejected")
        : t("three_d.uncertain"));
    },
    onSettled(_, __, ticket) {
      lock.current = false;
      if (valid(ticket)) void cache.invalidateQueries({ queryKey: key });
    },
  });
  const refresh = () => { void history.refetch(); void models.refetch(); if (library || lookup) void assets.refetch(); };
  const details = info?.path === path ? info : undefined;
  const credits = current?.credits ?? asset?.credits;
  const createdAt = current?.createdAt ?? asset?.createdAt;
  const failed = history.isError || models.isError || (library && assets.isError);
  if ([history.error, models.error].some(error => error instanceof JuggleWorkServerError && error.status === 403)) {
    return <p role="alert" className="m-auto">{t("three_d.rejected")}</p>;
  }
  if (history.isPending || (models.isPending && !history.data)) return <p role="status" className="m-auto">{t("common.loading")}</p>;
  return <div data-workshop="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto text-xs">
    {missing && (assets.isPending ? <p role="status">{t("three_d.cache_loading")}</p> : <p role="alert">{t("three_d.cache_error")}</p>)}
    <div className="grid min-h-[390px] min-w-0 flex-1 grid-cols-1 @[700px]:grid-cols-[16rem_minmax(0,1fr)] @[1160px]:grid-cols-[18rem_minmax(0,1fr)_14rem] @max-[700px]:flex-none">
      <div className="flex min-h-0 min-w-0 flex-col border-e @max-[700px]:border-b">
        {path && viewer && <div className="flex shrink-0 border-b px-3">
          {([false, true] as const).map(edit => <button key={String(edit)} type="button" aria-pressed={editing === edit}
            className="flex-1 border-b-2 border-transparent py-3 font-semibold aria-pressed:border-teal-600 aria-pressed:text-teal-600 dark:aria-pressed:text-teal-400"
            onClick={() => setEditing(edit)}>{t(edit ? "three_d.edit" : "three_d.create")}</button>)}
        </div>}
        {showEditor && <Editor key={path} path={path} viewer={viewer} {...project} />}
      <fieldset disabled={busy && (text || !image)} className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4", showEditor && "hidden")}>
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
          {(["text-to-3d", "image-to-3d"] as const).map(value => <button key={value} type="button" disabled={busy} aria-pressed={mode === value}
            className="rounded-lg py-2 font-medium aria-pressed:bg-background aria-pressed:shadow-sm"
            onClick={() => { setMode(value); setModelKey(""); }}>{t(value === "text-to-3d" ? "providers.custom_3d_t2d" : "providers.custom_3d_i2d")}</button>)}
        </div>
        {text ? <label className="grid gap-2">{t("three_d.prompt")}
          <textarea className={cn(field, "min-h-28 resize-y")} value={prompt} maxLength={promptLimit} onChange={e => setPrompt(e.target.value)} placeholder={t("three_d.example")} />
          <span className="text-end tabular-nums text-muted-foreground">{prompt.length} / {promptLimit}</span>
        </label> : image ? <ReferenceImage image={image} /> : <ImagePicker tree={tree} workspaceRoot={workspaceRoot} path={source} change={setSource} />}
        <label className="grid min-w-0 grid-cols-1 gap-2">{t("three_d.engine")}
          <select className={cn(field, "min-w-0 truncate")} disabled={busy} value={selected ? JSON.stringify(selected.ref) : ""} onChange={e => setModelKey(e.target.value)}>
            {!selected && <option value="" disabled>{models.isPending ? t("common.loading") : t("three_d.choose")}</option>}
            {options.map(({ ref }) => <option key={JSON.stringify(ref)} value={JSON.stringify(ref)}>{ref.modelID} · {ref.providerID}</option>)}
          </select>
        </label>
        {!selected && models.isSuccess && !options.length && <p role="status">{t("three_d.setup")}</p>}
        <p className="text-muted-foreground">{t("three_d.preset")}</p>
        <div className="mt-auto space-y-3">
          {selected && <div className="flex items-center justify-between">{t("three_d.cost")}<b className="text-base tabular-nums">¥{selected.estimatedCny.toFixed(2)}</b></div>}
          <Button className="w-full bg-teal-700 text-white hover:bg-teal-800" type="button" disabled={!ready} onClick={() => {
            if (!ready || lock.current || currentChatImage(chatScope) !== image) return;
            lock.current = true; setNotice(""); follow(undefined); submit.mutate(++revision.current);
          }}>{busy ? <Loader2 className="animate-spin" /> : <Sparkles />}{busy ? t("three_d.submitting") : t("three_d.generate")}</Button>
          <p className="leading-5 text-muted-foreground">{t("three_d.billing")}</p>
          {notice && <p role="alert" className="text-amber-700 dark:text-amber-300">{notice}</p>}
        </div>
      </fieldset>
      </div>
      <div className="flex min-h-0 min-w-0 flex-col @max-[700px]:h-[min(60dvh,28rem)] @max-[700px]:min-h-80">
        {tracked && previousPath && <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2" role="status">
          {pending(tracked) && <Loader2 className="size-4 animate-spin" />}{statusLabel(tracked)}
          {candidate && <button type="button" className="ms-auto underline" onClick={() => { revision.current++; follow(undefined); }}>{t("three_d.previous_model")}</button>}
        </div>}
        {path ? <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-muted-foreground @[1160px]:hidden">
            <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={path}>{path.split("/").pop()}</span>
            <span>{current?.model.modelID ?? asset?.modelID}</span>
            {details && <span>{t("three_d.materials", { count: details.materials })}</span>}
            {credits !== undefined && <span>{t("three_d.credits", { count: credits })}</span>}
          </div>
          <div className="min-h-0 flex-1"><ThreeDPreview key={path} client={client} workspaceId={workspaceId} path={path} onViewer={setViewer} onInfo={value => {
          if (candidate && (!following || !valid(following.ticket))) return;
          setInfo(value);
          if (candidate) follow(undefined);
          if (candidate || restoring) choose({ path: value.path });
          onOpened?.(workspaceId, value.path);
          if (value.thumbnail) setThumbs(old => new Map([...old, [path, value.thumbnail!] as const].slice(-50)));
        }} /></div></> : <div className="grid flex-1 place-items-center bg-muted/30 p-8 text-center">
          <div className="max-w-sm space-y-3" role="status">
            {current && pending(current) ? <Loader2 className="mx-auto size-9 animate-spin text-teal-600" /> : <Box className="mx-auto size-12 text-teal-600" strokeWidth={1.25} />}
            <h3 className="text-base font-medium">{current ? statusLabel(current) : t("three_d.start")}</h3>
            <p className="text-muted-foreground">{current?.status === "submission_unknown" ? t("three_d.uncertain") : current?.error?.message ?? (current ? t("three_d.billing") : t("three_d.start_hint"))}</p>
          </div>
        </div>}
      </div>
      <aside className="hidden space-y-5 overflow-auto border-s p-4 @[1160px]:block">
        <h3 className="text-sm font-semibold">{t("three_d.details")}</h3>
        <p className="break-all leading-5 text-muted-foreground">{path ?? current?.id ?? "—"}</p>
        <p>{current?.model.modelID ?? asset?.modelID}{createdAt && <time className="mt-1 block text-muted-foreground">{new Date(createdAt).toLocaleString()}</time>}</p>
        {credits !== undefined && <p>{t("three_d.credits", { count: credits })}</p>}
        {details && <div className="space-y-2 border-t pt-4"><p>{t("three_d.triangles", { count: details.triangles.toLocaleString() })}</p>
          <p>{t("three_d.materials", { count: details.materials })}</p></div>}
      </aside>
    </div>
    <section className="min-w-0 shrink-0 border-t px-4 pb-3">
      <div className="flex flex-wrap items-center gap-3 py-2">
        <button type="button" className="font-semibold aria-pressed:text-teal-600" aria-pressed={!library} onClick={() => setLibrary(false)}>{t("three_d.history")}</button>
        <button type="button" className="font-semibold aria-pressed:text-teal-600" aria-pressed={library} onClick={() => setLibrary(true)}>{t("three_d.assets")}</button>
        {failed && <span role="alert">{t("three_d.list_error")}</span>}
        <Button className="ms-auto" size="icon-sm" variant="ghost" onClick={refresh} aria-label={t("common.refresh")}><RefreshCw /></Button>
      </div>
      <div className="flex min-h-20 gap-2 overflow-x-auto">
        {(library ? assets.data?.items ?? [] : jobs).map(item => {
          const job = "id" in item ? item : undefined;
          const file = "path" in item ? item.path : item.artifact?.path;
          const thumb = file && thumbs.get(file);
          return <button key={job?.id ?? file} type="button" aria-pressed={job ? job.id === (tracked ?? current)?.id : path === file} title={file ?? job?.id}
            className="flex w-52 shrink-0 items-center gap-2 rounded-xl border p-2 text-start hover:bg-muted aria-pressed:border-teal-600 aria-pressed:bg-teal-500/5"
            onClick={() => { revision.current++; follow(undefined); choose(job && !file ? { id: job.id } : { path: file! }); }}>
            <span className="grid size-14 shrink-0 place-items-center rounded-lg bg-muted">{thumb ? <img src={thumb} alt="" /> : <Box />}</span>
            <span className="min-w-0 space-y-1"><strong className="block truncate">{job ? statusLabel(job) : file?.split("/").pop()}</strong>
              <span className="block truncate">{"bytes" in item ? formatFileSize(item.bytes) : item.model.modelID}</span>
              <time className="block truncate text-muted-foreground">{new Date(item.createdAt).toLocaleString()}</time></span>
          </button>;
        })}
        {!(library ? assets.data?.items.length : jobs.length) && <p className="m-auto text-muted-foreground">{(library ? assets : history).isPending ? t("common.loading") : t("three_d.empty")}</p>}
      </div>
    </section>
  </div>;
}
