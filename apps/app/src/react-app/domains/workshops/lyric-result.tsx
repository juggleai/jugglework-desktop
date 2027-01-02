import { createContext, useContext, useState } from "react";
import { currentLocale } from "@/i18n";
import type { SongDelivery } from "./runtime";

export type LyricResult = { turnId: string } & (
  | { count: number }
  | { choices: Omit<ReturnType<NonNullable<SongDelivery["fromText"]>>[number], "importLyrics">[]; choose(index: number): Promise<void> }
);
export const LyricResultContext = createContext<LyricResult | null>(null);

// The transcript only receives a live, turn-scoped action. Never infer one
// from displayed Markdown, restored messages, or a pasted workshop marker.
export function LyricResultCard({ turnId }: { turnId: string }) {
  const result = useContext(LyricResultContext);
  if (!result || result.turnId !== turnId) return null;
  const zh = currentLocale() === "zh";
  return <div className="mx-auto my-2 w-full max-w-5xl px-3 md:px-8">
    {"count" in result ? <p role="status" className="text-xs font-medium text-teal-700 dark:text-teal-300">
      ✓ {zh ? `已写入音乐工坊 · ${result.count} 个段落` : `Imported into Music · ${result.count} sections`}
    </p> : <LyricPreview key={turnId} result={result} zh={zh} />}
  </div>;
}

function LyricPreview({ result, zh }: { result: Extract<LyricResult, { choices: unknown }>; zh: boolean }) {
  const { choices } = result;
  const [index, select] = useState(choices.length === 1 ? 0 : -1);
  const [busy, setBusy] = useState(false);
  const item = choices[index];
  return <section className="grid min-w-0 gap-2 rounded-xl border bg-muted/25 p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{zh ? "歌词预览" : "Lyrics preview"}</strong>
      {choices.length > 1 && <select className="max-w-full rounded-md border bg-background px-2 py-1" disabled={busy}
        aria-label={zh ? "选择歌词版本" : "Choose lyrics version"} value={index} onChange={e => select(Number(e.target.value))}>
        <option value={-1} disabled>{zh ? `请从 ${choices.length} 版中选择` : `Choose one of ${choices.length} versions`}</option>
        {choices.map((c, i) => <option key={i} value={i}>{i+1} · {c.title || (zh ? "未命名" : "Untitled")} ({c.preview.length})</option>)}
      </select>}
    </div>
    {item && <>
      <div className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-background p-3">
        <strong>{item.title || (zh ? "未识别歌名" : "No title found")}</strong>
        {item.preview.map((p,i) => <div key={i} className="mt-2"><span className="text-xs text-muted-foreground">{i+1} · {p.labels[zh ? 0 : 1]}</span><p>{p.text}</p></div>)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{zh ? `识别出 ${item.preview.length} 个段落，请核对后导入` : `${item.preview.length} sections · Check before importing`}</span>
        <button type="button" disabled={busy} className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground disabled:opacity-50"
          onClick={async () => { setBusy(true); try { await result.choose(index); } finally { setBusy(false); } }}>
          {zh ? "导入音乐工坊" : "Import into Music"}
        </button>
      </div>
    </>}
  </section>;
}
