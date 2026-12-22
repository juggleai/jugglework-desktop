/** @jsxImportSource react */
import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { Pause, Play } from 'lucide-react';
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

type ExpansionProps = { expanded?: boolean; onToggleExpanded?: () => void };

export function WorkspaceMotionPanel({client, workspaceId, projectId, expanded, onToggleExpanded, download, sessionBusy=false}: ExpansionProps & {
  sessionBusy?:boolean;
  download?: (path:string) => Promise<void>;
  client: Pick<JuggleWorkServerClient, 'motionProject' | 'motionExport' | 'motionAssets' | 'motionImport' | 'motionBlob'> | null;
  workspaceId?: string | null; projectId: string;
}) {
  const [attempt, retry] = useState(0);
  const [project, setProject] = useState<MotionProject | null>();
  const [assets, setAssets] = useState<string[]>([]);
  const readLatest = useCallback(async () => {
    if (!client || !workspaceId) return;
    return parseMotionProject(JSON.stringify(await client.motionProject(workspaceId)), projectId);
  }, [client, workspaceId, projectId]);
  const acceptLatest = useCallback((latest:MotionProject) => {
    setProject(latest);
    if (client && workspaceId) void client.motionAssets(workspaceId).then(({paths})=>setAssets(paths)).catch(()=>{});
  },[client,workspaceId]);
  useEffect(() => {
    setProject(undefined);
    if (!client || !workspaceId) return;
    let active = true;
    client.motionAssets(workspaceId).then(({paths}) => { if (active) setAssets(paths); }).catch(() => { if (active) setAssets([]); });
    client.motionProject(workspaceId).then(data => {
      if (active) setProject(parseMotionProject(JSON.stringify(data), projectId));
    }).catch(() => { if (active) setProject(null); });
    return () => { active = false; };
  }, [client, workspaceId, projectId, attempt]);
  if (project && client && workspaceId) return <SessionMotionPanel project={project} expanded={expanded} onToggleExpanded={onToggleExpanded}
    onRefresh={() => retry(n => n + 1)}
    sessionBusy={sessionBusy} readLatest={readLatest} acceptLatest={acceptLatest}
    assets={assets} loadAsset={path => client.motionBlob(workspaceId,path)} importAsset={async file => {
      const path = await client.motionImport(workspaceId,file);
      setAssets(old => [path,...old]);
      return path;
    }}
    edit={async command => {
      const saved = parseMotionProject(JSON.stringify(await client.motionProject(workspaceId, command)), projectId);
      setProject(saved);
      return saved;
    }}
    download={download} renderJob={command => client.motionExport(workspaceId, command)}/>;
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

export function SessionMotionPanel({project, expanded, onToggleExpanded, onRefresh, edit, renderJob, download, assets=[], loadAsset, importAsset, sessionBusy=false, readLatest, acceptLatest}: ExpansionProps & {
  sessionBusy?:boolean; readLatest?:()=>Promise<MotionProject|undefined>; acceptLatest?:(latest:MotionProject)=>void;
  assets?:string[]; loadAsset?:(path:string)=>Promise<Blob>; importAsset?:(file:File)=>Promise<string>;
  download?: (path:string) => Promise<void>;
  project: MotionProject; onRefresh?: () => void;
  edit?: (command: MotionCommand) => Promise<MotionProject>; renderJob?: RenderJob;
}) {
  const scenes = useMemo(() => timeline(project), [project]);
  const total = scenes.at(-1)?.end ?? 0;
  const [frame, seek] = useState(0);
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
  async function save(command: MotionCommand) {
    if (!edit || busy) return;
    play(false); setBusy(true); setNotice('');
    try {
      const saved = await edit(command);
      const id = 'undo' in command ? active?.id : command.sceneId;
      const next = timeline(saved);
      const target = next.find(scene => scene.id === id);
      const offset = active && active.id === id ? frame - active.start : 0;
      if ('operation' in command) {
        const index = scenes.findIndex(s=>s.id===command.sceneId);
        const selected = command.operation === 'delete' ? Math.min(index,next.length-1) : index+1;
        seek(next[selected]?.start ?? 0);
      } else seek(target ? target.start + Math.min(offset, target.frames - 1) : Math.min(frame,(next.at(-1)?.end ?? 1)-1));
      setDraft(undefined);
      setDirty(false);
      setNotice('已保存');
    } catch (e) { setNotice(e instanceof Error ? e.message : '保存失败，请刷新'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!playing) return;
    const start = performance.now() - frame * 1000 / fps;
    let request: number;
    function tick(now: number) {
      const next = Math.floor((now - start) * fps / 1000);
      seek(Math.max(0, Math.min(next, total - 1)));
      if (next >= total) play(false);
      else request = requestAnimationFrame(tick);
    }
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
    // Capture the starting frame once per playback; seeking always pauses first.
  }, [playing, fps, total]);
  const scene = active && {...active,...draft};
  const ratio = project.aspectRatio ?? '16:9';
  const short = project.resolution ?? 720;
  const long = short === 720 ? 1280 : 1920;
  return <MotionEditorShell aspectRatio={ratio} expanded={expanded} onToggleExpanded={onToggleExpanded} header={<>
      <span className="truncate">分镜预览 · v{project.revision}</span>
      {edit && <button disabled={locked} onClick={() => save({...version, undo:true})}>撤销</button>}
      {onRefresh && <button disabled={locked} onClick={onRefresh}>刷新</button>}
    </>}
    canvas={scene && <MotionStage aspectRatio={ratio} scene={scene} frame={frame} start={scene.start} fps={fps} playing={playing} audio={project.audio} volume={project.volume} loadAsset={loadAsset}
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
      onPosition={edit && !busy ? (titleX,titleY) => {
        if (dirty) setDraft({...draft,title:scene.title,titleX,titleY});
        else void save({...version,sceneId:scene.id,titleX,titleY});
      } : undefined}/>}
    transport={<div className="flex items-center gap-2 tabular-nums">
      <button disabled={locked} aria-label={playing ? '暂停' : '播放'} onClick={() => {
        if (!playing && frame >= total - 1) seek(0);
        play(!playing);
      }}>{playing ? <Pause size={16}/> : <Play size={16}/>}</button>
      <input disabled={locked} className="min-w-0 flex-1" aria-label="播放位置" type="range" min={0} max={total-1} value={frame}
        onChange={event => { play(false); seek(event.currentTarget.valueAsNumber); }}/>
      {(frame/fps).toFixed(2)} / {(total/fps).toFixed(2)}s
    </div>}
    timeline={<div className="min-w-0 shrink-0">
      {edit && active && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        {([['insert','新增镜头'],['duplicate','复制镜头'],['split','分割镜头'],['delete','删除镜头']] as const).map(([operation,label]) =>
          <button key={operation} type="button" className="rounded border px-2 py-1 hover:bg-dls-hover disabled:opacity-40"
            disabled={locked || playing || (operation==='delete' ? scenes.length===1 : scenes.length>=100) || (operation==='split' && frame===active.start)}
            title={operation==='split' ? '暂停后将播放头移到镜头内部' : label}
            onClick={()=>save({...version,sceneId:active.id,operation,...(operation==='split'?{atFrame:frame-active.start}:{})})}>{label}</button>)}
        <span>第 {scenes.indexOf(active)+1} 镜 · {frame-active.start+1}/{active.frames} 帧</span>
      </div>}
      <MotionTimeline project={project} frame={frame} playing={playing} disabled={locked} loadAsset={loadAsset}
        onSeek={next => {play(false); seek(next);}}
        onEdit={patch => void save({...version,...patch})}
        onVolume={volume => { if (active) void save({...version,sceneId:active.id,volume}); }}/>
    </div>}
    inspector={<>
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
    footer={renderJob && <ExportBar project={project} renderJob={renderJob} download={download} locked={locked}/>}
  />;
}
