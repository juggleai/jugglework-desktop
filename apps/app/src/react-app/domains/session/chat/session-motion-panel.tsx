/** @jsxImportSource react */
import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { MotionTransport } from './motion-transport';
import type { StudioValue } from '../panel/hyperframes-project';
import { type animationAsset, type AnimationAssetClient, pinAnimation, exportFilm } from '../panel/animation-clip';
import { MotionStage } from './motion-stage';
import { MotionTimeline } from './motion-timeline';
import { MotionEditorShell } from './motion-editor-shell';
import { MotionTextInspector, type TextDraft } from './motion-text-inspector';
import { MotionImageInspector } from './motion-image-inspector';
import { parseMotionProject, timeline, type MotionProject } from './motion-project';
import type { JuggleWorkServerClient, MotionCommand, MotionExportJob } from '../../../../app/lib/jugglework-server';

export function sessionMotionProjectId(workspace?: { workspaceType?: string; projectType?: string; motionProjectId?: unknown }) {
  if (workspace?.workspaceType === 'local' && workspace.projectType === 'motion' && typeof workspace.motionProjectId === 'string') {
    return workspace.motionProjectId.trim() ? workspace.motionProjectId : undefined;
  }
}

type ExpansionProps = {
  editing?: { sceneId: string; revision: number; insert?: boolean };
  onFinish?: () => void;
  onStandalone?: () => void;
  initialScene?: string;
  onCreateAnimation?: (sceneId: string, revision: number) => void;
  onOpenComposition?: (source: NonNullable<MotionProject["scenes"][number]["composition"]>, sceneId: string, revision: number) => void; expanded?: boolean; onToggleExpanded?: () => void };

export function WorkspaceMotionPanel({sessionId, editing, onFinish, onStandalone, scope, animation, initialScene, onCreateAnimation, onOpenComposition, client, workspaceId, projectId, expanded, onToggleExpanded, download, sessionBusy=false}: ExpansionProps & {
  sessionId?: string; scope?: string; animation?: StudioValue;
  sessionBusy?:boolean;
  download?: (path:string) => Promise<void>;
  client: AnimationAssetClient & Pick<JuggleWorkServerClient, 'motionProject' | 'motionExport' | 'motionAssets' | 'motionBlob'> | null;
  workspaceId?: string | null; projectId: string;
}) {
  const [attempt, retry] = useState(0);
  const [project, setProject] = useState<MotionProject | null>();
  const [assets, setAssets] = useState<string[]>([]);
  const readLatest = useCallback(async () => {
    if (!client || !workspaceId) return;
    return parseMotionProject(JSON.stringify(await client.motionProject(workspaceId, undefined, scope)), projectId);
  }, [client, workspaceId, scope, projectId]);
  const acceptLatest = useCallback((latest:MotionProject) => {
    setProject(latest);
    if (client && workspaceId) void client.motionAssets(workspaceId, scope).then(({paths})=>setAssets(paths)).catch(()=>{});
  },[client,workspaceId,scope]);
  useEffect(() => {
    setProject(undefined);
    if (!client || !workspaceId) return;
    let active = true;
    client.motionAssets(workspaceId, scope).then(({paths}) => { if (active) setAssets(paths); }).catch(() => { if (active) setAssets([]); });
    client.motionProject(workspaceId, undefined, scope).then(data => {
      if (active) setProject(parseMotionProject(JSON.stringify(data), projectId));
    }).catch(() => { if (active) setProject(null); });
    return () => { active = false; };
  }, [client, workspaceId, scope, projectId, attempt]);
  if (project && client && workspaceId) return <SessionMotionPanel initialScene={initialScene} onCreateAnimation={onCreateAnimation}
    animation={animation} materialize={animation ? () => pinAnimation(animation) : undefined}
    editing={editing} onFinish={onFinish} onStandalone={onStandalone}
    onOpenComposition={onOpenComposition} project={project} expanded={expanded} onToggleExpanded={onToggleExpanded}
    onRefresh={() => retry(n => n + 1)}
    sessionBusy={sessionBusy} readLatest={readLatest} acceptLatest={acceptLatest}
    assets={assets} loadAsset={path => client.motionBlob(workspaceId, path, scope)} importAsset={async file => {
      const path = await client.motionImport(workspaceId, file, scope);
      setAssets(old => old.includes(path) ? old : [path,...old]);
      return path;
    }}
    edit={async command => {
      const saved = parseMotionProject(JSON.stringify(await client.motionProject(workspaceId, command, scope)), projectId);
      setProject(saved);
      return saved;
    }}
    download={download} renderJob={async command => {
      if (command?.action === "start" && project.scenes.some(scene => scene.composition?.kind === "html")) {
        if (!sessionId) throw Error("请在动效工程所在会话中导出");
        await exportFilm(workspaceId, sessionId, projectId, command.revision, !!scope);
        return client.motionExport(workspaceId, undefined, scope);
      }
      return client.motionExport(workspaceId, command, scope);
    }}/>;
  return <section className="space-y-3 p-4 text-sm">
    {project === null ? <><p role="alert">无法读取分镜，请检查 motion.json 的格式和工程 ID。</p>
      <button onClick={() => retry(n => n + 1)}>重试</button></> : <p>正在加载视频工程…</p>}
  </section>;
}

