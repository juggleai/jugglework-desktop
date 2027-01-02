// @ts-ignore Colocated tests execute in Bun.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { bind, chatProject, dispose, editor, MusicStore, openProject, part, projects, snapshot, subscribe } from "./project";

const globals = ["isSecureContext", "indexedDB", "localStorage"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
beforeEach(() => {
  const index = new Map<string, string>();
  for (const [k, value] of Object.entries({ isSecureContext: true, indexedDB: new IDBFactory(),
    localStorage: { getItem: (k: string) => index.get(k) ?? null, setItem: (k: string, v: string) => index.set(k, v) } })) {
    Object.defineProperty(globalThis, k, { value, configurable: true });
  }
});
afterEach(() => {
  dispose();
  for (const [key, desc] of globals) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else Reflect.deleteProperty(globalThis, key);
  }
});
async function setup() {
  const { id } = chatProject.create("w", "s", "  \n");
  const store = editor("w", "s", id);
  await store.load();
  expect(store.read().data).toMatchObject({ mode: "lyrics", takes: [], preview: 0 });
  const parts = store.read().data.pages.lyrics.draft.parts;
  store.edit({ parts: parts.map(p => ({ ...p, text: "private" })) });
  bind(store, parts[1].id);
  return { id, store, turn: () => chatProject.prepare("w", "s", id, "edit") };
}
const signal = new AbortController().signal;
const edit = { op: "edit", text: "updated" };
const song = { op: "writeSong", title: "末班摆渡", scores: [16, 18, 15, 19, 16], parts: [
  {kind:"verse", text:"掌心的票根\n沾了半枚潮印"}, {kind:"prechorus", text:"桅灯亮了两次"},
  {kind:"chorus", text:"让船先走"}, {kind:"bridge", text:"渡口搬回巷子里"}, {kind:"chorus", text:"让船先走"},
] };
const freshSong = () => chatProject.prepareSong("写一首民谣歌曲，风格：木吉他，98 BPM")!.start("w", "s");
test("tool and plain text share a private, single-use delivery with score provenance and undo", async () => {
  const reply = "Title: Night Bus\n[Verse]\nA folded ticket\nA rolled-up map\nChorus\nMiss my stop\nUnroll the stars\nScores: 15 18 16 17 19";
  const job = freshSong(), store = editor("w","s",job.card.id);
  const [option] = job.fromText(reply, signal);
  expect(option.automatic).toBe(true);
  expect(option.importLyrics(signal)).toBe(2);
  expect(store.read().data.pages.lyrics.draft).toMatchObject({title:"Night Bus",scores:[15,18,16,17,19]});
  expect(() => option.importLyrics(signal)).toThrow("stale_song");
  expect(() => job.apply(song, signal)).toThrow("stale_song");
  expect(snapshot("w")).not.toMatch(/Night Bus|rolled-up/);
  store.move("past"); expect(store.read().data.pages.lyrics.draft.parts[0].text).toBe("");
  store.move("future"); expect(store.read().data.pages.lyrics.draft.title).toBe("Night Bus");
  await store.flush();
  const tool = freshSong();
  expect(() => tool.apply({op:"bad"}, signal)).toThrow();
  expect(() => tool.fromText(reply,signal)).toThrow("stale_song");
  await editor("w","s",tool.card.id).flush();
  const late = freshSong(), [first,second] = late.fromText(reply+"\n"+reply,signal);
  expect(first.automatic || second.automatic).toBe(false);
  expect(() => first.importLyrics(AbortSignal.abort())).toThrow("stale_song");
  openProject("w","s");
  expect(() => second.importLyrics(signal)).toThrow("stale_song");
  await editor("w","s",late.card.id).flush();
});
test("first structured song opens private lyrics and scores in one undoable operation, preserving the take", async () => {
  const { card, apply } = freshSong();
  const store = editor("w", "s", card.id), before = store.read().data;
  bind(store, "");
  apply(song, signal);
  const data = store.read().data, draft = data.pages.lyrics.draft;
  expect(data.mode).toBe("lyrics");
  expect(draft).toMatchObject({ title: song.title, style:"木吉他", bpm:98, scores:song.scores });
  expect(draft.parts.map(({kind,text})=>({kind,text}))).toEqual(song.parts);
  expect(new Set(draft.parts.map(p => p.id)).size).toBe(5);
  expect(data.pages.idea).toBe(before.pages.idea);
  expect(data.takes).toBe(before.takes);
  expect(snapshot("w")).not.toMatch(/末班摆渡|船先走|scores|木吉他/);
  expect(() => apply(song, signal)).toThrow("stale_song");
  store.move("past"); expect(store.read().data.pages.lyrics.draft).toEqual(before.pages.lyrics.draft);
  store.move("future"); expect(store.read().data.pages.lyrics.draft).toEqual(draft);
  await store.flush(); dispose();
  const restored = editor("w", "s", card.id); await restored.load();
  expect(restored.read().data.pages.lyrics.draft).toEqual(draft);
  bind(restored, "");
  await expect(chatProject.prepare("w", "s", card.id,"改写副歌").apply(edit, signal)).rejects.toThrow();
  await chatProject.prepare("w", "s", card.id,"改写预副歌").apply(edit, signal);
  const next = restored.read().data.pages.lyrics.draft;
  expect(next.scores).toBeUndefined(); expect(next.parts[1].text).toBe("updated");
  expect(next.parts[2]).toEqual(draft.parts[2]);
  await restored.flush();
});
test("invalid score, partial song, forged fields, late or cancelled delivery cannot overwrite a draft", async () => {
  for (const patch of [{scores:[21,12,12,12,12]}, {scores:[19]}, {path:"x"}, {op:"edit"}, {title:""}, {parts:song.parts.slice(0,2)},
    {parts:[...song.parts,{kind:"chorus",text:"同上"}]}, {parts:[...song.parts,{kind:"verse",text:"ok",id:"foreign"}]},
    {parts:[...song.parts,{kind:"foo",text:"ok"}]}, {parts:[...song.parts,{kind:"outro",text:"x".repeat(5001)}]}]) {
    const {card, apply} = freshSong(), store = editor("w","s",card.id), before = store.read().data;
    expect(() => apply({...song,...patch},signal)).toThrow(); expect(store.read().data).toBe(before); await store.flush();
  }
  for (const action of ["cancel", "manual", "switch", "next", "dispose"]) {
    const {card, apply} = freshSong(), store = editor("w","s",card.id);
    await store.load(); bind(store, "");
    if (action === "manual") store.edit({title:"手写"},"","lyrics");
    if (action === "switch") openProject("w","s");
    if (action === "next") chatProject.prepare("w","s",card.id,"改写副歌");
    if (action === "dispose") dispose();
    const state = store.read().data;
    expect(() => apply(song,action === "cancel" ? AbortSignal.abort() : signal)).toThrow("stale_song");
    expect(store.read().data).toBe(state); await store.flush();
  }
});
test("review skills are admission-only, scoped and unable to modify or export private drafts", async () => {
  const { id, store } = await setup();
  const before = store.read().data;
  const review = chatProject.prepare("w", "s", id, "点评这段副歌，给出修改建议");
  expect(review.readOnly).toBe(true);
  expect(review.instruction).toContain("【music-reviewer】");
  expect(review.instruction).not.toContain("private");
  expect(store.readSkills()).toEqual([]);
  review.admitted();
  expect(store.readSkills()).toEqual(["writer", "reviewer"]);
  await expect(review.apply(edit, signal)).rejects.toThrow("read_only");
  expect(store.read().data).toBe(before);
  const next = chatProject.prepare("w", "s", id, "改成 110 BPM");
  next.admitted();
  review.admitted();
  expect(store.readSkills()).toEqual(["theory", "revision"]);
  await next.apply({ op: "edit", bpm: 110 }, signal);
  expect(store.read().data.pages.lyrics.draft.parts).toEqual(before.pages.lyrics.draft.parts);
  await store.flush();
  expect(snapshot("w")).not.toMatch(/技能|reviewer|lyrics-writer|private/);
});
test("private draft, undo and final round-trip without leaking into the project index or other sessions", async () => {
  const { id, store } = await setup();
  store.arrange(); store.select(1); store.edit({ title: "after" });
  store.navigate("instrumental"); store.edit({ text: "instrumental" });
  store.navigate("lyrics"); store.move("past");
  expect(store.read().data.pages.lyrics.draft.title).toBe("");
  store.move("future"); store.arrange();
  await store.flush();
  const expected = store.read().data;
  expect(expected.final).toEqual({ take: 1, slot: 1 });
  expect(expected.takes[0].draft.title).toBe("");
  expect(expected.pages.instrumental.draft.parts).toEqual([]);
  expect(snapshot("w")).not.toContain("private");
  dispose();
  const restored = editor("w", "s", id), other = editor("w", "another", id);
  await Promise.all([restored.load(), other.load()]);
  expect(restored.read()).toEqual({ data: expected, status: "ready" });
  expect(other.read().data.takes).toHaveLength(0);
  openProject("w", "s", id, "Renamed");
  expect(projects(snapshot("w"))?.projects[0]).toEqual({ id, title: "Renamed" });
});
test("chat targets only the selected section; no tools, replay or stale changes", async () => {
  const { store, turn } = await setup();
  const t = turn();
  expect(t.instruction).not.toContain("private");
  await t.apply(edit, signal);
  expect(store.read().data.pages.lyrics.draft.parts.map(p => p.text)).toEqual(["private", "updated"]);
  await expect(t.apply(edit, signal)).rejects.toThrow();
  for (const bad of [{ op: "export" }, { ...edit, submit: true }, { ...edit, bpm: -1 }, { ...edit, path: "out" }]) {
    await expect(turn().apply(bad, signal)).rejects.toThrow();
  }
  const old = turn(); store.edit({ style: "hand edit" });
  await expect(old.apply(edit, signal)).rejects.toThrow("stale");
  const last = turn(); openProject("w", "s");
  await expect(last.apply(edit, signal)).rejects.toThrow("stale");
  expect(store.read().data.takes).toHaveLength(0);
  await store.flush();
});
test("storage conflict leaves the newer persisted draft untouched", async () => {
  const { store } = await setup(); await store.flush();
  const peer = new MusicStore(store.key); await peer.load();
  store.edit({ title: "latest" }); await store.flush();
  peer.edit({ title: "old" }); await peer.flush();
  expect(peer.read().status).toBe("conflict");
  const read = new MusicStore(store.key); await read.load();
  expect(read.read().data.pages.lyrics.draft.title).toBe("latest");
});

