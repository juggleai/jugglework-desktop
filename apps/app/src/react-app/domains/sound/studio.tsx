import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AudioLines, History as Clock, RefreshCw, Redo2, Undo2, Trash2, Mic, Waves } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { CreationForm, type Model, type Voice } from "./form";
import { bind, editor, hydrate, pageDefaults, projects, snapshot, storageStatus, type Draft, type Mode } from "./project";
import { History } from "./history";
import { readSample, Player } from "./player";
import { cancellable, expireAuditions, keyOf, label, letter, modes, names, request, running, type Asset, type AudioClient, type Job, type Sample } from "./media";

type Scope = {workspaceId:string;sessionId:string;projectScope?:string;full?:{client:{audio?:AudioClient}}};
type LibraryVoice = Voice & {model:Model};
type Choice = {job:string}|{path:string};
const primary = "bg-teal-700 text-white hover:bg-teal-800";
const field = "w-full rounded-lg border bg-background p-2 text-sm focus-visible:ring-2 focus-visible:ring-teal-600";
const card = "flex w-52 shrink-0 items-center gap-2 rounded-xl border p-2 text-start hover:bg-muted aria-pressed:border-teal-600 aria-pressed:bg-teal-500/5";
const date = (ts:number) => new Date(ts).toLocaleString();
const fileName = (path:string) => path.split("/").pop() || "配音";

export function Studio({workspaceId,sessionId,projectScope,full}:Scope) {
  const project = projects(snapshot(workspaceId))?.sessions[sessionId];
  const client = full?.client.audio;
  if (!project || projectScope!==JSON.stringify([workspaceId,project]) || !client?.voices) {
    return <p role="status" className="m-auto p-4 text-sm">请在本地工作区打开声音项目，并检查工坊权限与桌面版本。</p>;
  }
  return <Panel key={JSON.stringify([projectScope,sessionId])} scope={[workspaceId,sessionId,project]} client={client}/>;
}

function Listen({load,title,filename}:{load:()=>Promise<ArrayBuffer>;title:string;filename?:string}) {
  const [data,setData] = useState<ArrayBuffer>();
  const [failed,fail] = useState(false);
  const [attempt,retry] = useState(0);
  const reader = useRef(load);
  reader.current = load;
  useEffect(()=>{
    let live=true;
    fail(false);
    void reader.current().then(bytes=>{if(live)setData(bytes);},()=>{if(live)fail(true);});
    return ()=>{live=false;};
  },[attempt]); // parent keys this component by the immutable asset/candidate
  if (failed) return <button className="underline" onClick={()=>retry(x=>x+1)}>音频不可用，重新读取</button>;
  return data ? <Player data={data} title={title} filename={filename}/> : <span role="status">正在读取音频…</span>;
}