type RenderJob = (command?: Parameters<JuggleWorkServerClient['motionExport']>[1]) => ReturnType<JuggleWorkServerClient['motionExport']>;

function ExportBar({project, renderJob, download, locked}: {project: MotionProject; renderJob: RenderJob; download?: (path:string) => Promise<void>; locked:boolean}) {
  const [outputs, setOutputs] = useState<Awaited<ReturnType<RenderJob>>['outputs']>();
  const [job, setJob] = useState<MotionExportJob | null>(null);
  const [action, setAction] = useState<'start' | 'cancel'>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await renderJob();
        if (!active) return;
        setJob(result.job);
        if (result.outputs) setOutputs(result.outputs);
        if (result.job?.status === 'running') timer = setTimeout(load, 750);
      } catch { if (active) setError('无法查询导出任务，请刷新'); }
    }
    if (!action) void load();
    return () => { active = false; clearTimeout(timer); };
  }, [renderJob, action]);
  const running = job?.status === 'running';
  async function submit() {
    const operation = running ? 'cancel' : 'start';
    setAction(operation); setError('');
    try {
      const result = await renderJob({ action: operation, projectId: project.id, revision: running ? job.revision : project.revision });
      setJob(result.job);
    } catch (e) { setError(e instanceof Error ? e.message : '导出请求失败'); }
    finally { setAction(undefined); }
  }
  return <div className="space-y-2 break-all">
    <button disabled={!!action || (!running && locked)} onClick={submit} className="rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50">
      {running ? `取消导出 v${job.revision} · ${Math.round(job.progress * 100)}%` : `导出 MP4 · ${project.resolution ?? 720}p${project.audio ? ' · AAC' : ''}`}
    </button>
    {job?.path && <p>已导出 v{job.revision}：{job.path}</p>}
    {!!outputs?.length && <details><summary>最近导出（{outputs.length}）</summary>
      {outputs.map(output => <button className="block py-1 text-left" key={output.path} title={output.path} disabled={!download}
        onClick={() => download?.(output.path).catch(() => setError('下载失败，请确认文件仍在工程中'))}>
        下载 v{output.revision} · {Math.ceil(output.bytes / 1024)} KB · {output.path.slice(-12)}
      </button>)}
    </details>}
    {job?.status === 'cancelled' && <p>已取消导出</p>}
    {(error || job?.error) && <p role="alert">{error || job?.error}</p>}
  </div>;
}