test("首发先于通知载入私有说明和器乐小样；首次读盘期间续改、关闭、重开不丢失", async () => {
  const brief = "Secret prompt：海边的纯音乐，风格：爵士，速度 ９６ BPM";
  const stop = subscribe(() => {
    const id = projects(snapshot("w"))!.sessions.s;
    const store = editor("w", "s", id);
    void store.load();
    bind(store, "");
    const { mode, pages, takes, preview, final } = store.read().data;
    expect(mode).toBe("instrumental");
    expect(pages[mode].draft).toMatchObject({ text: brief, style: "爵士", bpm: 96 });
    expect(takes).toHaveLength(1);
    expect(takes[0]).toMatchObject({ mode, id: 1, draft: pages[mode].draft });
    expect(takes[0].seed).not.toBe(937);
    expect(preview).toBe(1);
    expect(final).toBeUndefined();
  });
  const card = chatProject.create("w", "s", ` ${brief}\n`);
  stop();
  expect(card.title).toBe("音乐项目 1");
  expect(JSON.parse(snapshot("w")!)).toEqual({ projects: [card], sessions: { s: card.id } });
  expect(snapshot("w")).not.toContain("Secret prompt");
  const turn = chatProject.prepare("w", "s", card.id, "速度调到 108，曲风改成民谣");
  expect(turn.instruction).not.toMatch(/Secret prompt|海边|爵士/);
  await turn.apply({ op: "edit", style: "民谣", bpm: 108 }, signal);
  dispose();
  const reopened = editor("w", "s", card.id);
  await reopened.load();
  const { pages, takes } = reopened.read().data;
  expect(pages.instrumental.draft).toMatchObject({ text: brief, style: "民谣", bpm: 108 });
  expect(takes).toHaveLength(1);
  expect(takes[0].draft).toMatchObject({ text: brief, style: "爵士", bpm: 96 });
  reopened.move("past");
  expect(reopened.read().data.pages.instrumental.draft).toEqual(takes[0].draft);
  await reopened.flush();
});

