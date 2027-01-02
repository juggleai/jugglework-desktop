import { openHistory } from "../workshops/private-history";
import { briefSettings, editIntent } from "./chat";
import { musicAdvice, skillPlan, type SkillKey } from "./skills";
import { parseSong, sections, sectionNames, validScores, wholeSong, type Section } from "./song";
import { parseLyricText } from "./lyric-text";

export type Mode = "lyrics" | "idea" | "instrumental";
export type Part = { id: string; kind: Section; text: string };
export type Draft = { title: string; text: string; style: string; bpm: number; parts: Part[]; scores?: number[] };
type Card = { id: string; title: string };
type Library = { projects: Card[]; sessions: Record<string, string> };
type Take = { id: number; mode: Mode; draft: Draft; seed: number };
type Sheet = { draft: Draft; past: Draft[]; future: Draft[] };
type Data = {
  mode: Mode; pages: Record<Mode, Sheet>; takes: Take[]; preview: number;
  final?: { take: number; slot: 0 | 1 };
};
const modes: Mode[] = ["lyrics", "idea", "instrumental"];
const fresh = (): Sheet => ({ draft: { title: "", style: "", bpm: 80, text: "", parts: [] }, past: [], future: [] });
export const part = (kind: Part["kind"]): Part => ({ id: crypto.randomUUID(), kind, text: "" });
function initial(): Data {
  const lyrics = fresh();
  lyrics.draft.parts = [part("verse"), part("chorus")];
  return { mode: "lyrics", pages: { lyrics, idea: fresh(), instrumental: fresh() }, takes: [], preview: 0 };
}
function withTake(data: Data): Data {
  const id = data.takes.length + 1;
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  const take = { id, mode: data.mode, draft: data.pages[data.mode].draft, seed: seed === 937 ? 938 : seed };
  return { ...data, takes: [...data.takes, take], preview: id };
}

function fromBrief(text: string) {
  ensure(validString(text, 5000), "brief_too_long");
  const data = initial();
  const { mode, bpm, style } = briefSettings(text);
  data.mode = mode;
  Object.assign(data.pages[mode].draft, { text, bpm, style });
  // A first lyric edit can open the song's lyric sheet without copying the brief into lyrics.
  if (mode === "idea") Object.assign(data.pages.lyrics.draft, { bpm, style });
  checkDraft(data.pages[mode].draft, mode);
  return withTake(data);
}
function ensure(value: unknown, message = "invalid_music_data"): asserts value {
  if (!value) throw Error(message);
}
const validString = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
const validBpm = (n: number) => Number.isInteger(n) && n >= 70 && n <= 130;
function checkDraft(d: Draft, mode: Mode) {
  ensure(validString(d.title, 80) && validString(d.text, 5000) && validString(d.style, 1024) && validBpm(d.bpm));
  ensure(Array.isArray(d.parts) && (mode === "lyrics" ? d.parts.length > 0 && d.parts.length <= 32 : d.parts.length === 0));
  const ids = new Set<string>();
  ensure(d.scores === undefined || (mode === "lyrics" && validScores(d.scores)));
  for (const p of d.parts) {
    ensure(typeof p.id === "string" && p.id && !ids.has(p.id) && sections.includes(p.kind) && validString(p.text, 5000));
    ids.add(p.id);
  }
}
function decode(value: unknown) {
  const data = value as Data;
  ensure(modes.includes(data.mode));
  for (const m of modes) {
    const s = data.pages[m];
    ensure(Array.isArray(s.past) && Array.isArray(s.future) && s.past.length <= 30 && s.future.length <= 30);
    for (const d of [s.draft, ...s.past, ...s.future]) checkDraft(d, m);
  }
  ensure(Array.isArray(data.takes));
  data.takes.forEach((t, i) => {
    ensure(t.id === i + 1 && modes.includes(t.mode) && Number.isInteger(t.seed));
    checkDraft(t.draft, t.mode);
  });
  ensure(data.preview === 0 || data.takes[data.preview - 1]?.id === data.preview);
  if (data.final) ensure(Number.isInteger(data.final.take) && data.final.take >= 0 && data.final.take <= data.takes.length && [0, 1].includes(data.final.slot));
  return data;
}

