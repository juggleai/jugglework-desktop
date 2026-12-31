import React from 'react';
import { createHash } from 'node:crypto';
import { test, expect, mock } from 'bun:test';
import TestRenderer, { act } from 'react-test-renderer';
import { HyperFramesStudio } from '../src/react-app/domains/session/panel/hyperframes-studio';

test('scrub survives revision update; only the export button requests native confirmation', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis,'window');
  const send = mock(async (_input: unknown) => ({cancelled:true}));
  Object.defineProperty(globalThis,'window',{configurable:true,value:{__JUGGLEWORK_ELECTRON__:{hyperframesStudio:send}}});
  const value = {workspaceId:'ws',sessionId:'ses',projectId:'project',turnId:'one',revision:1,width:320,height:180,fps:2,duration:1,frames:['a','b']};
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(<HyperFramesStudio value={value} />); });
    await act(async () => view.root.findByProps({className:'motion-play'}).findByType('input').props.onChange({currentTarget:{valueAsNumber:0.6}}));
    await act(async () => view.update(<HyperFramesStudio value={{...value,turnId:'two',revision:2,frames:['c','d']}} />));
    expect(view.root.findAllByType('img').find(img => !!img.props.alt)!.props.src).toBe('data:image/jpeg;base64,d');
    expect(send).not.toHaveBeenCalled();
    await act(async () => view.root.findByType('footer').findByType('button').props.onClick());
    expect(send.mock.calls).toEqual([[{workspaceId:'ws',sessionId:'ses',projectId:'project',turnId:'two',revision:2,action:'export'}]]);
    expect(view.root.findByType('footer').findByType('button').props.disabled).toBe(false);
  } finally {
    await act(async () => view?.unmount());
    if (original) Object.defineProperty(globalThis,'window',original);
    else Reflect.deleteProperty(globalThis,'window');
  }
});