test("歌曲灵感可直接续写副歌，保留简报、既有项目、成品和会话隔离", async () => {
  const previous = await setup();
  previous.store.arrange(); previous.store.select(1);
  const expected = previous.store.read().data;
  const brief = "写一首女声歌曲，BPM: 105，秘密主题";
  const { id } = chatProject.create("w", "s", brief);
  const store = editor("w", "s", id);
  bind(store, "");
  const song = store.read().data;
  expect(song.mode).toBe("idea");
  expect(song.takes[0]).toMatchObject({ mode: "idea", draft: { text: brief, bpm: 105 } });
  const turn = chatProject.prepare("w", "s", id, "把副歌改成：沿着海岸");
  expect(turn.instruction).toContain("chorus");
  expect(turn.instruction).not.toMatch(/秘密主题|沿着海岸/);
  await turn.apply({ op: "edit", text: "沿着海岸" }, signal);
  const { pages, mode } = store.read().data;
  expect(mode).toBe("lyrics");
  expect(pages.lyrics.draft.bpm).toBe(105);
  expect(pages.lyrics.draft.parts.map(p => p.text)).toEqual(["", "沿着海岸"]);
  expect(pages.idea.draft.text).toBe(brief);
  expect(snapshot("w")).not.toMatch(/秘密主题|沿着海岸/);
  await Promise.all([previous.store.flush(), store.flush()]);
  dispose();
  openProject("w", "s", previous.id);
  const prior = editor("w", "s", previous.id), other = editor("w", "other", id);
  await Promise.all([prior.load(), other.load()]);
  expect(prior.read().data).toEqual(expected);
  expect(other.read().data.takes).toEqual([]);
  expect(JSON.stringify(other.read().data)).not.toContain("秘密主题");
});

