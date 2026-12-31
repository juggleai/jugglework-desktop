/** @jsxImportSource react */
import { expect, test } from 'bun:test';
import { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { releaseTemplate } from '../src/react-app/domains/session/chat/motion-project';
import { MotionTimeline } from '../src/react-app/domains/session/chat/motion-timeline';
import { MotionStage } from '../src/react-app/domains/session/chat/motion-stage';
import { MotionTextInspector } from '../src/react-app/domains/session/chat/motion-text-inspector';
import type { MotionCommand } from '../src/app/lib/jugglework-server';
import { SessionMotionPanel, sessionMotionProjectId, WorkspaceMotionPanel } from '../src/react-app/domains/session/chat/session-motion-panel';

test('reject mismatched files and reload the registered project without template fallback', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const saved = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let root!: ReactTestRenderer;
  let id = 'other';
  const calls: string[] = [];
  const client = {motionAssets:async () => ({paths:[]}),motionBlob:async () => new Blob(),motionImport:async () => '',motionExport: async () => ({job:null}), motionProject: async (workspace: string) => {
    calls.push(workspace);
    return {id, revision: 3, fps: 24, scenes: [{id:'one', title:'自定义镜头', frames:48}]};
  }};
  try {
    act(() => {root = create(<WorkspaceMotionPanel client={client} workspaceId="ws" projectId="p"/>);});
    expect(JSON.stringify(root.toJSON())).toContain('正在加载视频工程');
    expect(root.root.findAllByType('button')).toHaveLength(0);
    await act(async () => {});
    expect(root.root.findAllByProps({role:'alert'})).toHaveLength(1);
    expect(root.root.findAllByType('input')).toHaveLength(0);
    expect(root.root.findAllByType('button').map(button => button.children)).toEqual([['重试']]);
    id = 'p';
    await act(async () => {root.root.findAllByType('button')[0]!.props.onClick();});
    expect(calls).toEqual(['ws','ws']);
    expect(root.root.findByProps({'aria-label':'播放位置'}).props.max).toBe(47);
    expect(JSON.stringify(root.toJSON())).toContain('自定义镜头');
  } finally {
    act(() => root?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = saved;
  }
});

test('keep the same scene and clamp the local playhead after reorder, resize and undo', async () => {
  const env = globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?: boolean};
  const saved = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let root!: ReactTestRenderer;
  const calls: MotionCommand[] = [];
  let project = releaseTemplate('p');
  const client = {
    motionAssets:async () => ({paths:[]}),motionBlob:async () => new Blob(),motionImport:async () => '',motionExport:async () => ({job:null}),
    motionProject: async (_:string, command?:MotionCommand) => {
      if (!command) return project;
      calls.push(command);
      const scenes = project.scenes.slice();
      if (calls.length === 1) scenes.unshift(scenes.splice(1,1)[0]!);
      else scenes[0] = {...scenes[0]!,frames:calls.length === 2 ? 5 : 180};
      project = {...project,revision:project.revision+1,scenes};
      return project;
    },
  };
  const track = () => root.root.findByType(MotionTimeline).props;
  try {
    await act(async () => {root = create(<WorkspaceMotionPanel client={client} workspaceId="ws" projectId="p"/>);});
    act(() => track().onSeek(110));
    await act(async () => {track().onEdit({sceneId:'search',moveTo:0});});
    expect(track().frame).toBe(20);
    await act(async () => {track().onEdit({sceneId:'search',frames:5});});
    expect(track().frame).toBe(4);
    await act(async () => {await root.root.findAllByType('button').find(b=>b.children.includes('撤销'))!.props.onClick();});
    expect(root.root.findByType(MotionStage).props.scene.id).toBe('search');
    expect(track().frame).toBe(4);
    expect(calls.map(c=>c.revision)).toEqual([1,2,3]);
  } finally {
    act(() => root?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = saved;
  }
});

test('split uses a relative frame and selects the right side; expansion keeps draft edits', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const saved = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let root!: ReactTestRenderer;
  const initial = releaseTemplate('p');
  const shot = initial.scenes[1]!;
  const calls: MotionCommand[] = [];
  const client = {
    motionAssets:async () => ({paths:[]}),motionBlob:async () => new Blob(),motionImport:async () => '',motionExport:async () => ({job:null}),
    motionProject:async (_:string,command?:MotionCommand) => {
      if (!command) return initial;
      calls.push(command);
      const scenes = initial.scenes.slice();
      scenes.splice(1,1,{...shot,frames:15},{...shot,id:'right',frames:165});
      return {...initial,revision:2,scenes};
    },
  };
  function ControlledPanel() {
    const [expanded, setExpanded] = useState(false);
    return <WorkspaceMotionPanel client={client} workspaceId="ws" projectId="p" expanded={expanded}
      onToggleExpanded={() => setExpanded(current => !current)} />;
  }
  const button = (text:string) => root.root.findAllByType('button').find(b=>b.children.includes(text))!;
  const toggle = () => root.root.findAllByType('button').find(b => typeof b.props['aria-expanded'] === 'boolean')!;
  try {
    await act(async () => {root = create(<ControlledPanel />);});
    expect(button('分割镜头').props.disabled).toBe(true);
    act(()=>root.root.findByType(MotionTimeline).props.onSeek(105));
    await act(async()=>{await button('分割镜头').props.onClick();});
    expect(calls).toEqual([{projectId:'p',revision:1,sceneId:'search',operation:'split',atFrame:15}]);
    expect(root.root.findByType(MotionStage).props.scene.id).toBe('right');
    act(()=>root.root.findByType(MotionTextInspector).props.update({title:'未保存文字',titleColor:'#f0aa00'}));
    expect(toggle().props['aria-expanded']).toBe(false);
    const editor = root.root.findByProps({'aria-label':'分镜编辑器'});
    expect(editor.findAllByProps({'aria-label':'收起视频预览'})).toHaveLength(0);
    for (const expanded of [true, false]) {
      act(() => toggle().props.onClick({ defaultPrevented: false }));
      expect(toggle().props['aria-expanded']).toBe(expanded);
      expect(root.root.findByProps({'aria-label':'分镜编辑器'})).toBe(editor);
      expect(root.root.findByType(MotionStage).props.scene.title).toBe('未保存文字');
      expect(root.root.findByType(MotionTimeline).props.frame).toBe(105);
      expect(button('删除镜头').props.disabled).toBe(true);
    }
  } finally {
    act(()=>root?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = saved;
  }
});

test('chat completion refreshes the open preview, retaining cursor and protecting unsaved text', async () => {
  const env = globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?: boolean};
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let root!: ReactTestRenderer;
  const project = releaseTemplate('demo');
  const client = {
    motionAssets:async () => ({paths:[]}),motionBlob:async () => new Blob(),motionImport:async () => '',motionExport:async () => ({job:null}),
    motionProject:async () => project,
  };
  const view = (busy:boolean) => <WorkspaceMotionPanel client={client} workspaceId="ws" projectId="demo" sessionBusy={busy}/>;
  const current = () => root.root.findByType(MotionStage).props.scene.title;
  try {
    await act(async()=>{root=create(view(true));});
    act(()=>root.root.findByType(MotionTimeline).props.onSeek(100));
    project.scenes[1]!.title='对话修改';
    project.scenes[0]!.frames=60;
    await act(async()=>root.update(view(false)));
    expect(current()).toBe('对话修改');
    expect(root.root.findByType(MotionTimeline).props.frame).toBe(70);
    act(()=>root.root.findByType(MotionTextInspector).props.update({title:'草稿'}));
    await act(async()=>root.update(view(true)));
    project.revision++;
    project.scenes[1]!.title='另一会话修改';
    await act(async()=>root.update(view(false)));
    expect(current()).toBe('草稿');
    expect(JSON.stringify(root.toJSON())).toContain('已保留草稿');
    await act(async()=>root.root.findByType('form').props.onReset());
    expect(current()).toBe('另一会话修改');
  } finally {
    act(()=>root?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT=previous;
  }
});

test('only local motion workspaces enable the panel', () => {
  const workspace = {workspaceType: 'local', projectType: 'motion', motionProjectId: 'a'};
  expect(sessionMotionProjectId(workspace)).toBe('a');
  for (const override of [{workspaceType:'remote'}, {projectType:'game'}, {projectType:undefined}, {motionProjectId:' '}]) {
    expect(sessionMotionProjectId({...workspace,...override})).toBeUndefined();
  }
});

test('seek to the second shot, play and release the frame callback on unmount', () => {
  let root!: ReactTestRenderer;
  let cancelled = false;
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const saved = {IS_REACT_ACT_ENVIRONMENT: env.IS_REACT_ACT_ENVIRONMENT, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame};
  env.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = () => 42;
  globalThis.cancelAnimationFrame = id => { cancelled = id === 42; };
  try {
    act(() => {root = create(<SessionMotionPanel project={releaseTemplate('a')}/>);});
    act(() => root.root.findByProps({'aria-label':'快速找到工作资料，180 帧'}).props.onClick({detail:0}));
    expect(root.root.findByProps({'aria-label':'播放位置'}).props.value).toBe(90);
    act(() => root.root.findByProps({'aria-label':'播放'}).props.onClick());
    act(() => root.unmount());
    expect(cancelled).toBe(true);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('insert animation after current shot, seek to it and double click to edit its source', async () => {
  const project = releaseTemplate('film');
  const animation = {workspaceId:'w',sessionId:'s',projectId:'fx',turnId:'one',revision:2,
    width:320,height:180,duration:2,fps:2,frames:['a','b','c','d']};
  const composition = {workspaceId:'w',sessionId:'s',projectId:'fx',turnId:'one',revision:2,sha256:'a'.repeat(64)};
  const clip = {media:'assets/a.mp4',duration:2,composition};
  const commands: MotionCommand[] = [];
  let opened: unknown;
  let cancel = true;
  function Editor() {
    const [current, update] = useState(project);
    return <SessionMotionPanel project={current} animation={animation}
      materialize={async () => cancel ? undefined : clip}
      onOpenComposition={(...args) => { opened = args; }}
      edit={async cmd => {
        commands.push(cmd);
        const saved = {...project,revision:2,scenes:[project.scenes[0]!,
          {id:'fx-shot',title:'动效',frames:60,composition},...project.scenes.slice(1)]};
        update(saved);
        return saved;
      }}/>;
  }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(<Editor/>); });
    const insert = () => root.root.findByProps({title:'在当前镜头后插入本会话动效'}).props.onClick();
    await act(insert);
    expect(commands).toHaveLength(0);
    cancel = false;
    await act(insert);
    expect(commands).toEqual([{projectId:'film',revision:1,sceneId:'intro',append:true,insertAfter:true,...clip}]);
    expect(root.root.findByType(MotionTimeline).props.frame).toBe(90);
    act(() => root.root.findByProps({'aria-label':'动效，60 帧'}).props.onDoubleClick());
    expect(opened).toEqual([composition,'fx-shot',2]);
  } finally { act(() => root?.unmount()); }
});

test("HTML insertion previews a temporary cut on the film track and only commits the reference on confirmation", async () => {
  const project = releaseTemplate("film");
  const animation = { workspaceId:"w", sessionId:"s", projectId:"fx", turnId:"one", revision:2,
    width:320, height:180, duration:2, fps:2, frames:["a","b","c","d"] };
  const composition = { kind:"html" as const, workspaceId:"w", sessionId:"s", projectId:"fx",
    turnId:"one", revision:2, sha256:"a".repeat(64) };
  const commands: MotionCommand[] = [];
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(<SessionMotionPanel project={project} animation={animation}
      editing={{sceneId:"intro", revision:1, insert:true}}
      materialize={async () => ({duration:2,composition})}
      edit={async command => { commands.push(command); return project; }}/>); });
    const track = root.root.findByType(MotionTimeline);
    expect(track.props.frame).toBe(90);
    expect(track.props.project.scenes.length).toBe(project.scenes.length + 1);
    expect(root.root.findByProps({ alt:"动效草稿" }).props.src).toContain("base64,a");
    expect(commands).toHaveLength(0);
    await act(async () => root.root.findByProps({ title:"在当前镜头后插入本会话动效" }).props.onClick());
    expect(commands).toEqual([{ projectId:"film", revision:1, sceneId:"intro", append:true,
      insertAfter:true, duration:2, composition }]);
  } finally { act(() => root?.unmount()); }
});
