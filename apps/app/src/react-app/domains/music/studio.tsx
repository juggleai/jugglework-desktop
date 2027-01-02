import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { currentLocale } from "@/i18n";
import { bind, editor, openProject, part, projects, snapshot, subscribe, type Mode, type MusicStore, type Part } from "./project";
import { Player, playerStyles } from "./player";
import { skills, type SkillKey } from "./skills";
import { scoreNames, sectionNames, sections } from "./song";

const button = "rounded-lg border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-40 aria-pressed:border-teal-600 aria-pressed:bg-teal-500/10";
const primary = "rounded-lg bg-teal-700 text-white px-4 py-2 font-medium hover:bg-teal-800 disabled:opacity-40";
const field = "w-full min-w-0 rounded-lg border bg-background p-2 text-sm focus-visible:ring-2 focus-visible:ring-teal-600";
const line = "flex flex-wrap items-center gap-2";
const row = line + " justify-between";
const muted = "text-xs leading-5 text-muted-foreground";
const box = "grid min-w-0 content-start gap-3 rounded-2xl border bg-background p-3";
const useLibrary = (workspace: string) => projects(useSyncExternalStore(subscribe, () => snapshot(workspace), () => null));

type Picker = { workspace: string; session: string; action?: "new" | "switch" | "rename";
  open(card: { id: string; title: string }): void; close(): void };
export function ProjectPicker({ workspace, session, open, close, action }: Picker) {
  const zh = currentLocale() === "zh";
  const library = useLibrary(workspace);
  const card = library?.projects.find(c => c.id === library.sessions[session]);
  const rename = action === "rename";
  const [name, setName] = useState(rename ? card?.title ?? "" : "");
  const [failed, fail] = useState(false);
  function choose(id?: string, title?: string) {
    try { open(openProject(workspace, session, id, title)); close(); }
    catch { fail(true); }
  }
  return <Dialog open onOpenChange={v => { if (!v) close(); }}>
    <DialogContent className="max-h-[85dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto">
      <DialogTitle>{zh ? "音乐工坊" : "JuggleMusic"}</DialogTitle>
      <DialogDescription>{zh ? "项目名称在工作区内可见。私有草稿与编曲按会话分开保存。" : "Project names are visible in this workspace. Drafts and takes are private to this session."}</DialogDescription>
      {action !== "switch" && <form className={line} onSubmit={e => {
        e.preventDefault(); choose(rename ? card?.id : undefined, name.trim() || undefined);
      }}>
        <input aria-label={zh ? "项目名" : "Project name"} maxLength={64} className={field} value={name} placeholder={zh ? "新项目名称（可选）" : "Project name (optional)"} onChange={e => setName(e.target.value)} />
        <button className={primary} disabled={!library || (rename && (!card || !name.trim()))}>{rename ? zh ? "确认重命名" : "Rename" : zh ? "创建并打开" : "Create and open"}</button>
      </form>}
      {(!library || failed) && <p role="alert">{zh ? "无法打开项目，请检查本地存储。" : "Check local storage and try again."}</p>}
      {(!action || action === "switch") && library?.projects.map(p => <button key={p.id} className={button + " truncate text-start"} onClick={() => choose(p.id)}>{p.id === card?.id && "✓ "}{p.title}</button>)}
    </DialogContent>
  </Dialog>;
}

export function Studio({ workspaceId, sessionId, projectScope }: { workspaceId: string; sessionId: string; projectScope?: string }) {
  const id = useLibrary(workspaceId)?.sessions[sessionId];
  const zh = currentLocale() === "zh";
  if (!id || projectScope !== JSON.stringify([workspaceId, id])) return <p role="status" className="p-4">{zh ? "请打开本会话的音乐项目。" : "Open a music project in this session."}</p>;
  return <Panel key={JSON.stringify([workspaceId, sessionId, id])} store={editor(workspaceId, sessionId, id)} zh={zh} />;
}

