/** @jsxImportSource react */
import { expect, jest, mock, spyOn, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { JuggleWorkServerError, type MotionReferenceJob } from "../src/app/lib/jugglework-server";
import { MotionReferenceReview, type MotionReferenceClient } from "../src/react-app/shell/motion-reference-review";

const review: MotionReferenceJob = {
  id: "ref", revision: 3, state: "review", totalFrames: 90, aspectRatio: "16:9", cuts: [30, 60], thumbnails: ["shot-1.jpg"],
};

function setup(overrides: Partial<MotionReferenceClient> = {}) {
  const client = {
    motionReferenceCreate: mock(async () => ({ id: review.id })),
    motionReferenceList: mock(async () => ({ jobs: [review] })),
    motionReferenceGet: mock(async () => review),
    motionReferenceCancel: mock(async () => undefined),
    motionReferenceSaveCuts: mock(async (_id, body) => ({ ...review, ...body, revision: body.revision + 1 })),
    motionReferenceMedia: mock(async () => new Blob(["media"])),
    ...overrides,
  } satisfies MotionReferenceClient;
  const onContinue = mock(() => undefined);
  let view: ReactTestRenderer;
  return {
    client, onContinue,
    mount: () => act(async () => { view = create(<MotionReferenceReview client={client} busy={false} onContinue={onContinue} />); }),
    unmount: () => act(async () => view.unmount()),
    click: async (label: string) => { await act(async () => button(label).props.onClick()); },
    open: () => act(async () => view.root.findByType("ul").findAllByType("button")[0].props.onClick()),
    input: (type: string) => view.root.findAllByType("input").find(node => node.props.type === type)!,
    submit: () => act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} })),
    json: () => JSON.stringify(view.toJSON()),
    button,
  };
  function button(label: string) {
    return view.root.findAllByType("button").find(node => node.children.join("") === label || node.props["aria-label"] === label)!;
  }
}

test("lists existing jobs, previews media, edits and undoes cuts, then hands off the saved revision", async () => {
  const ui = setup();
  const revoke = spyOn(URL, "revokeObjectURL");
  try {
    await ui.mount();
    await ui.open();
    expect(ui.client.motionReferenceGet).toHaveBeenCalledWith("ref", expect.any(AbortSignal));
    expect(ui.client.motionReferenceMedia).toHaveBeenCalledWith("ref", "source", expect.any(AbortSignal));
    expect(ui.client.motionReferenceMedia).toHaveBeenCalledWith("ref", "shot-1.jpg", expect.any(AbortSignal));
    expect(ui.json()).toContain("blob:");
    await ui.click("下一帧");
    expect(ui.input("range").props.value).toBe(1);
    await ui.click("添加切点");
    await ui.click("删除第 30 帧切点");
    await ui.click("撤销");
    await ui.click("确认切点并继续创建");
    expect(ui.client.motionReferenceSaveCuts).toHaveBeenCalledWith("ref", { revision: 3, cuts: [1, 30, 60] }, expect.any(AbortSignal));
    expect(ui.onContinue).toHaveBeenCalledWith({ id: "ref", revision: 4 });
  } finally {
    await ui.unmount();
    expect(revoke.mock.calls.length).toBeGreaterThanOrEqual(2);
    revoke.mockRestore();
  }
});

test("a newer server revision does not overwrite the local draft, and a rejected save cannot open creation", async () => {
  let current = review;
  const save = mock(async () => { throw new JuggleWorkServerError(409, "motion_reference_conflict", "切点版本已变更"); });
  const ui = setup({ motionReferenceGet: async () => current, motionReferenceSaveCuts: save });
  try {
    await ui.mount();
    await ui.open();
    await ui.click("删除第 30 帧切点");
    await ui.click("确认切点并继续创建");
    expect(ui.json()).toContain("切点版本已变更");
    expect(ui.onContinue).not.toHaveBeenCalled();
    current = { ...review, revision: 4, cuts: [15] };
    await ui.click("刷新任务");
    expect(ui.json()).toContain("你的草稿仍保留");
    expect(ui.button("删除第 60 帧切点")).toBeDefined();
    expect(ui.button("删除第 15 帧切点")).toBeUndefined();
    expect(ui.button("确认切点并继续创建").props.disabled).toBe(true);
    await ui.click("保留草稿并采用新版本");
    await ui.click("确认切点并继续创建");
    expect(save).toHaveBeenLastCalledWith("ref", { revision: 4, cuts: [60] }, expect.any(AbortSignal));
  } finally { await ui.unmount(); }
});

test("imports an MP4 or HTTPS URL, rejects plain HTTP, and refreshes the job list on cancellation", async () => {
  let current: MotionReferenceJob = { ...review, state: "analyzing" };
  const cancel = mock(async () => { current = { ...current, revision: 4, state: "cancelled" }; });
  const ui = setup({ motionReferenceGet: async () => current, motionReferenceList: async () => ({ jobs: [current] }), motionReferenceCancel: cancel });
  try {
    await ui.mount();
    const change = (value: string) => act(async () => ui.input("text").props.onChange({ target: { value } }));
    await change("http://example.com/a.mp4");
    await ui.submit();
    expect(ui.client.motionReferenceCreate).not.toHaveBeenCalled();
    await change(" https://example.com/a.mp4 ");
    await ui.submit();
    expect(ui.client.motionReferenceCreate).toHaveBeenCalledWith({ url: "https://example.com/a.mp4" }, expect.any(AbortSignal));
    expect(ui.json()).toContain("正在分析");
    await ui.click("取消任务");
    expect(cancel).toHaveBeenCalledWith("ref", expect.any(AbortSignal));
    expect(ui.json()).toContain("已取消");
    const file = new File(["video"], "fixture.MP4", { type: "video/mp4" });
    await act(async () => ui.input("file").props.onChange({ target: { files: [file] } }));
    await ui.submit();
    expect(ui.client.motionReferenceCreate).toHaveBeenLastCalledWith(file, expect.any(AbortSignal));
  } finally { await ui.unmount(); }
});

test("polls a reopened task until review and then stops polling its detail", async () => {
  let current: MotionReferenceJob = { id: review.id, state: "ingesting", revision: 1 };
  const get = mock(async () => current);
  const ui = setup({ motionReferenceList: async () => ({ jobs: [current] }), motionReferenceGet: get });
  jest.useFakeTimers();
  const tick = () => act(async () => { jest.advanceTimersByTime(1500); });
  try {
    await ui.mount();
    await ui.open();
    expect(ui.json()).toContain("正在导入");
    current = { ...current, state: "analyzing", revision: 2 };
    await tick();
    expect(ui.json()).toContain("正在分析");
    current = review;
    await tick();
    expect(ui.input("range").props.max).toBe(89);
    expect(get).toHaveBeenCalledTimes(3);
    await tick();
    expect(get).toHaveBeenCalledTimes(3);
  } finally {
    await ui.unmount();
    jest.useRealTimers();
  }
});