const stores = new Map<string, MusicStore>();
const writing = new Map<string, Promise<void>>();
type Vault = Awaited<ReturnType<typeof openHistory>>;
type Status = "loading" | "ready" | "saving" | "memory" | "conflict";
export class MusicStore {
  // Ephemeral routing feedback only. Never persist a request, plan or skill trace.
  private lastSkills: SkillKey[] = [];
  readSkills = () => this.lastSkills;
  showSkills(keys: SkillKey[]) {
    this.lastSkills = keys;
    this.listeners.forEach(fn => fn());
  }
  private listeners = new Set<() => void>();
  private vault?: Vault;
  private revision = 0;
  private batch = "";
  private state: { data: Data; status: Status };
  private init?: Promise<void>;
  constructor(readonly key: string, start?: Data) {
    this.state = start ? { data: start, status: "saving" } : { data: initial(), status: "loading" };
  }
  read = () => this.state;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private publish(status: Status, data = this.state.data) {
    this.state = { status, data };
    this.listeners.forEach(fn => fn());
  }
  private enqueue(run: () => Promise<void>) {
    const task = (writing.get(this.key) ?? Promise.resolve()).then(run);
    writing.set(this.key, task);
    void task.finally(() => { if (writing.get(this.key) === task) writing.delete(this.key); });
    return task;
  }
  load() {
    const start = this.state.status === "saving" ? this.state.data : undefined;
    // Queue the first save too: a panel may mount, edit or even reopen before IDB opens.
    return this.init ??= this.enqueue(async () => {
      try {
        const vault = await openHistory("jugglework-music-history", this.key);
        if (start && vault.history !== undefined && this.state.data !== start) return this.publish("conflict");
        const data = vault.history === undefined ? this.state.data : decode(vault.history);
        this.vault = vault;
        this.revision = vault.revision;
        if (start && vault.history === undefined) return this.save(vault, ++this.revision, data);
        this.publish("ready", data);
      } catch { this.publish("memory"); }
    });
  }
  private async save(vault: Vault, revision: number, data: Data) {
    // Coalesce pending keystrokes, never replace a concurrent writer's revision.
    if (this.revision !== revision || this.vault !== vault) return;
    try {
      if (!await vault.save(revision, data)) { this.vault = undefined; this.publish("conflict"); }
      else if (this.revision === revision) this.publish("ready");
    } catch { this.vault = undefined; this.publish("memory"); }
  }
  private put(data: Data) {
    ensure(this.state.status !== "loading");
    const vault = this.vault;
    if (!vault) return this.publish(this.state.status, data);
    const revision = ++this.revision;
    this.enqueue(() => this.save(vault, revision, data));
    this.publish("saving", data);
  }
  flush() { return writing.get(this.key) ?? Promise.resolve(); }
  endEdit = () => { this.batch = ""; };
  navigate(mode: Mode) {
    this.endEdit();
    if (mode !== this.state.data.mode) this.put({ ...this.state.data, mode });
  }
  edit(patch: Partial<Draft>, field = "", mode = this.state.data.mode) {
    const { data } = this.state, page = data.pages[mode];
    const draft = { ...page.draft, ...patch };
    if (!Object.hasOwn(patch, "scores")) delete draft.scores;
    checkDraft(draft, mode);
    const past = field && field === this.batch ? page.past : [...page.past, page.draft].slice(-30);
    this.batch = field;
    this.put({ ...data, mode, pages: { ...data.pages, [mode]: { draft, past, future: [] } } });
  }
  move(direction: "past" | "future") {
    this.endEdit();
    const { data } = this.state, page = data.pages[data.mode], draft = page[direction].at(-1);
    if (!draft) return;
    const other = direction === "past" ? "future" : "past";
    const next = { ...page, draft, [direction]: page[direction].slice(0, -1), [other]: [...page[other], page.draft] };
    this.put({ ...data, pages: { ...data.pages, [data.mode]: next } });
  }
  arrange() {
    this.endEdit();
    this.put(withTake(this.state.data));
  }
  listen(preview: number) {
    ensure(preview === 0 || this.state.data.takes[preview - 1]);
    this.put({ ...this.state.data, preview });
  }
  select(slot: 0 | 1) {
    const { data } = this.state;
    this.put({ ...data, final: { take: data.preview, slot } });
  }
}

