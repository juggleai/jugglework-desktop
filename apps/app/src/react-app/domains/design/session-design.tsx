import {createContext,createRef,lazy,Suspense,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {registerPreview,useDesignPanel} from './panel-bridge'
import {lastPage,recentDesign,type LastPage} from './recent'
import {unpack} from './project'
import {designContext,type CurrentDesign} from './chat-context'
import type {DesignSummary} from '../../../app/lib/jugglework-server'
import {useDesktopPluginAvailability} from '@/react-app/shell/desktop-plugin-catalog'
import type {AIContext} from './planner'
import type {DesignProject} from './project'
import type {Design} from './render'
import {toast} from '@/components/ui/sonner'
import type {designResult} from './turn-result'

const Studio=lazy(()=>import('./studio'))
type Props=AIContext & {enabled:boolean;children:ReactNode;draft:string;attach(file:File):boolean;submit(instruction:string):Promise<string>;streaming:boolean;result?:ReturnType<typeof designResult>;turnId?:string}
type Editor={id:string;revision:number;project?:DesignProject;index?:number;editing?:boolean}
type Controls={active:boolean;pending:boolean;launch():void;exit():void;hasContext:boolean;send(text:string):Promise<void>;artifact(result:NonNullable<ReturnType<typeof designResult>>):ReactNode}
const Context=createContext<Controls|null>(null)
export function useDesignChat(){return useContext(Context)}
function Cover({item,client,workspace,session}:Pick<Props,'client'|'workspace'|'session'>&{item:DesignSummary}){
  const [src,setSrc]=useState(item.thumbnail)
  useEffect(()=>{
    if(item.thumbnail.length>300)return
    let live=true
    async function draw(){
      const {project}=await client.readDesign(workspace,session,item.id)
      if(!live)return
      const {drawPage}=await import('./batch-render')
      const canvas=document.createElement('canvas')
      await drawPage(canvas,project)
      if(!live)return
      const preview=document.createElement('canvas')
      preview.width=144;preview.height=Math.round(144*project.height/project.width)
      preview.getContext('2d')?.drawImage(canvas,0,0,preview.width,preview.height)
      setSrc(preview.toDataURL('image/jpeg',.8))
    }
    void draw().catch(()=>{})
    return ()=>{live=false}
  },[client,workspace,session,item.id,item.revision,item.thumbnail])
  return <img className="h-20 w-16 rounded-md bg-gray-3 object-contain" src={src} alt=""/>
}
export function SessionDesign(props:Props){
  const plugins=useDesktopPluginAvailability()
  return props.enabled && plugins.development && plugins.allows('juggledesign') ? <LocalDesign key={JSON.stringify([props.workspace,props.session])} {...props}/> : <>{props.children}</>
}

function LocalDesign({client,workspace,session,draft,attach,children,model,images,submit,streaming,result,turnId}:Props){
  const [items,setItems]=useState<DesignSummary[]>([])
  const panel=useDesignPanel(session,workspace)
  const scope=JSON.stringify([workspace,session])
  const storageKey=`design:last:${scope}`
  const [last,setLast]=useState<LastPage|undefined>(()=>lastPage(storageKey))
  function remember(id:string,index:number){
    setLast(prev=>prev?.id===id&&prev.index===index?prev:{id,index})
    try{localStorage.setItem(storageKey,JSON.stringify({id,index}))}catch{/* session memory remains available */}
  }
  type Slot={view:React.RefObject<{index:number;revision:number;page:Design}|null>;dirty:boolean}
  const slots=useRef(new Map<string,Slot>()).current
  const [editors,setEditors]=useState<Record<string,Editor>>({})
  const recent=recentDesign(items,last)
  const currentId=panel.activeId??recent?.id
  const editor=currentId?editors[currentId]:undefined
  useEffect(()=>{
    if(panel.activeId)remember(panel.activeId,slots.get(panel.activeId)?.view.current?.index??editors[panel.activeId]?.index??0)
  },[panel.activeId,editors])
  function mount(next:Editor,focus=true){
    if(!slots.has(next.id))slots.set(next.id,{view:createRef(),dirty:false})
    setEditors(prev=>({...prev,[next.id]:next}))
    if(focus)panel.open(next.id,next.project?.title||'图文工作台')
  }
  useEffect(()=>{
    let live=true
    for(const id of slots.keys())if(!panel.tabs.includes(id))slots.delete(id)
    if(Object.keys(editors).some(id=>!panel.tabs.includes(id)))setEditors(prev=>Object.fromEntries(Object.entries(prev).filter(([id])=>panel.tabs.includes(id))))
    for(const id of panel.tabs)if(!editors[id])void client.readDesign(workspace,session,id).then(({summary,project})=>{
      if(live)mount({id,revision:summary.revision,project},false)
    }).catch(()=>{if(live)setError('设计稿加载失败，请重新打开。')})
    return ()=>{live=false}
  },[panel.tabs,editors,client,workspace,session])
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const [refresh,setRefresh]=useState(0)
  const [selected,setSelected]=useState(false)
  const [target,watch]=useState<{turnId:string;origin:string|null}|null>(null)
  const active=useRef(false),latest=useRef({attach,panel,editors})
  useEffect(()=>{if(error){toast.error(error);setError('')}},[error])
  useLayoutEffect(()=>{
    active.current=true;latest.current={attach,panel,editors}
    return ()=>{active.current=false}
  },[attach,panel,editors])
  async function send(text:string){
    if(pending||streaming||!text.trim())return
    const slot=currentId?slots.get(currentId):undefined
    if(slot?.dirty){setError('右侧修改尚未保存，请保存后再发送。');return}
    setPending(true);setError('')
    try{
      let context:CurrentDesign|undefined
      if(currentId){
        if(editor && slot?.view.current?.revision){
          context={id:editor.id,...slot.view.current}
        }else{
          if(slot||panel.activeId)throw Error('设计稿正在加载，请稍后再发送。')
          if(!recent)throw Error('本会话还没有可修改的设计稿。')
          const id=recent.id
          const saved=await client.readDesign(workspace,session,id)
          if(latest.current.panel.activeId||latest.current.panel.hasOtherTab!==panel.hasOtherTab)throw Error('当前页面已变化，请确认修改目标。')
          const index=recent.index
          const page=unpack(saved.project).pages[index]
          if(!page)throw Error('上次编辑的页面已删除，请从图文预览选择页面。')
          context={id,index,page,revision:saved.summary.revision}
        }
      }
      if(!active.current)return
      const sent=await submit(designContext(context))
      setSelected(false);watch({turnId:sent,origin:panel.activeId})
    }catch(e){setError(e instanceof Error?e.message:'发送失败，请重试。')}
    finally{setPending(false)}
  }
  useEffect(()=>{
    const abort=new AbortController()
    async function check(){
      try{
        const result=await client.listDesigns(workspace,session,abort.signal)
        if(abort.signal.aborted)return
        setItems(result.items)
      }catch{if(!abort.signal.aborted)setError('无法读取工作区设计，请刷新重试')}
    }
    void check()
    return ()=>abort.abort()
  },[client,workspace,session,refresh])
  useEffect(()=>{
    if(!target||target.turnId!==turnId||!result||result.session!==session)return
    let live=true
    const {id,index}=result
    void client.readDesign(workspace,session,id).then(({summary,project})=>{
      if(!live)return
      watch(null);setItems(prev=>[summary,...prev.filter(item=>item.id!==id)])
      const slot=slots.get(id),current=latest.current.panel
      const focus=current.activeId===target.origin
      if(!slot?.dirty&&(focus||current.tabs.includes(id))&&(slot?.view.current?.revision??0)<summary.revision){
        mount({id,revision:summary.revision,project,index:Math.min(index,project.extraPages?.length??0),editing:latest.current.editors[id]?.editing},focus)
      }
    }).catch(()=>{if(live){setRefresh(v=>v+1);setError('设计已保存，但预览加载失败。')}})
    return ()=>{live=false}
  },[target,turnId,result?.session,result?.id,result?.index,session,workspace,client])
  useLayoutEffect(()=>{
    if(!recent)return
    return registerPreview(scope,async()=>{
      const item=items.find(s=>s.id===recent.id)
      if(!item||!active.current)return false
      if(editors[item.id])panel.open(item.id,item.title)
      else{
        try{
          const {summary,project}=await client.readDesign(workspace,session,item.id)
          if(!active.current||latest.current.panel.activeId)return false
          mount({id:item.id,project,revision:summary.revision,index:Math.min(recent.index,project.extraPages?.length??0)})
        }catch{setError('无法读取设计稿，请检查工作区文件。');return false}
      }
      return true
    })
  },[scope,items,editors,panel.open,client,recent?.id,recent?.index])
  async function open(id:string,index:number){
    if(pending)return
    const existing=editors[id]
    if(existing){mount({...existing,editing:true,index});return}
    setPending(true)
    try{
      const {summary,project}=await client.readDesign(workspace,session,id)
      if(active.current)mount({id,revision:summary.revision,project,index:Math.min(index,project.extraPages?.length??0),editing:true})
    }catch{setError('无法打开设计稿，请检查工作区文件是否还在。')}finally{setPending(false)}
  }
  const artifact:Controls['artifact']=result=>{
    if(result.session!==session)return null
    const item=items.find(s=>s.id===result.id)
    if(!item)return null
    return <button type="button" data-testid="artifact-card" disabled={pending} onClick={()=>open(item.id,result.index)}
      className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring" title="打开最新设计稿并编辑">
      <Cover key={item.revision} item={item} client={client} workspace={workspace} session={session}/>
      <span className="min-w-0"><span className="block truncate text-sm">{item.title||'未命名设计'}</span><span className="text-xs text-muted-foreground">图文工作台</span></span>
      <span className="ml-auto shrink-0 pr-2 text-sm">打开工程</span>
    </button>
  }
  return <Context.Provider value={{pending,active:selected,hasContext:!!currentId&&(!panel.hasOtherTab||panel.launcher),exit:()=>setSelected(false),send,artifact,launch:()=>setSelected(true)}}>
    {children}
    {panel.tabs.map(id=>{
      const editor=editors[id],slot=slots.get(id),host=panel.host(id)
      if(!editor||!slot||!host)return null
      return createPortal(<Suspense fallback={<p>正在打开设计稿</p>}>
        <Studio key={`${editor.id}:${editor.revision}`} initialProject={editor.project} initialRevision={editor.revision} draft={draft}
          view={slot.view} onPage={index=>{if(panel.activeId===editor.id)remember(editor.id,index)}} initialIndex={editor.index??0} editRequest={editor.editing?editor:undefined} ai={{client,workspace,session,model,images}}
          onDirty={value=>{slot.dirty=value}} close={()=>panel.close(editor.id)}
          saveCopy={async(project,thumbnail)=>{
            const id=crypto.randomUUID()
            const {summary}=await client.saveDesign(workspace,id,{sessionId:session,expectedRevision:0,project,thumbnail})
            setRefresh(v=>v+1)
            if(latest.current.editors[editor.id]===editor)mount({id,revision:summary.revision,project})
          }}
          attach={async file=>{if(!active.current||latest.current.panel.activeId!==editor.id||!latest.current.attach(file))throw Error('未能添加附件，请下载 PNG')}}
          saveProject={async(expectedRevision,project,thumbnail)=>{
            const {summary}=await client.saveDesign(workspace,editor.id,{sessionId:session,expectedRevision,project,thumbnail}).catch(e=>{
              if(e?.status===409)throw Error('工作区已有新版本。当前修改仍保留，请另存为副本。')
              throw e
            })
            setItems(prev=>[summary,...prev.filter(s=>s.id!==summary.id)]);setRefresh(v=>v+1)
            return summary.revision
          }}/>
      </Suspense>,host,id)
    })}
  </Context.Provider>
}