test("按本轮明确段号或唯一类型写入；多目标、冲突和越界不能回退到手选段", async () => {
  const { id, store } = await setup();
  const prepare = (text: string) => chatProject.prepare("w", "s", id, text);
  const parts = () => store.read().data.pages.lyrics.draft.parts;
  bind(store, "");
  await prepare("把第 １ 段改成第一句").apply({ op: "edit", text: "第一句" }, signal);
  await prepare("重写第二段").apply(edit, signal);
  expect(parts().map(p => p.text)).toEqual(["第一句", "updated"]);
  store.edit({ parts: [...parts(), part("chorus"), part("bridge")] });
  await prepare("rewrite the bridge").apply(edit, signal);
  expect(parts()[3].text).toEqual("updated");
  bind(store, parts()[0].id);
  const before = store.read().data;
  for (const request of ["改写副歌", "重写第0段", "改第33段", "第一段和第二段", "改第一、二段", "改第2段主歌", "改主歌和副歌", "改第几段？", "不要改第一段", "修改第一段第二句", "修改标题"]) {
    await expect(prepare(request).apply(edit, signal)).rejects.toThrow();
    expect(store.read().data).toBe(before);
  }
  const old = prepare("改第一段");
  bind(store, "");
  await expect(old.apply(edit, signal)).rejects.toThrow("stale");
  await expect(prepare("改歌词").apply(edit, signal)).rejects.toThrow();
  await expect(prepare("改副歌").apply({ ...edit, section: 2 }, signal)).rejects.toThrow();
  await expect(prepare("把第二段速度改为 95 BPM").apply({ op: "edit", bpm: 95 }, signal)).rejects.toThrow();
  expect(store.read().data).toBe(before);
  await prepare("把第3段改为“第一段的节奏”").apply({ op: "edit", text: "第一段的节奏" }, signal);
  expect(parts().map(p => p.text)).toEqual(["第一句", "updated", "第一段的节奏", "updated"]);
  await prepare("歌词不变，速度改成 99 BPM").apply({ op: "edit", bpm: 99 }, signal);
  expect(store.read().data.pages.lyrics.draft.bpm).toBe(99);
  await store.flush();
});

