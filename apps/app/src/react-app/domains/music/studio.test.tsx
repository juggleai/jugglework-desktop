// @ts-ignore -- Colocated tests execute in Bun.
import { expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { chatProject, dispose, editor } from "./project";
import { Studio } from "./studio";
import { Player } from "./player";

test("非空首发直接渲染项目 A/B 波形并可播放，无弹窗；聊天改副歌不替换试听", async () => {
  const globals = ["localStorage", "IS_REACT_ACT_ENVIRONMENT", "isSecureContext"].map(key =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const index = new Map<string, string>();
  let ui: ReactTestRenderer | undefined;
  try {
    const localStorage = { getItem: (k: string) => index.get(k) ?? null, setItem: (k: string, v: string) => index.set(k, v) };
    for (const [key, value] of Object.entries({ localStorage, IS_REACT_ACT_ENVIRONMENT: true, isSecureContext: false })) {
      Object.defineProperty(globalThis, key, { value, configurable: true });
    }
    const brief = "写一首温暖的女声歌曲，120 BPM";
    const { id } = chatProject.create("workspace", "session", brief);
    await act(() => { ui = create(<Studio workspaceId="workspace" sessionId="session" projectScope={JSON.stringify(["workspace", id])} />); });
    const root = ui!.root;
    const take = editor("workspace", "session", id).read().data.takes[0];
    const player = () => root.findByType(Player).props;
    expect(player().a).toMatchObject({ variant: 0, bpm: 120, seed: take.seed });
    expect(player().b).toMatchObject({ variant: 1, bpm: 120, seed: take.seed });
    expect(root.findAllByType("textarea").some(t => t.props.value === brief)).toBe(true);
    expect(JSON.stringify(ui!.toJSON())).toMatch(/仅器乐，无人声|no vocals/);
    expect(root.findAllByProps({ role: "dialog" })).toHaveLength(0);
    const play = () => root.findByProps({ className: "jmp-play" });
    const deadline = Date.now() + 12000;
    while (play().props.disabled && Date.now() < deadline) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
    }
    expect(play().props.disabled).toBe(false);
    expect(root.findByProps({ className: "jmp-time" }).children.join("")).toBe("0:00 / 0:16");
    await act(async () => {
      const turn = chatProject.prepare("workspace", "session", id, "副歌改为：沿着海岸");
      await turn.apply({ op: "edit", text: "沿着海岸" }, new AbortController().signal);
    });
    expect(root.findAllByType("textarea").map(t => t.props.value)).toContain("沿着海岸");
    expect(play().props.disabled).toBe(false);
    expect(player().a.seed).toBe(take.seed);
  } finally {
    await act(() => ui?.unmount());
    dispose();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}, 20000);
