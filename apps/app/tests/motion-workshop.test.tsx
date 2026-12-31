/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { MotionWorkshopBody } from "../src/react-app/shell/motion-workshop";

test("模板预览、目录选择、按行创建与重开", async () => {
  const video = { path: "/video", title: "旧片", projectId: "one" };
  const calls: unknown[] = [];
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<MotionWorkshopBody videos={[video]} busy={false} error={null}
    onClose={() => {}} onPick={async () => "/new"} onCreate={(...args) => calls.push(args)} onOpen={item => calls.push(item)} />); });
  const buttons = () => renderer.root.findAllByType("button");
  expect(buttons()[1]!.props.disabled).toBe(true);
  await act(async () => renderer.root.findByType("textarea").props.onChange({ target: { value: " 一\n\n二 " } }));
  expect(renderer.root.findAllByType("li")).toHaveLength(2);
  await act(async () => buttons()[0]!.props.onClick());
  expect(buttons()[1]!.props.disabled).toBe(false);
  buttons()[1]!.props.onClick();
  buttons()[2]!.props.onClick();
  expect(calls).toEqual([["/new", "一\n二"], video]);
  await act(async () => renderer.unmount());
});
