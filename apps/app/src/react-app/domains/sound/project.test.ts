// @ts-ignore -- Colocated tests execute in Bun.
import { afterEach, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { bind, chatProject, dispose, editor, hydrate, projects, selectProject, snapshot, storageStatus, subscribe, type Draft } from "./project";
import { loadHistory } from "./project-storage";

afterEach(dispose);

function browserStorage(secure = true) {
  const index = new Map<string, string>();
  const globals = {
    indexedDB: new IDBFactory(), isSecureContext: secure,
    localStorage: { getItem: (key: string) => index.get(key) ?? null, setItem: (key: string, value: string) => index.set(key, value) },
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    restoreGlobals.push(() => prior ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  return index;
}

const restoreGlobals: (() => void)[] = [];
afterEach(() => { for (const restore of restoreGlobals.splice(0).reverse()) restore(); });

function request<T>(r: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

const signal = new AbortController().signal;
function setup() {
  const { id } = chatProject.create("w", "s", "私密首句");
  const state = editor("w", "s", id);
  const calls: { op: string; args: Record<string, unknown>; signal: AbortSignal }[] = [];
  const actions = {
    context: () => "可选别名 B",
    async run(op: string, args: Record<string, unknown>, signal: AbortSignal) {
      calls.push({ op, args, signal });
      return "等待面板确认";
    },
  };
  const off = bind("w", "s", id, actions);
  const prepare = (text: string) => chatProject.prepare("w", "s", id, text);
  const apply = (text: string, command: unknown) => prepare(text).apply(command, signal);
  return { id, state, calls, actions, off, prepare, apply };
}

test("project ABI publishes only cards and session bindings; editors and selections are isolated", () => {
  let count = 0;
  const off = subscribe(() => count++);
  const { id, state } = setup();
  const raw = snapshot("w");
  state.patch({ text: "私密文案" });
  state.select("私密候选");
  state.commit("手调");
  expect(count).toBe(1);
  expect(snapshot("w")).toBe(raw);
  expect(raw).not.toContain("私密");
  expect(projects(raw)?.sessions.s).toBe(id);
  expect(() => selectProject("other", "s", id)).toThrow();
  expect(selectProject("w", "another", id).id).toBe(id);
  expect(editor("w", "another", id).get().draft.text).toBe("");
  expect(editor("w", "another", id).get().selectedCandidateId).toBeUndefined();
  expect(editor("w", "s", id)).toBe(state);
  off();
  const second = chatProject.create("w", "s", "新项目");
  expect(count).toBe(2);
  expect(projects(snapshot("w"))?.sessions).toEqual({ s: second.id, another: id });
  expect(projects("invalid")).toBeNull();
  expect(projects('{"projects":[],"sessions":{"s":"missing"}}')).toBeNull();
  dispose();
  expect(snapshot("w")).toBeNull();
  expect(editor("w", "s", id).get().versions).toHaveLength(0);
});

test("typing coalesces; immutable snapshots, stable subscriptions and duplicate request suppression", () => {
  const { state } = setup();
  const { patch, commit, get, subscribe, select } = state;
  let count = 0;
  const off = subscribe(() => count++);
  const before = get();
  patch({ speed: 1 });
  commit("空操作");
  expect(get()).toBe(before);
  patch({ text: "a" });
  patch({ text: "abc" });
  expect(get().revision).toBe(0);
  commit("输入");
  const first = get();
  expect(first.versions).toHaveLength(1);
  expect(first.versions[0].draft.text).toBe("abc");
  expect(() => { first.versions[0].draft.text = "mutated"; }).toThrow();
  expect(() => first.versions.pop()).toThrow();
  expect(count).toBe(3);
  off();
  select("B");
  commit("首次提交", "request-1");
  expect(first.versions[0].requestId).toBeUndefined();
  expect(get().versions[0]).toEqual({ ...first.versions[0], requestId: "request-1" });
  commit("再生成", "request-2");
  patch({ speed: 0.9 });
  const pending = get();
  commit("重复回调", "request-1");
  expect(get()).toBe(pending);
  expect(get().versions.map(v => v.requestId)).toEqual(["request-1", "request-2"]);
  expect(get().revision).toBe(3);
  expect(count).toBe(3);
});

test("navigation invalidates late turns without recording defaults or empty prepares", async () => {
  const { state, prepare, apply } = setup();
  const key = JSON.stringify(["demo", "only"]);
  state.defaultModel(key, "mp3");
  const late = prepare("改成 0.8");
  state.navigate("voice-design");
  state.defaultModel(key, "wav");
  state.navigate("text-to-speech");
  state.defaultModel(key, "mp3");
  await expect(late.apply({ op: "edit", patch: { speed: 0.8 } }, signal)).rejects.toThrow("stale_edit");
  expect(await apply("去克隆", { op: "edit", mode: "voice-clone" })).toContain("已切换页面");
  prepare("看看参数");
  expect(state.get().revision).toBe(0);
  state.patch({ sampleText: "录音试听" });
  state.defaultModel(key, "wav");
  state.navigate("voice-design");
  expect(state.get().versions).toHaveLength(1);
  expect(state.get().draft.sampleText).toBe("");
  state.navigate("voice-clone");
  expect(state.get().draft).toMatchObject({ sampleText: "录音试听", modelKey: key });
  state.undo();
  expect(state.get().draft).toMatchObject({ mode: "voice-clone", sampleText: "", modelKey: key });
});

test("cross-page undo and redo survive navigation, generation and encrypted restart", async () => {
  browserStorage();
  const { state, id, apply, prepare } = setup();
  const args = ["w", "s", id] as const;
  await hydrate(...args);
  state.patch({ text: "正文", voiceRef: "A", modelKey: JSON.stringify(["demo", "speech"]) });
  state.navigate("voice-clone");
  state.patch({ sampleText: "克隆" });
  state.navigate("voice-design");
  state.patch({ sampleText: "设计" });
  state.navigate("text-to-speech");
  const clean = state.get().versions;
  expect(clean).toHaveLength(3);
  for (const mode of ["voice-clone", "voice-design", "text-to-speech"] as const) {
    state.navigate(mode);
    prepare("不修改");
  }
  expect(state.get().versions).toBe(clean);
  expect(state.get().draft).toMatchObject({ text: "正文", voiceRef: "A" });
  await apply("改设计", { op: "edit", mode: "voice-design", patch: { sampleText: "新设计" } });
  state.navigate("voice-clone");
  state.commit("试听", "clone-request");
  expect(state.get().versions[3].requestId).toBeUndefined();
  expect(state.get().versions[4]).toMatchObject({ requestId: "clone-request", draft: { sampleText: "克隆" } });
  state.undo();
  expect(state.get().draft).toMatchObject({ mode: "voice-design", sampleText: "设计" });
  state.navigate("text-to-speech");
  state.commit("配音", "speech-request");
  expect(await hydrate(...args)).toBe(true);
  dispose();
  expect(await hydrate(...args)).toBe(true);
  const reopened = editor(...args);
  reopened.navigate("voice-clone");
  reopened.redo();
  expect(reopened.get().draft).toMatchObject({ mode: "voice-design", sampleText: "新设计" });
  reopened.undo();
  reopened.navigate("voice-clone");
  expect(reopened.get().draft.sampleText).toBe("克隆");
  reopened.navigate("voice-design");
  expect(reopened.get().draft.sampleText).toBe("设计");
});

test("V5 + partial restore produces V6, undo/redo follow edits, not generation or history order", async () => {
  const { state, apply, calls } = setup();
  for (let i = 1; i <= 5; i++) {
    state.patch({ text: `第${i}稿`, speed: 0.5 + i / 10 });
    state.commit("手调", `r${i}`);
  }
  state.select("B");
  await apply("仅恢复第二版语速", { op: "restore", id: 2, fields: ["speed"] });
  expect(state.get().versions[5]).toMatchObject({ id: 6, draft: { speed: 0.7, text: "第5稿" } });
  expect(state.get().versions[5].requestId).toBeUndefined();
  state.commit("生成", "r6");
  state.commit("再生成", "r7");
  await apply("撤销", { op: "undo" });
  expect(state.get().draft.speed).toBe(1);
  await apply("重做", { op: "redo" });
  expect(state.get().draft.speed).toBe(0.7);
  state.undo();
  state.restore(1);
  const restored = state.get();
  state.redo();
  expect(state.get()).toBe(restored);
  expect(restored.selectedCandidateId).toBe("B");
  expect(restored.draft).toEqual(restored.versions[0].draft);
  expect(restored.versions.map(v => v.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  expect(restored.versions[4].requestId).toBe("r5");
  expect(calls).toHaveLength(0);
});

test("reject unknown and clone-only fields at the manual boundary before publishing anything", () => {
  const { state } = setup();
  const original = state.get();
  for (const patch of [{ referenceText: "原文" }, { sampleRef: "handle" }, { consent: true },
    { modelKey: "provider/model" }, { modelKey: '["id"]' }, { speed: NaN }, { candidateCount: 1.2 }]) {
    expect(() => state.patch({ text: "不得写入", ...patch } as Partial<Draft>)).toThrow();
  }
  expect(state.get()).toBe(original);
});

test("prepare flushes manual input; no private fields in instruction, index or receipt", async () => {
  const { state, prepare } = setup();
  state.patch({ modelKey: JSON.stringify(["私密提供商", "私密模型"]), voiceRef: "私密音色", text: "私密正文",
    description: "私密描述", sampleText: "私密试听句", speed: 0.8 });
  state.select("私密候选");
  const turn = prepare("私密消息");
  expect(turn.instruction).toContain("可选别名 B");
  expect(turn.instruction).toContain('"speed":0.8');
  expect(turn.instruction).not.toContain("私密");
  expect(state.get().versions).toHaveLength(1);
  const result = await turn.apply({ op: "edit", patch: { text: "私密新稿" } }, signal);
  expect(result).not.toContain("私密");
  expect(result).toContain("V2");
  expect(snapshot("w")).not.toContain("私密");
  expect(state.get().draft.speed).toBe(0.8);
});

test("paragraph patches require an explicit matching target, never overwrite a long draft", async () => {
  const { state, apply } = setup();
  const prefix = "长文".repeat(9000) + "\r\n \r\n";
  state.patch({ text: prefix + "旧\n末段\n" });
  const edit = { op: "edit", paragraph: { id: 2, text: "新" }, patch: { speed: 1.1 } };
  await apply("把第二段改为新，调整语速", edit);
  expect(state.get().draft.text).toBe(prefix + "新\n末段\n");
  expect(state.get().versions).toHaveLength(2);
  const before = state.get();
  for (const text of ["改文案", "请改第3段", "修改第1段和第二段"]) await expect(apply(text, edit)).rejects.toThrow();
  await expect(apply("改第二段", { op: "edit", patch: { text: "全文替换" } })).rejects.toThrow();
  await expect(apply("改第4段", { ...edit, paragraph: { id: 4, text: "越界" } })).rejects.toThrow();
  expect(state.get()).toBe(before);
  await apply("改最后一段", { op: "edit", paragraph: { id: 3, text: "结尾" } });
  expect(state.get().draft.text).toBe(prefix + "新\n结尾\n");
});

test("invalid commands are atomic and consume the turn even on validation failure", async () => {
  const { prepare, state, calls } = setup();
  const before = state.get();
  const valid = { op: "edit", patch: { speed: 0.9 } };
  for (const bad of [null, [valid], { ...valid, requestId: "attacker" }, { ...valid, submit: "save" },
    { ...valid, submit: "preview" }, { op: "edit", patch: { speed: 99, text: "坏数据" } },
    { op: "edit", patch: { format: "exe" } }, { op: "edit", patch: { language: "../../file" } },
    { op: "edit", patch: { voiceRef: "private" } },
    { op: "edit", mode: "voice-design", patch: { text: "跨模式" } }, { op: "edit", patch: { mode: null } },
    { op: "edit", mode: "voice-clone", patch: { referenceText: "录音原文" } },
    { op: "restore", id: 3 }, { op: "undo", submit: "speech" }, { op: "remove_voice", id: "B", consent: true },
    { op: "export", id: "../bad" }, { op: "sample", path: "record.wav" }, { op: "compare", left: 1 },
    { op: "save", name: "a/b" }, { op: "speech", id: "other" }, { op: "other" }]) {
    const turn = prepare("立即生成");
    await expect(turn.apply(bad, signal)).rejects.toThrow();
    await expect(turn.apply(valid, signal)).rejects.toThrow("used_command");
  }
  expect(state.get()).toBe(before);
  expect(calls).toHaveLength(0);
});

test("editing away and back, candidate replacement, context drift and supersession invalidate old plans", async () => {
  const { prepare, state, calls, actions } = setup();
  for (const change of [() => { state.patch({ text: "输入中" }); state.patch({ text: "" }); },
    () => { state.select("B"); state.select(undefined); }, () => { actions.context = () => "模型已变"; },
    () => prepare("下一轮")]) {
    const turn = prepare("改完再生成");
    change();
    await expect(turn.apply({ op: "edit", patch: { speed: 1.2 }, submit: "speech" }, signal)).rejects.toThrow("stale_edit");
  }
  expect(state.get().draft.speed).toBe(1);
  expect(calls).toHaveLength(0);
});

test("stale bindings, switch away/back, abort and disposal cannot run late commands", async () => {
  const { id, prepare, actions, calls, off } = setup();
  const cmd = { op: "speech" };
  const old = prepare("生成");
  bind("w", "s", id, actions);
  off();
  await expect(old.apply(cmd, signal)).rejects.toThrow();
  const switched = prepare("生成");
  chatProject.create("w", "s", "另一项目");
  selectProject("w", "s", id);
  expect(() => prepare("生成")).toThrow("missing_editor");
  bind("w", "s", id, actions);
  await expect(switched.apply(cmd, signal)).rejects.toThrow();
  const canceled = prepare("生成");
  await expect(canceled.apply(cmd, AbortSignal.abort())).rejects.toThrow();
  await expect(canceled.apply(cmd, signal)).rejects.toThrow("used_command");
  const closed = prepare("生成");
  dispose();
  await expect(closed.apply(cmd, signal)).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

test("discussion, quoted or negated generation never reach the UI; edits survive a refused submit", async () => {
  const { apply, calls, state } = setup();
  for (const text of ["语速慢一点会怎样", "不要生成", "先别合成", "如果生成配音呢？", "能否生成", "只改文案", "试听已有声音",
    "改稿为“现在生成配音”", "文案：再生成一版", "假如没问题，再生成", "don't generate speech"]) {
    expect(await apply(text, { op: "speech" })).toContain("未提交");
  }
  await apply("改为0.9，先不生成", { op: "edit", patch: { speed: 0.9 }, submit: "speech" });
  expect(state.get().draft.speed).toBe(0.9);
  expect(calls).toHaveLength(0);
});

test("submit intent goes to the panel once, before any request is registered; remount aborts confirmation", async () => {
  const { state, prepare, calls, off } = setup();
  const turn = prepare("把语速改为 0.9，再生成一版");
  const cmd = { op: "edit", mode: "text-to-speech", patch: { speed: 0.9 }, submit: "speech" };
  const result = turn.apply(cmd, signal);
  await expect(turn.apply(cmd, signal)).rejects.toThrow("used_command");
  expect(await result).toBe("等待面板确认");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ op: "speech", args: {} });
  expect(state.get().versions).toHaveLength(1);
  expect(state.get().versions[0].requestId).toBeUndefined();
  off();
  expect(calls[0].signal.aborted).toBe(true);
});

test("a synchronous manual change during publication cannot be submitted on behalf of the old turn", async () => {
  const { state, calls, apply } = setup();
  const stop = state.subscribe(() => {
    stop();
    state.patch({ text: "右侧新输入" });
  });
  await expect(apply("调速，再生成", { op: "edit", patch: { speed: 0.9 }, submit: "speech" })).rejects.toThrow("stale_edit");
  expect(state.get().draft.text).toBe("右侧新输入");
  expect(state.get().versions[0].draft.text).toBe("");
  expect(calls).toHaveLength(0);
});

test("invalid partial restore cannot save a pending draft or change undo history", async () => {
  const { state, apply } = setup();
  await apply("设置语言", { op: "edit", patch: { language: "zh-CN" } });
  state.patch({ text: "未提交输入" });
  const before = state.get();
  expect(() => state.restore(1, [])).toThrow();
  expect(() => state.restore(1, ["speed", "speed"])).toThrow();
  expect(() => state.restore(1, ["referenceText" as keyof Draft])).toThrow();
  expect(state.get()).toBe(before);
  state.undo();
  expect(state.get().draft).toMatchObject({ text: "", language: "zh-CN" });
  state.redo();
  expect(state.get().draft.text).toBe("未提交输入");
});

test("design, clone and scoped panel actions use the allowlist; selection stays separate from playback", async () => {
  const { state, apply, calls } = setup();
  await apply("先写描述", { op: "edit", mode: "voice-design", patch: { description: "低沉", sampleText: "早安" } });
  await apply("用这句话生成两个版本试听。", { op: "edit", patch: { candidateCount: 2 }, submit: "preview" });
  expect(state.get().draft.candidateCount).toBe(2);
  await apply("切换克隆", { op: "edit", patch: { mode: "voice-clone", sampleText: "你好" } });
  await apply("生成克隆试听", { op: "preview" });
  const before = state.get();
  const commands = [{ op: "sample" }, { op: "select_candidate", id: "B" }, { op: "compare", left: 1, right: 2 },
    { op: "save", id: "B", name: "山谷" }, { op: "select_voice", id: "v1" }, { op: "export", id: "work1" },
    { op: "cancel", id: "job1" }, { op: "remove_voice", id: "v1" }];
  for (const command of commands) await apply("操作面板", command);
  expect(calls.map(({ op, args }) => ({ op, ...args }))).toEqual([{ op: "preview" }, { op: "preview" }, ...commands]);
  expect(state.get()).toBe(before);
});

test("encrypted restart hydrates the existing editor and preserves history, requests and redo but no transient data", async () => {
  const index = browserStorage();
  const { state, id } = setup();
  const args = ["w", "s", id] as const;
  expect(await hydrate(...args)).toBe(true);
  state.patch({ text: "私密正文", description: "私密描述", sampleText: "私密试听" });
  state.commit("私密标签");
  state.commit("提交", "私密请求");
  state.patch({ speed: 0.9 });
  state.commit("手调");
  state.undo();
  state.select("私密选择");
  state.patch({ text: "尚未提交" });
  expect(storageStatus(...args)).toBe("saving");
  expect(await hydrate(...args)).toBe(true);
  expect(JSON.stringify([...index])).not.toContain("私密");
  expect(JSON.stringify([...index])).not.toContain("尚未提交");
  const db = await request(indexedDB.open("jugglework-sound-history"));
  const row = await request(db.transaction("projects").objectStore("projects").get(JSON.stringify(args)));
  db.close();
  expect(Object.keys(row).sort()).toEqual(["ciphertext", "iv", "key", "revision"]);
  expect(row.key.extractable).toBe(false);
  expect(row.key.algorithm.name).toBe("AES-GCM");
  expect(row.iv.byteLength).toBe(12);
  expect(new TextDecoder().decode(row.ciphertext)).not.toContain("私密");
  dispose();
  expect(projects(snapshot("w"))?.sessions.s).toBe(id);
  const restored = editor(...args);
  const seen: string[] = [];
  restored.subscribe(() => seen.push(storageStatus(...args)));
  expect(await Promise.all([hydrate(...args), hydrate(...args)])).toEqual([true, true]);
  expect(seen).toEqual(["loading", "ready"]);
  expect(editor(...args)).toBe(restored);
  expect(restored.get().draft.text).toBe("私密正文");
  expect(restored.get().versions).toEqual(state.get().versions);
  expect(restored.get().selectedCandidateId).toBeUndefined();
  expect(Object.isFrozen(restored.get().versions[0].draft)).toBe(true);
  restored.redo();
  expect(restored.get().draft.speed).toBe(0.9);
  dispose(); // Reopen while the redo write is still queued.
  expect(await hydrate(...args)).toBe(true);
  expect(editor(...args).get().draft.speed).toBe(0.9);
});

test("a competing writer wins once; stale state stays editable without overwriting the stored revision", async () => {
  browserStorage();
  const { state, id } = setup();
  const args = ["w", "s", id] as const;
  expect(await hydrate(...args)).toBe(true);
  const peer = await loadHistory(JSON.stringify(args));
  const draft = { ...state.get().draft, text: "另一窗口" };
  expect(await peer.save(1, { versions: [{ id: 1, draft, label: "手调", createdAt: 1 }], past: [0], future: [] })).toBe(true);
  state.patch({ text: "本地输入" });
  state.commit("编辑");
  state.commit("再次提交", "r1");
  expect(await hydrate(...args)).toBe(false);
  expect(storageStatus(...args)).toBe("conflict");
  expect(state.get().draft.text).toBe("本地输入");
  dispose();
  const loading = hydrate(...args);
  editor(...args).patch({ text: "加载时输入" });
  expect(await loading).toBe(false);
  expect(storageStatus(...args)).toBe("conflict");
  expect(editor(...args).get().draft.text).toBe("加载时输入");
  dispose();
  expect(await hydrate(...args)).toBe(true);
  expect(editor(...args).get().draft.text).toBe("另一窗口");
});

test("copied or damaged ciphertext cannot hydrate or be silently replaced", async () => {
  browserStorage();
  const { state, id } = setup();
  const args = ["w", "s", id] as const;
  await hydrate(...args);
  state.patch({ text: "第一会话" });
  state.commit("版本");
  expect(await hydrate(...args)).toBe(true);
  dispose();
  const db = await request(indexedDB.open("jugglework-sound-history"));
  const store = () => db.transaction("projects", "readwrite").objectStore("projects");
  const row = await request(store().get(JSON.stringify(args)));
  const otherScopes: [string, string, string][] = [["w", "other", id], ["other", "s", id], ["w", "s", "other"]];
  for (const other of otherScopes) {
    await request(store().put(row, JSON.stringify(other)));
    expect(await hydrate(...other)).toBe(false);
    expect(editor(...other).get().versions).toHaveLength(0);
  }
  new Uint8Array(row.ciphertext)[0] ^= 1;
  await request(store().put(row, JSON.stringify(args)));
  expect(await hydrate(...args)).toBe(false);
  expect(storageStatus(...args)).toBe("memory");
  editor(...args).patch({ text: "内存输入" });
  editor(...args).commit("本地");
  expect(await hydrate(...args)).toBe(false);
  expect((await request(store().get(JSON.stringify(args)))).ciphertext).toEqual(row.ciphertext);
  db.close();
});

test("insecure contexts and blocked IDB have no plaintext fallback", async () => {
  const index = browserStorage(false);
  const { id, state } = setup();
  expect(await hydrate("w", "s", id)).toBe(false);
  expect(storageStatus("w", "s", id)).toBe("memory");
  state.patch({ text: "私密稿件" });
  state.commit("手调");
  expect(state.get().versions).toHaveLength(1);
  expect(await indexedDB.databases()).toHaveLength(0);
  expect(JSON.stringify([...index])).not.toContain("私密");
  dispose();
  Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, get() { throw Error("blocked"); } });
  expect(await hydrate("w", "s", id)).toBe(false);
  expect(storageStatus("w", "s", id)).toBe("memory");
  expect(editor("w", "s", id).get().versions).toHaveLength(0);
});