const listeners = new Set<() => void>();
const indexKey = (w: string) => `jugglework:music:index:v1:${JSON.stringify(w)}`;
const scope = (w: string, s: string, p: string) => JSON.stringify([w, s, p]);
export function snapshot(workspace: string) {
  try { return localStorage.getItem(indexKey(workspace)); } catch { return undefined; }
}
export function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function projects(raw?: string | null): Library | null {
  if (raw === null) return { projects: [], sessions: {} };
  try {
    const lib: Library = JSON.parse(raw!);
    ensure(Array.isArray(lib.projects) && lib.sessions && typeof lib.sessions === "object" && !Array.isArray(lib.sessions));
    const ids = new Set<string>();
    for (const card of lib.projects) {
      ensure(typeof card.id === "string" && /^[\da-f-]{36}$/.test(card.id) && validString(card.title, 64) && card.title.trim() && !ids.has(card.id));
      ids.add(card.id);
    }
    ensure(Object.values(lib.sessions).every(id => ids.has(id)));
    return lib;
  } catch { return null; }
}
export function openProject(w: string, s: string, id?: string, name?: string) {
  return activate(w, s, { id, name });
}
function activate(w: string, s: string, { id, name, start }: { id?: string; name?: string; start?: Data }) {
  const lib = projects(snapshot(w));
  ensure(w && s && lib);
  const previous = lib.sessions[s];
  const card = id ? lib.projects.find(c => c.id === id) : { id: crypto.randomUUID(), title: `音乐项目 ${lib.projects.length + 1}` };
  ensure(card);
  const key = scope(w, s, card.id);
  if (!id) ensure(!lib.projects.some(c => c.id === card.id) && !stores.has(key), "duplicate_project");
  if (name !== undefined) {
    ensure(name.trim() && name.length <= 64 && !/[\p{Cc}]/u.test(name));
    card.title = name.trim();
  }
  const next = { projects: [card, ...lib.projects.filter(p => p.id !== card.id)], sessions: { ...lib.sessions, [s]: card.id } };
  localStorage.setItem(indexKey(w), JSON.stringify(next));
  if (previous && previous !== card.id) bindings.delete(scope(w, s, previous));
  if (start && !id) {
    const store = new MusicStore(key, start);
    stores.set(key, store);
    void store.load();
  }
  listeners.forEach(fn => fn());
  return card;
}
export function editor(w: string, s: string, p: string) {
  const key = scope(w, s, p);
  let store = stores.get(key);
  if (!store) stores.set(key, store = new MusicStore(key));
  return store;
}
const bindings = new Map<string, { turn: number; target: string }>();
export function bind(store: MusicStore, target: string) {
  const token = { turn: 0, target };
  bindings.set(store.key, token);
  return () => { if (bindings.get(store.key) === token) bindings.delete(store.key); };
}
export function dispose() { bindings.clear(); stores.clear(); listeners.clear(); }