function Panel({scope,client}:{scope:[string,string,string];client:AudioClient}) {
  const [workspace,session,project] = scope;
  const store = useMemo(()=>editor(workspace,session,project),[workspace,session,project]);
  const state = useSyncExternalStore(store.subscribe,store.get);
  const storage = useSyncExternalStore(store.subscribe,()=>storageStatus(...scope));
  const {draft:d,versions,selectedCandidateId} = state;
  const [models,setModels] = useState<Model[]>([]);
  const [voices,setVoices] = useState<LibraryVoice[]>([]);
  const [jobs,setJobs] = useState<Job[]>([]);
  const [assets,setAssets] = useState<Asset[]>([]);
  const [refresh,invalidate] = useState(0);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState(false);
  const [notice,tell] = useState("");
  const [choice,choose] = useState<Choice>();
  const [library,setLibrary] = useState(false);
  const [voiceDialog,showVoices] = useState(false);
  const [search,setSearch] = useState("");
  const [assetQuery,setAssetQuery] = useState("");
  const matches = assets.filter(a=>fileName(a.path).toLowerCase().includes(assetQuery.trim().toLowerCase()));
  const [history,showHistory] = useState<[number,number]|null>();
  const [name,setName] = useState("");
  const [sample,setSample] = useState<Sample>();
  const [reference,setReference] = useState("");
  const [sharedPage,setSharedPage] = useState<Mode>();
  const share = sharedPage===d.mode;
  const [saved,setSaved] = useState<{voiceRef:string;modelKey:string}>();
  const [pending,setPending] = useState<Draft>();
  const [switchVoice,setSwitchVoice] = useState<{voiceRef:string;model:Model;draft:Draft}>();
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(pending===d && panel.current)panel.current.scrollTop=0;
  },[pending,d]);
  const lock = useRef(false);
  const epoch = useRef(0);
  const saveAttempt = useRef<{key:string;id:string} | null>(null);
  const selections = useRef(new Map<string,string>());
  const current = models.find(m=>keyOf(m.ref)===d.modelKey && m.modes.includes(d.mode));
  const compatible = voices.filter(v=>keyOf(v.model.ref)===d.modelKey);
  const selected = choice && "job" in choice ? jobs.find(j=>j.jobId===choice.job) : undefined;
  const path = choice && "path" in choice ? choice.path : selected?.artifact?.path;
  const version = versions.find(v=>v.requestId && v.requestId===selected?.clientRequestId);
  const preview = selected?.status==="preview_ready" ? selected : undefined;
  const candidates = preview?.candidates ?? [];
  const which = candidates.findIndex(c=>c.candidateId===selectedCandidateId && c.status==="ready");
  const saveAllowed = preview && (preview.mode==="voice-clone" || models.find(m=>keyOf(m.ref)===keyOf(preview.model))?.canSave);
  const refreshAll = ()=>invalidate(n=>n+1);
  const resetSample = ()=>{epoch.current++;setSample(undefined);setReference("");};
  const selectCandidate = (jobId:string,id:string)=>{
    selections.current.set(jobId,id);store.select(id);
  };
  const pick = (target:Choice)=>{
    epoch.current++;store.select("job" in target?selections.current.get(target.job):undefined);
    setSaved(undefined);setName("");choose(target);tell("");
  };
  const ready = storage!=="idle" && storage!=="loading";
  useEffect(()=>{void hydrate(workspace,session,project);},[store,workspace,session,project]);
  useEffect(()=>{
    let live=true;
    setLoading(true);
    async function load(){
      const lists = await Promise.all(modes.map(mode=>client.models(mode)));
      const all = [...new Map(lists.flatMap(l=>l.models).map(m=>[keyOf(m.ref),m])).values()];
      const result = await Promise.allSettled(all.filter(m=>m.modes.includes("text-to-speech")).map(async model=>
        (await client.voices(model.ref,"text-to-speech")).items.map(v=>({...v,model}))));
      if(!live)return;
      setModels(all);
      setVoices(result.flatMap(r=>r.status==="fulfilled"?r.value:[]));
      if(result.some(r=>r.status==="rejected")) tell("部分模型的音色不可用，请检查提供商后刷新。");
    }
    void load().catch(()=>{if(live){setModels([]);setVoices([]);tell("无法读取模型，请检查工坊权限和个人提供商。");}}).finally(()=>{if(live)setLoading(false);});
    void client.assets().then(r=>{if(live)setAssets(r.items);},()=>{if(live)tell("读取作品失败，请刷新。");});
    return ()=>{live=false;};
  },[client,refresh]);
  useEffect(()=>{
    let live=true, timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {
        const {items}=await client.jobs();
        if(!live)return;
        setJobs(expireAuditions(items,Date.now()));
        if(items.some(running))timer=setTimeout(poll,1800);
        else if(items.some(j=>j.status==="preview_ready"))timer=setTimeout(poll,12000);
      }catch{if(live){
        setJobs(old=>old.filter(j=>j.status!=="preview_ready"));
        tell("记录暂时不可用，请刷新核对状态，勿重复提交。");
      }}
    };
    void poll();
    return ()=>{live=false;clearTimeout(timer);};
  },[client,refresh]);
  useEffect(()=>{
    const deadlines=jobs.filter(j=>j.status==="preview_ready").map(j=>j.expiresAt??0);
    if(!deadlines.length)return;
    const timer=setTimeout(()=>setJobs(old=>expireAuditions(old,Date.now())),Math.max(0,Math.min(...deadlines)-Date.now()));
    return ()=>clearTimeout(timer);
  },[jobs]);
  useLayoutEffect(()=>{
    if (!ready || loading || current || d.modelKey) return;
    const available=models.filter(m=>m.modes.includes(d.mode));
    if(available.length!==1)return;
    const [next]=available;
    store.defaultModel(keyOf(next.ref),next.formats.includes(d.format)?d.format:next.formats[0]);
    const updated=store.get().draft;
    setPending(old=>old===d?updated:old);
  },[ready,loading,current,models,d.mode,d.modelKey,d.format,store]);
  useEffect(()=>{
    if(!sample)return;
    const timer=setTimeout(()=>{resetSample();tell("原录音已过期，请重新选择。");},600000);
    return ()=>clearTimeout(timer);
  },[sample]);
  useLayoutEffect(()=>{
    epoch.current++;
    if(sample && (d.mode!=="voice-clone" || sample.modelKey!==d.modelKey))resetSample();
  },[d.mode,d.modelKey]);
  useLayoutEffect(()=>{
    setSharedPage(undefined);
    if(selected && selected.mode!==d.mode && selected.mode!=="text-to-speech")choose(undefined);
  },[d.mode]);
  useEffect(()=>{
    if(!preview || selectedCandidateId)return;
    const ok=preview.candidates?.filter(c=>c.status==="ready");
    if(ok?.length===1)selectCandidate(preview.jobId,ok[0].candidateId);
  },[preview,selectedCandidateId,store]);
  const reason = storage==="conflict" ? "另一窗口修改了项目，请重新打开核对。" : "";
  async function perform(action:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setBusy(true);tell("");
    try{await action();}catch(e){
      const code = (e as {code?:string})?.code;
      tell(code==="audio_not_approved"?"未确认，本次操作已取消。":code==="cleanup_pending"?"清理尚未完成，请检查原服务。":"操作未完成，请刷新核对记录与模型配置，勿重复提交。");
    }finally{lock.current=false;setBusy(false);refreshAll();}
  }
  function submit(){
    if(!current || reason || store.get().draft!==d || loading || lock.current)return;
    if(d.mode==="text-to-speech" && !compatible.some(v=>v.voiceRef===d.voiceRef)){tell("请选择可用音色。");return;}
    void perform(async()=>{
      const id=crypto.randomUUID();
      const body=request(d,current,id,sample,reference);
      store.commit(names[d.mode],id);
      const before=epoch.current;
      const {job}=await client.generate(body);
      setJobs(old=>expireAuditions([job,...old.filter(j=>j.jobId!==job.jobId)],Date.now()));
      if(before===epoch.current && store.get().draft===d && !choice){pick({job:job.jobId});setLibrary(false);}
      else tell("已提交，请在生成记录中查看。当前试听已保留。");
      if(d.mode==="voice-clone")resetSample();
    });
  }
  function useVoice(voiceRef:string,modelKey:string,confirmed=false){
    const model=models.find(m=>keyOf(m.ref)===modelKey && m.modes.includes("text-to-speech"));
    if(!model || !voices.some(v=>v.voiceRef===voiceRef && keyOf(v.model.ref)===modelKey)){
      tell("原配音模型或音色不可用，请刷新核对。");return "音色不可用，未切换。";
    }
    const page=pageDefaults(store.get(),"text-to-speech");
    const prior=page.modelKey??d.modelKey;
    if(!confirmed && prior && prior!==modelKey){
      setSwitchVoice({voiceRef,model,draft:d});return "请在右侧确认切换配音模型，尚未生成。";
    }
    const format=page.format??d.format;
    store.navigate("text-to-speech");
    store.patch({modelKey,voiceRef,format:model.formats.includes(format)?format:model.formats[0]});
    store.commit("使用音色");showVoices(false);setSaved(undefined);tell("音色已选中，原配音文案已保留。");
    return "已切换到配音音色，未生成。";
  }
  function save(){
    if(!preview || !saveAllowed || !name.trim() || (preview.candidates && which<0) || !(preview.expiresAt!>Date.now()))return;
    void perform(async()=>{
      const ticket=epoch.current;
      const input={jobId:preview.jobId,name:name.trim(),...(which>=0 && {candidateId:candidates[which].candidateId})};
      const key=JSON.stringify(input);
      if(saveAttempt.current?.key!==key)saveAttempt.current={key,id:crypto.randomUUID()};
      const result=await client.saveVoice({...input,clientRequestId:saveAttempt.current.id});
      setJobs(old=>old.map(j=>j.jobId===preview.jobId?{...j,status:"succeeded"}:j));
      if(ticket===epoch.current)setSaved({voiceRef:result.voiceRef,modelKey:keyOf(result.model)});
      tell(`「${input.name}」已加入我的音色。`);
    });
  }
  const action = useRef<Parameters<typeof bind>[3]>(null);
  useLayoutEffect(()=>{
    const selectedAlias=which<0?null:letter(which);
    action.current={
      context:()=>JSON.stringify({shared:share? (d.mode==="text-to-speech" ? {text:d.text} : {sampleText:d.sampleText,...(d.mode==="voice-design" && {description:d.description})}):false,
        modelReady:!!current,capabilities:current&&{formats:current.formats,modes:current.modes,maxCandidates:current.maxCandidates,canSave:current.canSave},
        recentVersions:store.get().versions.slice(-10).map(v=>({id:v.id,mode:v.draft.mode})),
        voices:voices.map((v,i)=>({id:`voice${i+1}`,source:v.source,selected:v.voiceRef===d.voiceRef,compatible:keyOf(v.model.ref)===d.modelKey})),
        candidates:candidates.map((c,i)=>({id:letter(i),status:c.status})),selectedAlias,version:version?.id,
        preview:!!preview,view:epoch.current,sampleReady:!!sample}),
      async run(op,args,signal){
        signal.throwIfAborted();
        if(op==="speech"||op==="preview"){
          setPending(store.get().draft);
          return "请在右侧核对模型、文案与生成数量，点击生成按钮确认。尚未提交。";
        }
        if(op==="compare"){
          const pair:[number,number]=[Number(args.left),Number(args.right)];
          if(pair.some(id=>!versions.some(v=>v.id===id)))return "未找到指定版本。";
          showHistory(pair);return "已打开版本对比。";
        }
        if(op==="sample"){tab("voice-clone");return "请在右侧选择授权录音，尚未上传。";}
        if(op==="select_candidate"||op==="save"){
          if(lock.current)return "正在处理上一项操作，请稍后再试。";
          if(!preview)return "请先打开有效试听。";
          if(args.id){
            const c=candidates.find((c,i)=>letter(i)===args.id && c.status==="ready");
            if(!c)return "此候选不可用。";
            selectCandidate(preview.jobId,c.candidateId);
          }
          if(op==="save"){setName(String(args.name??""));return "请在右侧核对候选并确认保存。";}
          return `已选中候选 ${args.id}。`;
        }
        if(op==="select_voice"||op==="remove_voice"){
          const v=voices.find((_,i)=>`voice${i+1}`===args.id);
          if(!v)return "请在右侧选择音色。";
          if(op==="remove_voice"){showVoices(true);return "请在音色列表中确认删除目标。";}
          return useVoice(v.voiceRef,keyOf(v.model.ref));
        }
        return op==="export"?"请在右侧选择已完成作品并点击下载。":"请在生成记录中选中任务并确认停止。";
      },
    };
  });
  useLayoutEffect(()=>{
    if(ready)return bind(workspace,session,project,{context:()=>action.current!.context(),run:(...args)=>action.current!.run(...args)});
  },[workspace,session,project,ready]);
  if(!ready)return <span className="m-auto text-xs" role="status">正在打开声音项目…</span>;
  function tab(mode:Mode){
    if(mode===d.mode)return;
    store.navigate(mode);tell("");
  }
  const active=jobs.filter(running).length;
  return <div ref={panel} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto bg-background text-xs text-foreground [container-type:size]">
    <header className="flex flex-wrap items-center gap-2 border-b bg-muted/20 px-3 py-2">
      <div className="flex rounded-lg bg-muted p-0.5">{modes.map(m=><button key={m} type="button" aria-pressed={d.mode===m} onClick={()=>tab(m)}
        className="rounded-md px-2.5 py-1.5 font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm">
        <span className="hidden @[700px]:inline">{names[m]}</span><span className="@[700px]:hidden">{m==="text-to-speech"?"配音":names[m].slice(2)}</span></button>)}</div>
      <Button size="sm" variant="ghost" className="ms-auto" onClick={()=>showVoices(true)}><Mic/>我的音色</Button>
    </header>
    <div className="flex flex-wrap items-center gap-1 border-b px-3 py-1.5 text-muted-foreground">
      <span>草稿 V{versions.length}</span>
      <Button variant="ghost" size="icon-sm" aria-label="撤销" onClick={store.undo}><Undo2/></Button>
      <Button variant="ghost" size="icon-sm" aria-label="重做" onClick={store.redo}><Redo2/></Button>
      <Button variant="ghost" size="sm" onClick={()=>showHistory(null)}><Clock/>版本历史</Button>
      <label className="ms-auto flex items-center gap-1"><input type="checkbox" checked={share} onChange={e=>setSharedPage(e.target.checked?d.mode:undefined)}/>向聊天模型共享本页文案</label>
    </div>
    {storage==="memory"&&<p role="status" className="p-2">安全存储不可用，版本仅保留在本次会话。</p>}
    {pending===d && <p role="status" className="bg-muted px-4 py-2">对话已准备好参数，请核对并点击下方生成按钮。</p>}
    {notice&&<p className="border-b px-4 py-2" role="status">{notice}</p>}
    <div className="grid min-h-[390px] flex-1 grid-cols-1 @max-[700px]:flex-none @[700px]:grid-cols-[16rem_minmax(0,1fr)] @[1160px]:grid-cols-[18rem_minmax(0,1fr)_14rem]">
      <div className="flex min-h-0 min-w-0 flex-col border-e @max-[700px]:h-[clamp(18rem,100cqh-13rem,40rem)] @max-[700px]:border-b">
        <input type="file" ref={input} accept=".wav,.mp3" hidden onChange={e=>{
          const file=e.target.files?.[0];e.target.value="";if(!file)return;
          const ticket=++epoch.current;
          void readSample(file).then(data=>{if(ticket===epoch.current){setReference("");setSample({...data,fileName:file.name,modelKey:d.modelKey});tell("已在本地检查录音，尚未上传。");}},()=>tell("请选择 3–30 秒可解码的非静音 WAV 或 MP3，最大 10 MiB。"));
        }}/>
        <CreationForm store={store} models={models} voices={compatible} loading={loading} sample={sample} referenceText={reference}
          setReference={setReference} pick={()=>input.current?.click()} clearSample={resetSample} busy={busy} reason={reason} refresh={refreshAll}
          submit={()=>{setPending(undefined);submit();}}/>
      </div>
      <section className="flex min-h-56 min-w-0 flex-col overflow-y-auto bg-muted/30">
        <div className="flex items-center gap-2 border-b bg-background px-3 py-2">
          <span className="truncate">{version?`V${version.id} · `:""}{path?fileName(path):selected?names[selected.mode]:"试听区"}</span>
          {selected&&<span className="ms-auto text-muted-foreground" role="status">{label[selected.status]}</span>}
        </div>
        <div className="my-auto grid min-w-0 gap-3 p-4">
          {path?<Listen key={path} title={fileName(path)} filename={fileName(path)} load={()=>client.preview(path)}/>:preview?<>
            {preview.mode==="voice-clone"?<Listen key={preview.jobId} title="克隆试听" load={()=>client.audition(preview.jobId)}/>:candidates.map((c,i)=>
              <div key={c.candidateId} className="flex min-w-0 items-center gap-2 rounded-lg border bg-background p-2">
                <label className="flex items-center gap-2"><input type="radio" name="candidate" aria-label={`选择候选 ${letter(i)} 用于保存`} disabled={busy||c.status!=="ready"} checked={which===i} onChange={()=>selectCandidate(preview.jobId,c.candidateId)}/>{letter(i)}</label>
                <div className="min-w-0 flex-1">{c.status==="ready"?<Listen title={`候选 ${letter(i)}`} load={()=>client.audition(preview.jobId,c.candidateId)}/>:label[c.status]}</div>
              </div>)}
            <p className="text-muted-foreground">私有试听 · 生成后保留 15 分钟，重启后失效</p>
            {version && (version.draft.description!==d.description || version.draft.sampleText!==d.sampleText) && <p>文案已修改，当前试听来自 V{version.id}。</p>}
            {saveAllowed?<><input value={name} disabled={busy} className={field} aria-label="音色名称" maxLength={80} placeholder="给这个声音起个名字" onChange={e=>setName(e.target.value)}/>
              <Button className={primary} disabled={busy||!name.trim()||!!preview.candidates&&which<0} onClick={save}>保存音色 {which>=0?letter(which):""}</Button></>:<span>仅试听 · 请配置兼容的配音模型</span>}
            <Button size="sm" variant="ghost" disabled={busy} onClick={()=>{if(window.confirm("放弃未保存的试听并清理临时音色？"))void perform(async()=>{await client.discardAudition(preview.jobId);});}}>放弃试听</Button>
          </>:<div className="space-y-3 text-center"><Waves className="mx-auto size-12 text-teal-600" strokeWidth={1.25}/>
            <h3 className="text-base font-medium">{selected?label[selected.status]:d.mode==="voice-design"?"用文字设计新声音":d.mode==="voice-clone"?"试听你的授权音色":"在这里试听配音"}</h3>
            <p className="text-muted-foreground">{selected?.error?.message??(selected?selected.model.modelID:"提交后可在生成记录中查看，不会自动播放。")}</p>
            {selected&&cancellable(selected)&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void perform(async()=>{await client.cancel(selected.jobId);})}>停止等待</Button>}
            {selected?.error?.code==="cleanup_pending"&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void perform(async()=>{await client.discardAudition(selected.jobId);})}>重试清理</Button>}
          </div>}
          {saved&&<Button disabled={loading} className={primary} onClick={()=>useVoice(saved.voiceRef,saved.modelKey)}>用此音色配音</Button>}
        </div>
      </section>
      <aside className="hidden space-y-4 overflow-auto border-s p-4 @[1160px]:block"><h3 className="text-sm font-semibold">{selected?"本次生成":"当前项目"}</h3>
        <p className="break-all text-muted-foreground">{selected?.model.modelID??current?.ref.modelID}</p>
        {selected&&<p>{date(selected.createdAt)}</p>}{path&&<p className="break-all">{path}</p>}
        {version&&<p className="whitespace-pre-wrap break-words border-t pt-3">{version.draft.mode==="voice-design"?version.draft.description:version.draft.mode==="voice-clone"?version.draft.sampleText:version.draft.text}</p>}
      </aside>
    </div>
    <section className="shrink-0 border-t px-4 pb-3"><div className="flex flex-wrap items-center gap-3 py-2">
      <button type="button" className="font-semibold aria-pressed:text-teal-600" aria-pressed={!library} onClick={()=>setLibrary(false)}>生成记录 {active?`· ${active} 项进行中`:""}</button>
      <button type="button" className="font-semibold aria-pressed:text-teal-600" aria-pressed={library} onClick={()=>{setLibrary(true);refreshAll();}}>我的作品</button>
      {library&&<input type="search" aria-label="搜索作品" placeholder="搜索作品" className="w-32 rounded-md border bg-background px-2 py-1" value={assetQuery} onChange={e=>setAssetQuery(e.target.value)}/>}
      <Button className="ms-auto" size="icon-sm" variant="ghost" aria-label="刷新记录" onClick={refreshAll}><RefreshCw/></Button></div>
      <div className="flex min-h-20 gap-2 overflow-x-auto">
        {library?matches.map(a=><button className={card} key={a.path} aria-pressed={a.path===path} onClick={()=>pick({path:a.path})}><AudioLines/><span className="truncate">{fileName(a.path)}<br/>{Math.ceil(a.bytes/1024)} KB · {date(a.createdAt)}</span></button>):
          jobs.map(j=><button className={card} key={j.jobId} aria-pressed={selected?.jobId===j.jobId} onClick={()=>{if(j.mode!=="text-to-speech"&&d.mode!==j.mode)tab(j.mode);pick({job:j.jobId});}}>
            <Waves/><span className="min-w-0 space-y-1"><strong className="block truncate">{names[j.mode]} · {label[j.status]}</strong><span className="block truncate">{j.model.modelID}</span><time>{date(j.createdAt)}</time></span></button>)}
        {!(library?matches:jobs).length&&<span className="m-auto text-muted-foreground">{library?assets.length?"没有匹配的作品。":"还没有配音作品。":"当前会话还没有生成记录。"}</span>}
      </div></section>
    <Dialog open={voiceDialog} onOpenChange={showVoices}><DialogContent><DialogTitle>我的音色</DialogTitle>
      <input className={field} type="search" placeholder="搜索音色或模型" value={search} onChange={e=>setSearch(e.target.value)}/>
      <div className="max-h-[55vh] overflow-auto">{voices.filter(v=>v.source!=="preset"&&`${v.name} ${v.model.ref.modelID}`.includes(search)).map(v=><div className="flex items-center gap-2 border-b py-2" key={v.voiceRef}>
        <span className="min-w-0 flex-1 truncate">{v.name}<small className="block text-muted-foreground">{v.source==="designed"?"文字设计":"录音克隆"} · {v.model.ref.modelID}</small></span>
        <Button size="sm" variant="outline" onClick={()=>useVoice(v.voiceRef,keyOf(v.model.ref))}>用于配音</Button>
        <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={`删除 ${v.name}`} onClick={()=>void perform(async()=>{await client.removeVoice(v.voiceRef);tell("音色已移除。");})}><Trash2/></Button>
      </div>)}{!voices.some(v=>v.source!=="preset")&&<p>还没有保存的音色。可用文字设计或录音克隆。</p>}</div>
    </DialogContent></Dialog>
    {switchVoice && switchVoice.draft===d && <Dialog open onOpenChange={open=>{if(!open)setSwitchVoice(undefined);}}><DialogContent>
      <DialogTitle>切换配音模型？</DialogTitle>
      <p className="break-all">此音色需使用 {switchVoice.model.ref.providerID} / {switchVoice.model.ref.modelID}。保留原配音文案，不自动生成。</p>
      <Button variant="outline" onClick={()=>setSwitchVoice(undefined)}>取消</Button>
      <Button className={primary} onClick={()=>{useVoice(switchVoice.voiceRef,keyOf(switchVoice.model.ref),true);setSwitchVoice(undefined);}}>确认切换</Button>
    </DialogContent></Dialog>}
    {history!==undefined&&<History store={store} pair={history} onClose={()=>showHistory(undefined)} renderAudio={v=>{
      const job=jobs.find(j=>j.clientRequestId===v.requestId);
      const title=`V${v.id} · ${names[v.draft.mode]}`;
      const file=job?.artifact?.path;
      if(file)return <Listen key={file} title={title} load={()=>client.preview(file)}/>;
      if(job?.status!=="preview_ready")return <span>{title} · {job?label[job.status]:"没有关联音频"}</span>;
      if(job.mode==="voice-clone")return <Listen key={job.jobId} title={title} load={()=>client.audition(job.jobId)}/>;
      return job.candidates?.map((c,i)=>c.status==="ready" && <Listen key={c.candidateId} title={`${title} · ${letter(i)}`} load={()=>client.audition(job.jobId,c.candidateId)}/>);
    }}/>}
  </div>;
}