export function SessionMotionPanel({editing, onFinish, onStandalone, initialScene, onCreateAnimation, animation, materialize, onOpenComposition, project, expanded, onToggleExpanded, onRefresh, edit, renderJob, download, assets=[], loadAsset, importAsset, sessionBusy=false, readLatest, acceptLatest}: ExpansionProps & {
  animation?: StudioValue;
  materialize?: () => Promise<Awaited<ReturnType<typeof animationAsset | typeof pinAnimation>> | undefined>;
  sessionBusy?:boolean; readLatest?:()=>Promise<MotionProject|undefined>; acceptLatest?:(latest:MotionProject)=>void;
  assets?:string[]; loadAsset?:(path:string)=>Promise<Blob>; importAsset?:(file:File)=>Promise<string>;
  download?: (path:string) => Promise<void>;
  project: MotionProject; onRefresh?: () => void;
  edit?: (command: MotionCommand) => Promise<MotionProject>; renderJob?: RenderJob;
}) {
  // Drafts participate in playback without writing a placeholder to motion.json.
  const projected = useMemo(() => {
    if (!editing?.insert || editing.revision !== project.revision || !animation) return project;
    const index = project.scenes.findIndex(s => s.id === editing.sceneId);
    if (index < 0) return project;
    const scenes = project.scenes.slice();
    scenes.splice(index + 1, 0, { id: "", title: "动效草稿", frames: Math.max(1, Math.round(animation.duration * project.fps)) });
    return { ...project, scenes };
  }, [project, editing, animation]);
  const inserting = projected !== project;
  const scenes = useMemo(() => timeline(projected), [projected]);
  const total = scenes.at(-1)?.end ?? 0;
  const [position, seek] = useState(() => scenes.find(s => s.id === initialScene)?.start ?? 0);
  const frame = Math.min(position, total - 1);
  const [speed, setSpeed] = useState(1);
  const [playing, play] = useState(false);
  const active = scenes.find(s => frame >= s.start && frame < s.end);
  const { fps } = project;
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [draft, setDraft] = useState<TextDraft & Pick<MotionProject['scenes'][number],'images'>>();
  const locked = busy || dirty;
  const version = {projectId:project.id, revision:project.revision};
  const [notice, setNotice] = useState('');
  const [external, setExternal] = useState(false);
  const wasRunning = useRef(sessionBusy);
  const cursor = useRef(frame);
  useEffect(() => {
    if (!editing || dirty || editing.revision !== project.revision) return;
    const target = scenes.find(s => s.id === (inserting ? "" : editing.sceneId));
    if (target) { play(false); seek(target.start); }
  }, [editing, animation, scenes, inserting, project.revision, dirty]);
  cursor.current = frame;
  useEffect(() => {
    const finished = wasRunning.current && !sessionBusy;
    wasRunning.current = sessionBusy;
    if (!readLatest || !acceptLatest || busy) return;
    let stopped = false;
    let pending = false;
    const check = async () => {
      if (pending || stopped || (typeof document !== 'undefined' && document.hidden)) return;
      pending = true;
      try {
        const updated = await readLatest();
        if (stopped || !updated || updated.id !== project.id || updated.revision < project.revision) return;
        // Direct edits to motion.json may not increment the revision.
        const changed = updated.revision !== project.revision || JSON.stringify(updated) !== JSON.stringify(project);
        setExternal(changed && dirty);
        if (!changed || dirty) return;
        const current = scenes.find(s=>cursor.current>=s.start && cursor.current<s.end);
        const next = timeline(updated);
        const target = next.find(s=>s.id===current?.id);
        const position = current && target ? target.start+Math.min(cursor.current-current.start,target.frames-1)
          : Math.min(cursor.current,(next.at(-1)?.end ?? 1)-1);
        play(false);
        seek(position);
        acceptLatest(updated);
        setNotice('已同步工程修改');
      } catch { /* A writer may be replacing the manifest. Keep the last valid preview. */ }
      finally { pending = false; }
    };
    const timer = setInterval(check,sessionBusy ? 800 : 2500);
    if (finished || (external && !dirty)) void check();
    if (typeof window !== 'undefined') window.addEventListener('focus',check);
    return () => {
      stopped=true; clearInterval(timer);
      if (typeof window !== 'undefined') window.removeEventListener('focus',check);
    };
  },[sessionBusy,project,scenes,dirty,busy,external,readLatest,acceptLatest]);
  async function applyClip(insert: boolean) {
    if (!active || !materialize || locked || sessionBusy) return;
    play(false); setBusy(true); setNotice('正在准备动效…');
    try {
      const clip = await materialize();
      if (!clip) { setNotice('已取消'); return; }
      await save({ ...version, sceneId: inserting ? editing!.sceneId : active.id, ...clip, append: insert, ...(insert ? { insertAfter: true } : {}) });
    } catch { setNotice('动效关联失败，请检查动效来源和工程版本。'); }
    finally { setBusy(false); }
  }
  async function save(command: MotionCommand) {
    if (!edit || busy) return;
    play(false); setBusy(true); setNotice('');
    try {
      const saved = await edit(command);
      const id = 'undo' in command ? active?.id : command.sceneId;
      const next = timeline(saved);
      const target = next.find(scene => scene.id === id);
      const offset = active && active.id === id ? frame - active.start : 0;
      if ('operation' in command || ('insertAfter' in command && command.insertAfter)) {
        const index = scenes.findIndex(s=>s.id===command.sceneId);
        const selected = 'operation' in command && command.operation === 'delete' ? Math.min(index,next.length-1) : index+1;
        seek(next[selected]?.start ?? 0);
      } else seek(target ? target.start + Math.min(offset, target.frames - 1) : Math.min(frame,(next.at(-1)?.end ?? 1)-1));
      setDraft(undefined);
      setDirty(false);
      onFinish?.();
      setNotice('已保存');
    } catch (e) { setNotice(e instanceof Error ? e.message : '保存失败，请刷新'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!playing) return;
    const start = performance.now() - frame * 1000 / (fps * speed);
    let request: number;
    function tick(now: number) {
      const next = Math.floor((now - start) * fps * speed / 1000);
      seek(Math.max(0, Math.min(next, total - 1)));
      if (next >= total) play(false);
      else request = requestAnimationFrame(tick);
    }
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
    // Capture the starting frame once per playback; seeking always pauses first.
  }, [playing, fps, total, speed]);
  const scene = active && {...active,...draft};
  const preview = animation && editing && editing.revision === project.revision && active?.id === (inserting ? "" : editing.sceneId)
    ? animation : undefined;
  const ratio = project.aspectRatio ?? '16:9';
  const short = project.resolution ?? 720;
  const long = short === 720 ? 1280 : 1920;
  return <MotionEditorShell aspectRatio={ratio} expanded={expanded} onToggleExpanded={onToggleExpanded} header={<>
      <span className="truncate">分镜预览 · v{project.revision}</span>
      {editing && <button disabled={locked} onClick={() => { play(false); if (inserting) seek(scenes.find(s => s.id === editing.sceneId)?.start ?? 0); onFinish?.(); }}>返回分镜</button>}
      {editing && <span>{editing.revision !== project.revision ? "分镜已变化，请重新选择镜头" : animation ? `动效草稿 · v${animation.revision}` : editing.insert ? "请在会话中描述动效" : "加载动效…"}</span>}
      {animation && onStandalone && <button disabled={locked} onClick={onStandalone}>独立动效</button>}
      {edit && <button disabled={locked} onClick={() => save({...version, undo:true})}>撤销</button>}
      {onRefresh && <button disabled={locked} onClick={onRefresh}>刷新</button>}
    </>}
    canvas={scene && <MotionStage preview={preview} aspectRatio={ratio} scene={scene} frame={frame} start={scene.start} fps={fps} playing={playing} speed={speed} audio={project.audio} volume={project.volume} loadAsset={loadAsset}
      onImageTransform={edit && !busy ? (id,x,y,width) => {
        const images = scene.images?.map(item=>item.id===id ? {...item,x,y,width} : item);
        if (dirty) setDraft({...draft,title:scene.title,images});
        else void save({...version,sceneId:scene.id,images});
      } : undefined}
      onLayerPosition={edit && !busy ? (id,x,y) => {
        const layers = scene.layers?.map(item=>item.id===id ? {...item,x,y} : item);
        if (dirty) setDraft({...draft,title:scene.title,layers});
        else void save({...version,sceneId:scene.id,layers});
      } : undefined}
      onPosition={edit && !busy && !preview ? (titleX,titleY) => {
        if (dirty) setDraft({...draft,title:scene.title,titleX,titleY});
        else void save({...version,sceneId:scene.id,titleX,titleY});
      } : undefined}/>}
    transport={<MotionTransport playing={playing} play={play} position={frame} end={total-1} fps={fps}
      duration={total/fps} seek={seek} speed={speed} setSpeed={setSpeed} disabled={locked}/>}
    timeline={<div className="min-w-0 shrink-0">
      {edit && active && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        {!editing && ([['insert','新增镜头'],['duplicate','复制镜头'],['split','分割镜头'],['delete','删除镜头']] as const).map(([operation,label]) =>
          <button key={operation} type="button" className="rounded border px-2 py-1 hover:bg-dls-hover disabled:opacity-40"
            disabled={locked || playing || (operation==='delete' ? scenes.length===1 : scenes.length>=100) || (operation==='split' && frame===active.start)}
            title={operation==='split' ? '暂停后将播放头移到镜头内部' : label}
            onClick={()=>save({...version,sceneId:active.id,operation,...(operation==='split'?{atFrame:frame-active.start}:{})})}>{label}</button>)}
        {animation && materialize ? <>
          <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={locked || playing || sessionBusy || (!!editing && !preview) || project.scenes.length >= 100}
            title="在当前镜头后插入本会话动效" onClick={() => applyClip(true)}>插入动效 · v{animation.revision}</button>
          {!inserting && <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={locked || playing || sessionBusy || (!!editing && !preview)}
            title="保留当前镜头时长、转场和图层" onClick={() => applyClip(false)}>
            {active.composition?.projectId === animation.projectId ? '更新动效' : '用动效替换画面'}
          </button>}
        </> : !editing && onCreateAnimation && <button type="button" className="rounded border px-2 py-1" disabled={locked || playing || sessionBusy}
          onClick={() => onCreateAnimation(active.id, project.revision)}>创作动效</button>}
        <span>第 {scenes.indexOf(active)+1} 镜 · {frame-active.start+1}/{active.frames} 帧</span>
      </div>}
      <MotionTimeline onOpenComposition={onOpenComposition && ((source, id) => onOpenComposition(source, id, project.revision))} project={projected} frame={frame} playing={playing} disabled={locked} loadAsset={loadAsset}
        onSeek={next => {play(false); seek(next);}}
        onEdit={inserting ? undefined : patch => void save({...version,...patch})}
        onVolume={inserting ? undefined : volume => { if (active) void save({...version,sceneId:active.id,volume}); }}/>
    </div>}
    inspector={inserting ? <p role="status">{notice || "预览满意后点击插入动效，返回分镜可取消。"}</p> : <>
    {active && edit && <fieldset disabled={locked || playing} className="mb-3 flex flex-wrap items-center gap-2 border-b pb-3 text-xs">
      <legend className="mb-2 font-medium">全片设置 · 自动保存</legend>
      <select aria-label="画幅" className="rounded border bg-transparent p-1" value={ratio}
        onChange={e=>void save({...version,sceneId:active.id,aspectRatio:e.currentTarget.value as typeof ratio})}>
        <option value="16:9">横屏 16:9</option><option value="9:16">竖屏 9:16</option><option value="1:1">方形 1:1</option>
      </select>
      <select aria-label="导出分辨率" className="rounded border bg-transparent p-1" value={short}
        onChange={e=>void save({...version,sceneId:active.id,resolution:Number(e.currentTarget.value) as typeof short})}>
        <option value={720}>720p</option><option value={1080}>1080p</option>
      </select>
      <span className="tabular-nums">{ratio==='16:9'?long:short} × {ratio==='9:16'?long:short}</span>
    </fieldset>}
    {active?.composition && <div className="flex items-center gap-2">
      <span>动效 · v{active.composition.revision}</span>
      {onOpenComposition && <button type="button" disabled={locked} onClick={() => onOpenComposition(active.composition!, active.id, project.revision)}>打开原动效</button>}
    </div>}
    {notice && <p role="status">{notice}</p>}
    {edit && active && scene && !playing && <MotionImageInspector key={JSON.stringify([active.id,project.revision])} images={scene.images ?? []} assets={assets} disabled={busy}
      upload={importAsset && (async file=>{setBusy(true);try{return await importAsset(file);}finally{setBusy(false);}})}
      update={images=>{setDraft({...draft,title:scene.title,images});setDirty(true);}}/>}
    {edit && active && !playing && <form key={'form:'+JSON.stringify([active.id,project.revision])} className="flex flex-wrap items-center gap-2" onChange={event => {
      if (!(event.target instanceof HTMLInputElement && event.target.type === 'file')) setDirty(true);
    }} onReset={() => {setDraft(undefined);setDirty(false);setNotice('');}} onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      void save({...version, sceneId:active.id, title:active.title, ...draft, frames:Number(data.get('frames')),
        media:String(data.get('media') || '') || null, audio:String(data.get('audio') || '') || null,
        animation:data.get('animation') as 'none'|'fade'|'rise', transition:data.get('transition') as 'cut'|'fade', volume:Number(data.get('volume'))/100});
    }}>
      {dirty && <p className="w-full text-xs">{external ? '工程已被其他操作修改，已保留草稿。请复制需要保留的内容，再放弃草稿以同步。' : '保存后可继续操作时间轴。'} <button disabled={busy} type="reset" className="underline">放弃修改</button></p>}
      <MotionTextInspector draft={{title:active.title,titleFont:active.titleFont,titleSize:active.titleSize,titleColor:active.titleColor,layers:active.layers,...draft}}
        update={value=>{setDraft({...draft,...value});setDirty(true);}}/>
      <label>标题 <select name="animation" defaultValue={active.animation ?? 'none'} className="rounded border bg-transparent p-1">
        <option value="none">静止</option><option value="fade">淡入</option><option value="rise">上移淡入</option>
      </select></label>
      <label>转场 <select name="transition" defaultValue={active.transition ?? 'cut'} className="rounded border bg-transparent p-1">
        <option value="cut">直接切换</option><option value="fade">首尾淡黑</option>
      </select></label>
      {(['media','audio'] as const).map(kind => {
        const music = kind === 'audio';
        const current = music ? project.audio : active.media;
        const paths = assets.filter(path => /\.(mp3|wav|m4a)$/i.test(path) === music);
        return <div key={kind} className="flex w-full min-w-0 items-center gap-2">
          <span>{music ? '全片音乐' : '镜头背景'}</span>
          <select className="min-w-0 flex-1 rounded border bg-transparent p-1" name={kind} aria-label={music ? '全片音乐' : '镜头背景'} defaultValue={current || ''}>
            <option value="">{music ? '无音乐' : '纯色背景'}</option>
            {current && !paths.includes(current) && <option value={current}>{current}</option>}
            {paths.map(path => <option key={path} value={path}>{path.slice(7)}</option>)}
          </select>
          {importAsset && <label className="cursor-pointer rounded border px-2 py-1">导入
            <input type="file" className="sr-only" disabled={busy} accept={music ? '.mp3,.wav,.m4a' : '.png,.jpg,.jpeg,.mp4'} onChange={async event => {
              const input = event.currentTarget;
              const file = input.files?.[0];
              const select = input.form?.elements.namedItem(kind) as HTMLSelectElement | null;
              if (!file || !select) return;
              input.value=''; setBusy(true);
              try {
                const path = await importAsset(file);
                setDirty(true);
                requestAnimationFrame(() => { if (select.isConnected) select.value=path; });
                setNotice(`已导入 ${file.name}，请保存镜头以应用`);
              } catch (error) { setNotice(error instanceof Error ? error.message : '导入失败'); }
              finally { setBusy(false); }
            }}/>
          </label>}
        </div>;
      })}
      <label>音乐音量 <input name="volume" className="w-16 rounded border bg-transparent p-1" type="number" required min={0} max={100} step="any" defaultValue={(project.volume ?? .5)*100}/> %</label>
      <p className="w-full text-xs text-dls-secondary">背景视频静音循环，音乐贯穿全片。保存后预览。</p>
      <label><input required type="number" min={1} max={3600*fps} className="w-20 rounded border bg-transparent p-1" name="frames" defaultValue={active.frames}/> 帧 · {fps} fps</label>
      <button disabled={busy || external} className="rounded border px-2 py-1">保存镜头</button>
      <button type="button" onClick={() => navigator.clipboard.writeText(`请先读取视频工程，仅修改此镜头：${JSON.stringify({projectId:project.id,revision:project.revision,sceneId:active.id})}。`)
        .then(() => setNotice('已复制，请粘贴到对话中并补充修改要求'), () => setNotice('复制失败'))}>复制镜头引用</button>
    </form>}
    {playing && <p>暂停播放后编辑镜头和文字图层。</p>}
    </>}
    footer={renderJob && <ExportBar project={project} renderJob={renderJob} download={download} locked={locked || !!editing}/>}
  />;
}
