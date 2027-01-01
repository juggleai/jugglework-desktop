import { expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chatProject, projects, snapshot, Studio } from "../src/react-app/domains/three-d/plugin-entry";
import { currentChatImage, clearChatImages } from "../src/react-app/domains/three-d/chat-image";
import { projectPrompt, renameProject, selectProject, useProjectLibrary } from "../src/react-app/domains/three-d/project-library";
import type { ModelMedia } from "../src/react-app/domains/three-d/media";

test("3D 项目按工作区共享、按会话激活，失败时不改变当前项目", async () => {
  const values = new Map<string, string>();
  let full = false;
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (full) throw new Error("quota");
      values.set(key, value);
    },
  };
  const saved = ["window", "localStorage", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  let view: ReactTestRenderer | undefined;
  const state = new Map<string, ReturnType<typeof useProjectLibrary>>();
  function Probe({ ws, session }: { ws: string; session: string }) {
    state.set(ws + session, useProjectLibrary(ws, session));
    return null;
  }
  try {
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: new EventTarget() },
      localStorage: { configurable: true, value: storage },
      IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
    });
    await act(async () => { view = create(<><Probe ws="A" session="1" /><Probe ws="A" session="2" /><Probe ws="B" session="1" /></>); });
    expect(state.get("A1")?.current).toBeUndefined();
    await act(async () => { selectProject("A", "1", { title: " 星舟 " }); });
    const first = state.get("A1")!.current!;
    expect(first.title).toBe("星舟");
    expect(state.get("A2")?.library?.projects).toEqual([first]);
    expect(state.get("A2")?.scope).toBeUndefined();
    expect(state.get("B1")?.library?.projects).toEqual([]);
    expect(() => selectProject("B", "1", { id: first.id })).toThrow("missing");
    expect(() => selectProject("A", "2", { title: first.title })).toThrow("duplicate");
    expect(() => selectProject("A", "2", { title: "  " })).toThrow("name");
    full = true;
    expect(() => selectProject("A", "2", { id: first.id })).toThrow("quota");
    expect(state.get("A2")?.scope).toBeUndefined();
    full = false;
    await act(async () => { selectProject("A", "2", { id: first.id }); });
    expect(state.get("A2")?.scope).toBe(JSON.stringify(["A", first.id]));
    await act(async () => { selectProject("A", "1", { title: "新模型" }); });
    expect(state.get("A2")?.current?.id).toBe(first.id);
    expect(state.get("A1")?.scope).not.toBe(state.get("A2")?.scope);
    const before = state.get("A1")!.library!;
    await act(async () => { renameProject("A", first.id, "  Ship "); });
    expect(state.get("A1")?.library).toEqual({ sessions: before.sessions, projects: [before.projects[0], { ...before.projects[1], title: "Ship" }] });
    expect(state.get("A2")?.scope).toBe(JSON.stringify(["A", first.id]));
    expect(state.get("A2")?.current?.title).toBe("Ship");
    expect(() => renameProject("B", first.id, "Ship")).toThrow("missing");
    expect(() => renameProject("A", before.projects[0].id, "ship")).toThrow("duplicate");
    for (const bad of ["   ", "a\nb", "x".repeat(65)]) expect(() => renameProject("A", first.id, bad)).toThrow("name");
    await act(async () => { renameProject("A", first.id, "SHIP"); });
    full = true;
    expect(() => renameProject("A", first.id, "丢失")).toThrow("quota");
    const beforeFailure = snapshot("A");
    expect(() => chatProject.create("A", "1", "飞船")).toThrow("quota");
    expect(snapshot("A")).toBe(beforeFailure);
    expect(state.get("A2")?.current?.title).toBe("SHIP");
    full = false;
    await act(async () => {
      const card = chatProject.create("A", "1", "ship");
      expect(card.title).toBe("ship (2)");
      expect(card.description).toBe("ship");
      expect(projects(snapshot("A"))?.sessions).toEqual({ "1": card.id, "2": first.id });
    });
    expect(projectPrompt(state.get("A1")?.scope)).toBe("ship");
    expect(projectPrompt(state.get("A2")?.scope)).toBeUndefined();
    expect(state.get("B1")?.library?.projects).toEqual([]);
    await act(async () => { values.set([...values.keys()][0], "invalid"); window.dispatchEvent(new Event("storage")); });
    expect(state.get("A1")?.scope).toBeUndefined();
    expect(() => selectProject("A", "1", { title: "禁止覆盖" })).toThrow("storage");
    expect(() => renameProject("A", first.id, "禁止覆盖")).toThrow("storage");
    expect(() => chatProject.create("A", "1", "禁止覆盖")).toThrow("storage");
  } finally {
    await act(async () => view?.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("聊天新建 3D 项目只预填当前描述，切换时不带入文件、历史任务或上次输入", async () => {
  const saved = ["window", "localStorage", "indexedDB", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const cache = new QueryClient();
  const values = new Map<string, string>();
  let writes = 0;
  let view: ReactTestRenderer | undefined;
  const model = { providerID: "fixture", modelID: "test" };
  const previous = "artifacts/previous.glb";
  const previews: string[] = [];
  let submissions = 0;
  const model3d: ModelMedia = {
    models: async mode => ({ ok: true, models: [{ ref: model, mode, estimatedCny: 1 }] }),
    jobs: async () => ({ items: [{ id: "old", mode: "text-to-3d", status: "completed", createdAt: 1, model, artifact: { path: previous, bytes: 100 } }] }),
    assets: async () => ({ items: [], truncated: false }),
    preview: async path => { previews.push(path); throw new Error("fixture"); },
    generate: async () => { submissions++; throw new Error("unexpected submission"); },
  };
  function Session({ activePath }: { activePath: string }) {
    const { scope } = useProjectLibrary("ws", "session");
    return <Studio projectScope={scope} sample startSample full={{ client: { model3d }, workspaceId: "ws", workspaceRoot: "fixture", sessionId: "session", tree: null, activePath }} />;
  }
  async function waitForPrompt() {
    const end = Date.now() + 2000;
    while (!view!.root.findAllByType("textarea").length && Date.now() < end) await act(async () => { await Bun.sleep(5); });
    return view!.root.findByType("textarea");
  }
  try {
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: new EventTarget() },
      localStorage: { configurable: true, value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem(key: string, value: string) { writes++; values.set(key, value); },
      } },
      indexedDB: { configurable: true, value: undefined },
      IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
    });
    expect(() => chatProject.create("ws", "session", " \n ")).toThrow("name");
    const description = "星舟\n" + "蓝".repeat(1021) + "，保留尾部细节";
    const first = chatProject.create("ws", "session", description);
    expect(writes).toBe(1);
    expect(first.title).toHaveLength(64);
    expect(first.title).not.toContain("\n");
    expect(projects(snapshot("ws"))?.projects[0].description).toBe(description);
    const render = (path: string) => <QueryClientProvider client={cache}><Session activePath={path} /></QueryClientProvider>;
    await act(async () => { view = create(render("old.png")); });
    const input = await waitForPrompt();
    expect(input.props.value).toBe(description.slice(0, 1024));
    await act(async () => input.props.onChange({ target: { value: "手动编辑" } }));
    await act(async () => { renameProject("ws", first.id, "星舟一号"); });
    expect(view!.root.findByType("textarea").props.value).toBe("手动编辑");
    await act(async () => {
      view!.update(render("old.glb"));
      chatProject.create("ws", "session", "新的飞船");
    });
    expect((await waitForPrompt()).props.value).toBe("新的飞船");
    const second = projects(snapshot("ws"))!.projects[0];
    const prepare = (text: string) => chatProject.prepare("ws", "session", second.id, text);
    const signal = new AbortController().signal;
    expect(() => chatProject.prepare("ws", "other", second.id, "撤销")).toThrow();
    expect(() => prepare("不要新建项目").apply({op:"create",description:"错误项目"},signal)).toThrow();
    const stale = prepare("改成黄色");
    await act(async () => view!.root.findByType("textarea").props.onChange({target:{value:"手动更新"}}));
    expect(() => stale.apply({op:"prompt", description:"黄色"},signal)).toThrow();
    const edit = prepare("改为银色星舟");
    expect(edit.instruction).toContain("手动更新");
    await act(async () => { edit.apply({op:"prompt",description:"银色星舟"},signal); });
    expect(view!.root.findByType("textarea").props.value).toBe("银色星舟");
    expect(() => edit.apply({op:"prompt",description:"重放"},signal)).toThrow();
    expect(projects(snapshot("ws"))!.projects[0].description).toBe("银色星舟");
    await act(async () => { prepare("重命名为银翼").apply({op:"rename",title:"银翼"},signal); });
    const late = prepare("改为蓝色");
    await act(async () => { prepare("另建一个项目").apply({op:"create",description:"远航"},signal); });
    expect(() => late.apply({op:"prompt",description:"蓝色"},signal)).toThrow();
    const third = projects(snapshot("ws"))!.projects[0];
    await act(async () => { chatProject.prepare("ws", "session", third.id, "切换到银翼").apply({op:"switch",title:"银翼"},signal); });
    expect((await waitForPrompt()).props.value).toBe("银色星舟");
    expect(previews).toEqual([]);
    expect(submissions).toBe(0);
    await act(async () => { selectProject("ws", "session", { id: first.id }); });
    expect((await waitForPrompt()).props.value).toBe(description.slice(0, 1024));
    expect(previews).toEqual([]);
    await act(async () => view!.root.findByProps({ title: previous }).props.onClick());
    expect(previews).toEqual([previous]);
    expect(submissions).toBe(0);
    await act(async () => view!.unmount());
    view = undefined;
    const file = new Blob(["not stored in the library"], { type: "image/png" });
    const fromImage = chatProject.image("ws", "new", undefined, "", file);
    expect(fromImage.title.trim()).toBeTruthy();
    const raw = snapshot("ws");
    expect(currentChatImage(JSON.stringify(["ws", "new", fromImage.id]))?.file).toBe(file);
    expect(() => chatProject.image("ws", "new", first.id, "", file)).toThrow("stale_project");
    expect(chatProject.image("ws", "session", first.id, "另外的配文", file)).toEqual(projects(raw)!.projects.find(p => p.id === first.id)!);
    expect(snapshot("ws")).toBe(raw);
    expect(raw).not.toContain("not stored in the library");
    clearChatImages();
    expect(currentChatImage(JSON.stringify(["ws", "new", fromImage.id]))).toBeUndefined();
  } finally {
    await act(async () => view?.unmount());
    cache.clear();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