test("仅调参数不可夹带文本或改错速度；不支持的指令不能覆盖简报或制作成品", async () => {
  const { id } = chatProject.create("w", "s", "保密内容 instrumental 111 bpm");
  const store = editor("w", "s", id);
  await store.load();
  bind(store, "");
  const prepare = (text: string) => chatProject.prepare("w", "s", id, text);
  const before = store.read().data;
  for (const [request, command] of [
    ["只改速度到90 BPM", { ...edit, bpm: 90 }], ["改速度到90 BPM", { op: "edit", bpm: 92 }],
    ["改风格", { op: "edit", style: " " }], ["改成摇滚风格", { ...edit, style: "摇滚" }],
    ["改成 85 bpm 或 95 bpm", { op: "edit", bpm: 85 }], ["重写第二段", edit],
    ["改副歌", edit], ["速度改成160", { op: "edit", bpm: 130 }], ["改简报", { ...edit, submit: true }],
    ["看看当前速度", { op: "edit", bpm: 90 }], ["重写歌词", edit], ["改标题", edit],
  ] as const) {
    await expect(prepare(request).apply(command, signal)).rejects.toThrow();
    expect(store.read().data).toBe(before);
  }
  const old = prepare("改简报");
  const next = prepare("风格改成爵士");
  await expect(old.apply(edit, signal)).rejects.toThrow("stale");
  await expect(next.apply({ op: "edit", style: "爵士" }, AbortSignal.abort())).rejects.toThrow();
  await expect(next.apply({ op: "edit", style: "爵士" }, signal)).rejects.toThrow("stale");
  await prepare("把简报改成新场景").apply({ op: "edit", text: "新场景" }, signal);
  expect(store.read().data.pages.instrumental.draft.text).toBe("新场景");
  expect(store.read().data.takes).toEqual(before.takes);
  await store.flush();
});

test("无安全存储仍可在内存创作，过长说明不创建半成品或改变绑定", async () => {
  Object.defineProperty(globalThis, "isSecureContext", { value: false, configurable: true });
  for (const [text, mode, bpm] of [["写首歌，无人声，160 bpm", "instrumental", 130], ["钢琴配乐 60 BPM", "instrumental", 70],
    ["ambient BGM, no vocals", "instrumental", 80], ["2024 年的故事，唱 90 秒", "idea", 80]] as const) {
    const { id } = chatProject.create("w", "s", text);
    const store = editor("w", "s", id);
    await store.load();
    expect(store.read().status).toBe("memory");
    expect(store.read().data.takes[0]).toMatchObject({ mode, draft: { bpm, text } });
  }
  const before = snapshot("w");
  expect(() => chatProject.create("w", "s", "a".repeat(5001))).toThrow("brief_too_long");
  expect(snapshot("w")).toBe(before);
});