test("confirmed animation applies to a selected reference shot and retains its source", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const data = new TextEncoder().encode("0000ftypisom0000");
  const sha256 = createHash("sha256").update(data).digest("hex");
  const value = { workspaceId: "origin", sessionId: "s", projectId: "project", turnId: "one", revision: 2,
    width: 320, height: 180, fps: 2, duration: 1, frames: ["a", "b"] };
  const video = { kind: "hyperframes-video", projectId: "project", turnId: "one", revision: 2, sha256, path: "artifacts/a.mp4" };
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    __JUGGLEWORK_ELECTRON__: { hyperframesStudio: async () => video },
  } });
  const motionProject = mock(async (_id: string, _command?: unknown) => ({
    id: "story", revision: 5, fps: 30, scenes: [{ id: "intro", title: "First shot", frames: 90 }],
  }));
  const client = { motionProject, motionImport: mock(async () => "assets/a.mp4"),
    downloadWorkspaceFile: mock(async () => ({ data: data.buffer, contentType: "video/mp4" })) };
  const workspaces = [{ id: "target", workspaceType: "local", name: "Film", projectType: "motion", motionProjectId: "story" }];
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(<HyperFramesStudio value={value} client={client} workspaces={workspaces} />); });
    await act(async () => view.root.findByType("footer").findByType("button").props.onClick());
    const select = (name: string, value: string) => act(async () => {
      view.root.findByProps({ "aria-label": name }).props.onChange({ currentTarget: { value } });
    });
    await select("目标视频工程", "target");
    await select("目标分镜", "intro");
    await act(async () => view.root.findByType("fieldset").findAllByType("button").at(-1)!.props.onClick());
    expect(client.downloadWorkspaceFile).toHaveBeenCalledWith("origin", video.path);
    expect(motionProject).toHaveBeenLastCalledWith("target", {
      projectId: "story", revision: 5, sceneId: "intro", append: false, duration: 1, media: "assets/a.mp4",
      composition: { workspaceId: "origin", sessionId: "s", projectId: "project", turnId: "one", revision: 2, sha256 },
    });
  } finally {
    await act(async () => view?.unmount());
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test('linked edit renders and updates only the preselected shot, without a separate export click', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis,'window');
  const data = new TextEncoder().encode("0000ftypisom0000");
  const sha256 = createHash("sha256").update(data).digest("hex");
  const value = { workspaceId:"ws",sessionId:"s",projectId:"animation",turnId:"second",revision:2,
    width:320,height:180,fps:2,duration:1,frames:["a","b"] };
  const send = mock(async () => ({kind:"hyperframes-video",projectId:"animation",turnId:"second",revision:2,sha256,path:"artifacts/b.mp4"}));
  Object.defineProperty(globalThis,"window",{configurable:true,value:{__JUGGLEWORK_ELECTRON__:{hyperframesStudio:send}}});
  const initial = {key:"target",workspaceId:"target",sessionId:"other",projectId:"story",sceneId:"b",revision:5};
  const motionProject = mock(async (_id:string, cmd?:unknown) => ({id:"story",revision:cmd ? 6 : 5,fps:30,
    scenes:[{id:"a",title:"First",frames:20},{id:"b",title:"Second",frames:90}]}));
  const client = {motionProject,motionImport:mock(async () => 'assets/b.mp4'),
    downloadWorkspaceFile:mock(async () => ({data:data.buffer,contentType:"video/mp4"}))};
  const workspaces = [{id:"target",workspaceType:"local",name:"Film",projectType:"motion",motionProjectId:"story"}];
  const applied = mock(() => {});
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(<HyperFramesStudio value={value} initial={initial}
      client={client} workspaces={workspaces} onApplied={applied}/>); });
    expect(view.root.findByProps({"aria-label":"目标分镜"}).props.value).toBe("b");
    expect(view.root.findByProps({"aria-label":"时间轴"})).toBeDefined();
    expect(send).not.toHaveBeenCalled();
    await act(async () => view.root.findByType("fieldset").findAllByType("button").at(-1)!.props.onClick());
    expect(send).toHaveBeenCalledTimes(1);
    expect(motionProject.mock.calls.at(-1)?.[1]).toMatchObject({sceneId:"b",revision:5,append:false,media:"assets/b.mp4"});
    expect(applied).toHaveBeenCalledWith({...initial, revision:6});
    await act(async () => view.update(<HyperFramesStudio value={value} initial={{...initial, revision:4}}
      client={client} workspaces={workspaces} onApplied={applied}/>));
    const apply = view.root.findByType("fieldset").findAllByType("button").at(-1)!;
    expect(apply.props.disabled).toBe(true);
    await act(async () => apply.props.onClick());
    expect(applied).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => view?.unmount());
    if (original) Object.defineProperty(globalThis,"window",original);
    else Reflect.deleteProperty(globalThis,"window");
  }
});

test("same-workspace animation insertion sends only the receipt, with no binary retry on rejection", async () => {
  const { animationAsset } = await import("../src/react-app/domains/session/panel/animation-clip");
  const source = { workspaceId: "local", sessionId: "session", projectId: "logo", revision: 1, turnId: "t", duration: 10 };
  const video = { kind: "hyperframes-video" as const, projectId: "logo", revision: 1, turnId: "t",
    path: "artifacts/animation.mp4", sha256: "a".repeat(64) };
  const client = {
    motionImportAnimation: mock(async () => "assets/existing.mp4"),
    motionImport: mock(async () => "assets/other.mp4"),
    downloadWorkspaceFile: mock(async () => { throw Error("unexpected download"); }),
  };
  const result = await animationAsset(client, source, video, "local", "film");
  expect(result.media).toBe("assets/existing.mp4");
  expect(result.composition).toMatchObject({ projectId: "logo", revision: 1, sha256: video.sha256 });
  expect(client.motionImportAnimation).toHaveBeenCalledWith("local", video.path, video.sha256, "film");
  client.motionImportAnimation.mockRejectedValueOnce(new Error("validation failed"));
  await expect(animationAsset(client, source, video, "local", "film")).rejects.toThrow("validation failed");
  expect(client.downloadWorkspaceFile).not.toHaveBeenCalled();
  expect(client.motionImport).not.toHaveBeenCalled();
});