function Panel({ store, zh }: { store: MusicStore; zh: boolean }) {
  const { data, status } = useSyncExternalStore(store.subscribe, store.read);
  const active = useSyncExternalStore(store.subscribe, store.readSkills);
  const { mode, takes, preview, final } = data;
  const { draft, past, future } = data.pages[mode];
  const [target, setTarget] = useState("");
  const [review, setReview] = useState<typeof data>();
  const [history, showHistory] = useState(false);
  const [exportLyrics, requestLyrics] = useState<typeof data>();
  const selectedPart = draft.parts.find(p => p.id === target);
  const selectedId = selectedPart?.id ?? "";
  useEffect(() => { void store.load(); }, [store]);
  useLayoutEffect(() => bind(store, selectedId), [store, selectedId, mode]);
  const take = takes[preview - 1];
  const base = useMemo(() => ({ seed: take?.seed ?? 937, bpm: take?.draft.bpm ?? 80,
    title: take ? (take.draft.title.trim() || (zh ? "器乐小样" : "Instrumental")) + ` #${take.id}` : (zh ? "海岸来信 · 示例" : "Coast · Demo") }), [take, zh]);
  const labels = zh ? { lyrics: "自填歌词", idea: "歌曲灵感", instrumental: "纯音乐" } : { lyrics: "Lyrics", idea: "Song idea", instrumental: "Instrumental" };
  const kindLabel = (kind: Part["kind"]) => sectionNames[kind][zh ? 0 : 1];
  const storage = zh ? { loading: "读取中", ready: "本地已保存", saving: "保存中", memory: "存储不可用，修改仅留在内存", conflict: "检测到并发修改，未覆盖磁盘版本" }
    : { loading: "Loading", ready: "Saved locally", saving: "Saving", memory: "Storage unavailable. In memory only.", conflict: "Concurrent change. Disk copy not replaced." };
  if (status === "loading") return <p className="p-3" role="status">{storage.loading}</p>;
  const chooseMode = (m: Mode) => { setTarget(""); store.navigate(m); };
  function changePart(id: string, patch: Partial<Part>, typing = false) {
    store.edit({ parts: draft.parts.map(p => p.id === id ? { ...p, ...patch } : p) }, typing ? id : "");
  }
  function up(i: number) {
    const parts = draft.parts.slice();
    parts.splice(i - 1, 0, ...parts.splice(i, 1));
    store.edit({ parts });
  }
  function downloadLyrics() {
    if (exportLyrics !== store.read().data || !take || take.id !== final?.take || take.mode !== "lyrics") return;
    const text = take.draft.parts.map(p => `[${kindLabel(p.kind)}]\n${p.text}`).join("\n\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    a.download = `JuggleMusic-${take.id}-lyrics.txt`;
    try { a.click(); } finally {
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      requestLyrics(undefined);
    }
  }
  return <div className="jm min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-muted/20 text-sm" onBlur={store.endEdit}>
    <style>{playerStyles}</style>
    <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-3 p-3">
      <div className={row}>
        <strong className="text-teal-700 dark:text-teal-300">JuggleMusic · {zh ? "本地创作" : "Local studio"}</strong>
        <span role="status" className={status === "memory" || status === "conflict" ? "text-amber-600" : muted}>{storage[status]}</span>
      </div>
      <details className="rounded-xl border bg-background px-3 py-2 text-xs">
        <summary className="cursor-pointer leading-5">
          {zh ? "创作技能" : "Creative skills"} · {active.length ? (zh ? `上次选用 ${active.length} 项` : `${active.length} selected last turn`) : (zh ? "11 项按需启用" : "11 available")}
        </summary>
        <p className={muted}>{zh ? "仅在音乐任务中按需组合，文字建议由当前聊天模型提供。" : "Selected for music requests only. Text advice uses your chat model."}</p>
        <ul className="mt-2 grid gap-1.5">{(Object.keys(skills) as SkillKey[]).map(key => {
          const item = skills[key], used = active.includes(key);
          return <li key={key} data-music-skill={item.id} data-used={used} className={used ? "font-medium text-teal-700 dark:text-teal-300" : muted}>
            {used ? "✓ " : ""}{zh ? item.zh : item.en}{zh && <span className="ml-2 font-normal text-muted-foreground">{item.description}</span>}
          </li>;
        })}</ul>
      </details>
      <div className={row}><strong>{!take ? (zh ? "试听与成品" : "Audition & final") : take.mode === "instrumental"
        ? (zh ? "纯音乐 · 本地器乐小样" : "Local instrumental sketch")
        : (zh ? "歌曲参考 · 仅器乐，无人声" : "Song reference · Instrumental only, no vocals")}</strong>
        <div className={line}>
          {final && final.take !== preview && <button className={button} onClick={() => store.listen(final.take)}>{zh ? "返回成品" : "Go to final"} {final.slot ? "B" : "A"}</button>}
          <button className={button} onClick={() => showHistory(v => !v)} aria-expanded={history}>{zh ? "小样历史" : "Takes"} · {takes.length}</button>
        </div>
      </div>
      {history && <section className={box + " max-h-64 overflow-y-auto"}>
        <button className={button} onClick={() => store.listen(0)}>{zh ? "载入示例 · 海岸来信" : "Load demo · Coast"}</button>
        {takes.slice().reverse().map(v => <div className={row} key={v.id}>
          <span className="min-w-0 truncate">#{v.id} · {v.draft.title || labels[v.mode]} · {v.draft.bpm} BPM</span>
          <div className={line}><button className={button} aria-pressed={preview === v.id} onClick={() => store.listen(v.id)}>{zh ? "试听" : "Listen"}</button>
            <button className={button} onClick={() => { setTarget(""); store.edit(v.draft, "", v.mode); }}>{zh ? "恢复草稿" : "Restore draft"}</button></div>
        </div>)}
      </section>}
      <Player a={{ ...base, variant: 0 }} b={{ ...base, variant: 1 }} zh={zh} selected={final?.take === preview ? final.slot : undefined} onSelect={slot => store.select(slot)} />
      {take?.mode === "lyrics" && final?.take === preview && take.draft.parts.some(p => p.text.trim()) &&
        <button className={button} onClick={() => requestLyrics(data)}>{zh ? "另存成品对应的歌词" : "Save lyrics from final take"} · #{preview}</button>}
      <div className={row}>
        <div className={line}>{(["lyrics", "idea", "instrumental"] as const).map(m => <button key={m} className={button} aria-pressed={mode === m} onClick={() => chooseMode(m)}>{labels[m]}</button>)}</div>
        <div className={line}>
          <button className={button} disabled={!past.length} onClick={() => store.move("past")}>{zh ? "撤销" : "Undo"}</button>
          <button className={button} disabled={!future.length} onClick={() => store.move("future")}>{zh ? "重做" : "Redo"}</button>
        </div>
      </div>
      <div className="grid min-w-0 gap-3 @3xl:grid-cols-[minmax(0,1.4fr)_minmax(260px,1fr)]">
        <section className={box}>
          <input className={field + " font-semibold"} maxLength={80} value={draft.title} aria-label={zh ? "作品标题" : "Title"} placeholder={zh ? "给作品起个名字" : "Name this piece"} onChange={e => store.edit({ title: e.target.value }, "title")} />
          {mode === "lyrics" ? <>
            {draft.scores && <details className="rounded-lg border p-2 text-xs">
              <summary className="cursor-pointer text-teal-700 dark:text-teal-300">{zh ? "歌词 · 模型自评" : "Lyrics · Model self-rating"} {draft.scores.reduce((sum, n) => sum + n, 0)}/100</summary>
              <ul className="mt-2 grid gap-1">{draft.scores.map((n, i) => <li className={row} key={i}><span>{scoreNames[i][zh ? 0 : 1]}</span><b>{n}/20</b></li>)}</ul>
              <p className={muted}>{zh ? "仅评估本版文字，未试听演唱。修改后不再显示旧评分。" : "Text only, not an audio evaluation. Editing clears the rating."}</p>
            </details>}
            <div className="grid max-h-[38dvh] min-w-0 gap-3 overflow-y-auto p-1">
              {draft.parts.map((p, i) => <div key={p.id} className="grid min-w-0 gap-1.5">
                <div className={row}>
                  <select className="rounded-md border bg-background p-1" aria-label={`${zh ? "段落" : "Part"} ${i+1}`} value={p.kind} onChange={e => changePart(p.id, { kind: e.target.value as Part["kind"] })}>
                    {sections.map(k => <option key={k} value={k}>{i+1} · {kindLabel(k)}</option>)}
                  </select>
                  <div className={line}>
                    <button className={button} disabled={!i} onClick={() => up(i)} aria-label={zh ? "上移" : "Move up"}>↑</button>
                    <button className={button} aria-pressed={selectedId === p.id} onClick={() => setTarget(selectedId === p.id ? "" : p.id)}>{zh ? "聊天改此段" : "Chat target"}</button>
                    <button className={button} disabled={draft.parts.length === 1} onClick={() => store.edit({ parts: draft.parts.filter(x => x !== p) })}>{zh ? "移除" : "Remove"}</button>
                  </div>
                </div>
                <textarea aria-label={`${kindLabel(p.kind)} ${i+1}`} rows={3} maxLength={5000} className={field + " resize-y leading-6"} value={p.text} onChange={e => changePart(p.id, { text: e.target.value }, true)} placeholder={zh ? "在此输入原创歌词" : "Write original lyrics here"} />
              </div>)}
            </div>
            <div className={line}>{sections.map(k => <button className={button} key={k} disabled={draft.parts.length >= 32} onClick={() => store.edit({ parts: [...draft.parts, part(k)] })}>＋ {kindLabel(k)}</button>)}</div>
            <p className={muted}>{zh ? "聊天可指定“第 2 段”或唯一的“副歌”，也可手动选段。不会发送歌词，需要原文时请在聊天中提供。" : "Name a section number or a unique chorus in chat, or select a target. Lyrics stay private; provide any text needed in chat."}</p>
          </> : <label className="grid gap-2">{labels[mode]}
            <textarea rows={7} maxLength={5000} className={field} value={draft.text} onChange={e => store.edit({ text: e.target.value }, "brief")} placeholder={mode === "idea" ? zh ? "记录歌曲故事、视角和主题" : "Story and point of view" : zh ? "场景、情绪、乐器与节奏变化" : "Scene, mood, instruments and rhythm"} />
          </label>}
        </section>
        <section className={box}>
          <div className={row}><strong>{zh ? "编曲草稿" : "Arrangement"}</strong><span className={muted}>{zh ? "离线 · 无音乐费用" : "Offline · No music fees"}</span></div>
          <label className="grid gap-1">{zh ? "风格笔记" : "Style notes"}<textarea rows={3} className={field} maxLength={1024} value={draft.style} onChange={e => store.edit({ style: e.target.value }, "style")} /></label>
          <label className="grid gap-2"><span className={row}><span>{zh ? "速度" : "Tempo"}</span><b>{draft.bpm} BPM</b></span>
            <input className="w-full accent-teal-600" type="range" min={70} max={130} value={draft.bpm} onChange={e => store.edit({ bpm: e.target.valueAsNumber }, "tempo")} />
          </label>
          <p className={muted}>{zh ? "本地引擎按速度制作 8 小节器乐变奏。歌词、简报和风格仅作笔记，不会演唱或发送给音乐服务。" : "The local engine varies eight instrumental bars at this tempo. Text is for your notes only. No singing or music service requests."}</p>
          {take && take.draft.bpm !== draft.bpm && <p className={muted}>{zh ? `试听仍为 ${take.draft.bpm} BPM。制作新小样可试听当前速度。` : `Preview is still ${take.draft.bpm} BPM. Make a sketch to hear this tempo.`}</p>}
          <button className={primary} onClick={() => setReview(data)}>{zh ? "制作本地小样" : "Make a local sketch"} · {(1920/draft.bpm).toFixed(1)}s</button>
        </section>
      </div>
    </div>
    {exportLyrics === data && <Dialog open onOpenChange={v => { if (!v) requestLyrics(undefined); }}>
      <DialogContent>
        <DialogTitle>{zh ? "导出明文歌词？" : "Export plain text lyrics?"}</DialogTitle>
        <DialogDescription>#{preview} · {zh ? "保存制作这版小样时的歌词，不包含之后的修改。下载的 TXT 文件不加密。" : "Downloads an unencrypted TXT file of this take’s lyrics, excluding subsequent edits."}</DialogDescription>
        <button className={primary} onClick={downloadLyrics}>{zh ? "下载歌词" : "Download lyrics"}</button>
      </DialogContent>
    </Dialog>}
    {review === data && <Dialog open onOpenChange={v => { if (!v) setReview(undefined); }}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]">
        <DialogTitle>{zh ? "制作一组本地器乐小样？" : "Make local instrumentals?"}</DialogTitle>
        <DialogDescription>{zh ? "仅在本机合成电钢琴和拨弦鼓组两个版本。不会改变已选成品。" : "Make piano and pluck/drum takes locally. The current final stays selected."}</DialogDescription>
        <p className="break-words">{draft.title || labels[mode]} · {draft.bpm} BPM · {(1920/draft.bpm).toFixed(1)}s</p>
        <div className={row}><button className={button} onClick={() => setReview(undefined)}>{zh ? "返回修改" : "Back"}</button>
          <button className={primary} onClick={() => { if (store.read().data === review) store.arrange(); setReview(undefined); }}>{zh ? "确认制作" : "Create"}</button></div>
      </DialogContent>
    </Dialog>}
  </div>;
}
