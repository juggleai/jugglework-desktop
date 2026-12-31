/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { MotionWorkshopBody } from "../src/react-app/shell/motion-workshop";
import { MotionHandoffContext, useMotionHandoff } from "../src/components/chat/motion-handoff";

test("交接限定当前会话，修改文案或目录需重新授权", async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const calls: string[] = [];
  const source = { workspaceId: "ws", sessionId: "s", open: () => {} };
  function Probe() {
    expect(useMotionHandoff("ws", "s")).toBe(source.open);
    expect(useMotionHandoff("ws", "other")).toBeNull();
    expect(useMotionHandoff("other", "s")).toBeNull();
    return null;
  }
  let renderer!: ReactTestRenderer;
  try {
    await act(async () => { renderer = create(<MotionHandoffContext.Provider value={source}>
      <Probe />
      <MotionWorkshopBody handoff={{ jobId: "job", name: "demo.mp4", bytes: 1024 }} videos={[]} busy={false} error={null}
        onClose={() => {}} onPick={async () => "/new"} onCreate={(_, text) => calls.push(text)} onOpen={() => {}} />
    </MotionHandoffContext.Provider>); });
    const pick = () => act(async () => renderer.root.findAllByType("button")[0]!.props.onClick());
    const authorize = () => act(async () => renderer.root.findByType("input").props.onChange({ target: { checked: true } }));
    const edit = (value: string) => act(async () => renderer.root.findByType("textarea").props.onChange({ target: { value } }));
    const submit = () => renderer.root.findAllByType("button")[1]!.props.onClick({ preventDefault() {} });
    await pick();
    submit();
    await authorize();
    await pick();
    submit();
    await authorize();
    await edit("字".repeat(97));
    expect(renderer.root.findByType("input").props.disabled).toBe(true);
    await edit("指定文案");
    submit();
    expect(calls).toEqual([]);
    await authorize();
    submit();
    expect(calls).toEqual(["指定文案"]);
  } finally {
    await act(async () => renderer?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
