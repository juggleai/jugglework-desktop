/** @jsxImportSource react */
import { useState } from "react";
import { ChevronRight, Film, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { MotionReferenceSelection } from "@/app/lib/local-workspace-create";
import { MotionReferenceReview, type MotionReferenceClient } from "./motion-reference-review";

type Video = { path: string; title: string; projectId: string };
type Props = {
  videos: Video[];
  busy: boolean;
  error: string | null;
  onCreate: (template: string) => void;
  onAnimate?: () => void;
  onOpen: (video: Video) => void;
  referenceClient?: MotionReferenceClient | null;
  onCreateFromReference?: (reference: MotionReferenceSelection) => void;
};

const templates = [
  { title: "旅行短片", scenes: ["清晨，坐上第一班车", "穿过山谷，风里有了咸味", "转过弯，就是海"] },
  { title: "手冲教程", scenes: ["一杯手冲咖啡", "冲洗滤纸，放入咖啡粉", "少量注水，静待闷蒸", "缓慢绕圈注水，等咖啡滴完"] },
  { title: "读书会邀请", scenes: ["最近，哪句话打动了你？", "带上一本喜欢的书", "读一段，聊一聊", "期待在读书会见到你"] },
];

export function MotionWorkshopPage({ videos, busy, error, onCreate, onAnimate, onOpen, referenceClient, onCreateFromReference }: Props) {
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<typeof templates[number] | null>(null);
  const keyword = query.trim().toLowerCase();
  const results = videos.filter(video =>
    video.title.toLowerCase().includes(keyword) || video.path.toLowerCase().includes(keyword));

  return <div className="h-full min-h-0 min-w-0 flex-1 overflow-y-auto text-sm" aria-busy={busy}>
    <div className="mx-auto max-w-4xl space-y-6 px-[clamp(1rem,4%,3rem)] py-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t("navigation.jugglemotion")}</h1>
        <div className="flex gap-2">
          {onAnimate && <Button variant="outline" disabled={busy} onClick={onAnimate}>{t("jugglemotion.animation")}</Button>}
          <Button disabled={busy} onClick={() => onCreate("")}><Plus size={16} />新建视频</Button>
        </div>
      </header>
      {error && <p role="alert" className="break-all text-destructive">{error}</p>}
      {referenceClient && onCreateFromReference &&
        <MotionReferenceReview client={referenceClient} busy={busy} onContinue={onCreateFromReference} />}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold">我的视频</h2>
          <label className="flex min-w-0 items-center gap-2 rounded-lg border border-dls-border px-3 py-2 focus-within:ring-1">
            <Search size={15} className="shrink-0 text-dls-secondary" />
            <input type="search" aria-label="搜索标题或路径" placeholder="搜索标题或路径" value={query}
              className="min-w-0 bg-transparent outline-none" onChange={event => setQuery(event.target.value)} />
          </label>
        </div>
        {results.length ? <ul className="max-h-[48vh] divide-y divide-dls-border overflow-y-auto rounded-xl border border-dls-border">
          {results.map(video => <li key={video.path}>
            <button type="button" disabled={busy} onClick={() => onOpen(video)}
              className="flex w-full items-center gap-3 p-4 text-left hover:bg-dls-hover disabled:opacity-50">
              <Film className="shrink-0 text-dls-secondary" size={18} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium" title={video.title}>{video.title}</span>
                <span className="mt-1 block truncate text-xs text-dls-secondary" title={video.path}>{video.path}</span>
              </span>
              <ChevronRight size={16} className="shrink-0 text-dls-secondary" />
            </button>
          </li>)}
        </ul> : !error && <p role="status" className="rounded-xl border border-dashed border-dls-border py-10 text-center text-dls-secondary">
          {busy ? "处理中…" : keyword ? "没有匹配的工程" : "暂无本地视频工程"}
        </p>}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">分镜模板</h2>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
          {templates.map(template => <button type="button" key={template.title} aria-expanded={preview === template}
            className="rounded-xl border border-dls-border p-4 text-left hover:bg-dls-hover aria-expanded:bg-dls-hover"
            onClick={() => setPreview(preview === template ? null : template)}>
            <span className="block font-medium">{template.title}</span>
            <span className="mt-2 block text-xs text-dls-secondary">{template.scenes.length} 镜 · {template.scenes.length * 4} 秒 · {preview === template ? "收起" : "预览"}</span>
          </button>)}
        </div>
        {preview && <div className="space-y-3 rounded-xl border border-dls-border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3>{preview.title} · 分镜预览</h3>
            <Button disabled={busy} onClick={() => onCreate(preview.scenes.join("\n"))}>使用模板</Button>
          </div>
          <ol className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
            {preview.scenes.map((scene, i) => <li key={scene} className="flex min-h-28 flex-col rounded-lg bg-gradient-to-br from-indigo-950 to-slate-800 p-3 text-white">
              <span className="text-xs text-indigo-200">{i * 4}–{i * 4 + 4} 秒</span>
              <span className="my-auto text-center">{scene}</span>
            </li>)}
          </ol>
        </div>}
      </section>
    </div>
  </div>;
}
