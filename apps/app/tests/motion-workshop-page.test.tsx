/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { MotionWorkshopPage } from "../src/react-app/shell/motion-workshop-page";
import { MotionWorkshopBody } from "../src/react-app/shell/motion-workshop";

const props = {
  videos: [
    { title: "春游", path: "/Movies/Trip", projectId: "a" },
    { title: "读书", path: "/Movies/Books", projectId: "b" },
  ],
  busy: false, error: null, onOpen: () => {}, onCreate: () => {},
};

test("按标题和路径搜索，重开原工程", async () => {
  let view!: ReactTestRenderer;
  let opened;
  await act(async () => { view = create(<MotionWorkshopPage {...props} onOpen={video => { opened = video; }} />); });
  const search = (value: string) => act(async () => {
    view.root.findByType("input").props.onChange({ target: { value } });
  });
  await search("春游");
  expect(view.root.findByType("li").findByProps({ title: "/Movies/Trip" }).children).toEqual(["/Movies/Trip"]);
  await search(" books ");
  view.root.findByType("li").findByType("button").props.onClick();
  expect(opened).toBe(props.videos[1]);
  await search("不存在");
  expect(view.root.findAllByType("li")).toHaveLength(0);
  await act(async () => view.unmount());
});

test("切换预览不创建，确认传入逐行文案，独立新建不沿用模板", async () => {
  let view!: ReactTestRenderer;
  const calls: string[] = [];
  await act(async () => { view = create(<MotionWorkshopPage {...props} videos={[]} onCreate={text => calls.push(text)} />); });
  const button = (name: string) => view.root.findAllByType("button").find(node =>
    node.children.includes(name) || node.findAllByType("span").some(span => span.children.includes(name)))!;
  expect(view.root.findAllByType("li")).toHaveLength(0);
  await act(async () => button("读书会邀请").props.onClick());
  await act(async () => button("旅行短片").props.onClick());
  expect(calls).toEqual([]);
  const scenes = view.root.findByType("ol").findAllByType("li").map(item => item.findAllByType("span").at(-1)!.children.join(""));
  expect(scenes[0]).toBe("清晨，坐上第一班车");
  button("使用模板").props.onClick();
  button("新建视频").props.onClick();
  expect(calls).toEqual([scenes.join("\n"), ""]);
  await act(async () => view.unmount());
});

test("忙时禁用创建与重开并显示错误", async () => {
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<MotionWorkshopPage {...props} busy error="无法打开工程" />); });
  expect(view.root.findByProps({ role: "alert" }).children).toEqual(["无法打开工程"]);
  expect(view.root.findAllByType("button").filter(node => node.props.disabled)).toHaveLength(3);
  await act(async () => view.unmount());
});

test("弹窗保留空白和多行预填，聊天文字及视频交接优先", async () => {
  for (const [initialTemplate, handoff, expected] of [
    ["", null, ""], ["一\n二", null, "一\n二"], ["模板", { text: "聊天" }, "聊天"],
    ["模板", { jobId: "j", name: "clip.mp4", bytes: 123 }, "我的视频"],
  ] as const) {
    let view!: ReactTestRenderer;
    await act(async () => { view = create(<MotionWorkshopBody {...props} initialTemplate={initialTemplate}
      handoff={handoff} onPick={async () => null} onClose={() => {}} />); });
    expect(view.root.findByType("textarea").props.value).toBe(expected);
    await act(async () => view.unmount());
  }
});