const creationGuide = "桌面会保存创作说明，并按速度在本地制作两版八小节器乐参考。只提供原创文字方案，不调用工具。";
export const chatProject = {
  instruction: creationGuide,
  creationInstruction(text: string) {
    return `${creationGuide}\n${skillPlan(text, "create").instruction}`;
  },
  prepareSong(description: string) {
    const text = description.trim();
    if (!wholeSong(text)) return;
    const plan = skillPlan(text, "song");
    let admitted = false;
    return { instruction: plan.instruction, start(w: string, s: string) {
      ensure(!admitted, "stale_song");
      admitted = true;
      const data = fromBrief(text);
      ensure(data.mode === "idea");
      const card = activate(w, s, { start: data });
      const store = editor(w, s, card.id);
      store.showSkills(plan.keys);
      let used = false;
      const check = (signal: AbortSignal) => {
        ensure(!used, "stale_song");
        const state = store.read();
        ensure(!signal.aborted && stores.get(store.key) === store && projects(snapshot(w))?.sessions[s] === card.id &&
          state.status !== "conflict" && state.data.pages === data.pages && !bindings.get(store.key)?.turn, "stale_song");
      };
      let delivered = false;
      return {
        card,
        apply(command: unknown, signal: AbortSignal) {
          check(signal);
          ensure(!delivered, "stale_song");
          delivered = used = true;
          const song = parseSong(command);
          store.edit(song, "", "lyrics");
          return song.parts.length;
        },
        fromText(reply: string, signal: AbortSignal) {
          check(signal);
          ensure(!delivered, "stale_song");
          delivered = true;
          const candidates = parseLyricText(reply);
          return candidates.map(candidate => ({
            title: candidate.title,
            automatic: candidates.length === 1 && candidate.automatic,
            preview: candidate.parts.map(p => ({ labels: sectionNames[p.kind], text: p.text })),
            importLyrics(signal: AbortSignal) {
              check(signal);
              used = true;
              const parts = candidate.parts.map(p => ({ ...part(p.kind), text: p.text }));
              store.edit({ parts, title: candidate.title, scores: candidate.scores }, "", "lyrics");
              return parts.length;
            },
          }));
        },
      };
    } };
  },
  advice: musicAdvice,
  create(w: string, s: string, description = "") {
    const text = description.trim();
    if (!text) return openProject(w, s);
    const start = fromBrief(text);
    const card = activate(w, s, { start });
    editor(w, s, card.id).showSkills(skillPlan(text, "create", start.mode).keys);
    return card;
  },
  prepare(w: string, s: string, p: string, request: string) {
    const store = editor(w, s, p), token = bindings.get(store.key);
    const current = () => projects(snapshot(w))?.sessions[s] === p;
    ensure(current() && token && store.read().status !== "loading", "missing_editor");
    const turn = ++token.turn, { data } = store.read(), { mode } = data;
    const parts = data.pages.lyrics.draft.parts;
    const advice = musicAdvice(request);
    const intent = editIntent(request, mode, parts, token.target);
    const { target, bpm } = intent;
    const fields = advice ? [] : intent.fields;
    const page = target && fields.includes("text") ? "lyrics" : mode;
    const plan = skillPlan(request, advice ? "advice" : "edit", page, fields);
    const destination = target ? `歌词第${parts.indexOf(target) + 1}段 (${target.kind})` : "当前简报";
    const instruction = `音乐工坊，当前页 ${mode}，速度 ${data.pages[page].draft.bpm} BPM。` + (advice ? "仅提供建议，不修改草稿。" : "仅编辑明确要求的草稿字段。"
      + (fields.length ? `command 为 {"op":"edit"} 加上实际改变的字段，允许字段：${fields.join("、")}。bpm 为 70 至 130 整数，style 为风格笔记字符串。`
        + (fields.includes("text") ? `text 仅用于整体替换${destination}，由桌面定位，不传段号。没有完整新文本或明确重写要求时先提问。` : "禁止改写文本。")
        : "目标不明或不支持，请澄清段号、修改内容或速度，不调用工具。")
      + "私有原文不共享，不猜测或清空字段。仅有本地器乐小样，无人声合成。禁止提交、生成音频、导出和其他工具。") + "\n" + plan.instruction;
    let used = false;
    return { instruction, readOnly: advice, admitted() {
      if (current() && bindings.get(store.key) === token && token.turn === turn) store.showSkills(plan.keys);
    }, async apply(command: unknown, signal: AbortSignal) {
      ensure(!advice, "read_only");
      ensure(!used, "stale_edit");
      used = true;
      ensure(!signal.aborted && current() && bindings.get(store.key) === token && token.turn === turn && store.read().data === data && store.read().status !== "conflict", "stale_edit");
      ensure(command && typeof command === "object" && !Array.isArray(command) && Object.getPrototypeOf(command) === Object.prototype);
      const keys = Reflect.ownKeys(command);
      ensure(keys.length > 1 && keys.includes("op") && keys.every(k => typeof k === "string" && (k === "op" || fields.includes(k)) && "value" in Object.getOwnPropertyDescriptor(command, k)!));
      const patch = command as { op: string; text: string; style: string; bpm: number };
      ensure(patch.op === "edit");
      const changes: Partial<Draft> = {};
      if (keys.includes("bpm")) {
        ensure(validBpm(patch.bpm) && (bpm === undefined || bpm === patch.bpm));
        changes.bpm = patch.bpm;
      }
      if (keys.includes("style")) {
        ensure(typeof patch.style === "string" && patch.style.trim());
        changes.style = patch.style;
      }
      if (keys.includes("text")) {
        const { text } = patch;
        ensure(typeof text === "string" && text.trim());
        if (page === "lyrics") {
          ensure(target, "choose_section");
          changes.parts = parts.map(x => x === target ? { ...x, text } : x);
        } else changes.text = text;
      }
      ensure(page === mode || changes.parts, "choose_section");
      store.edit(changes, "", page);
      return `已更新${changes.parts ? destination : "音乐草稿"}，可在面板撤销。已有器乐小样不变，未导出。`;
    } };
  },
};
