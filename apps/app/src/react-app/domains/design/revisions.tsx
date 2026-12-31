import {useLayoutEffect,useRef,useState} from 'react'
import type {AIContext} from './planner'
import type {Design,render} from './render'
import {askRevision,combine,editsFor,labels,localPlan,revisionPage,type AnnotationState,type Edit,type RevisionClient} from './revision-plan'
import {preview} from './revision-preview'

export type {AnnotationState} from './revision-plan'
type Props = {
  ai:AIContext; doc:Design; commit:(change:Partial<Design>)=>void; disabled:boolean
  annotation:AnnotationState; setAnnotation:React.Dispatch<React.SetStateAction<AnnotationState>>
  boxes:ReturnType<typeof render>['boxes']
}
type Option = Edit & {selected:boolean; point?:AnnotationState['notes'][number]}

export function Revisions({ai,doc,commit,disabled,annotation,setAnnotation,boxes}:Props) {
  const {notes,active} = annotation
  const [instruction,write] = useState('')
  const [options,setOptions] = useState<Option[]>([])
  const [draft,setDraft] = useState<Awaited<ReturnType<typeof preview>>>()
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [history,remember] = useState<string[]>([])
  const job = useRef<AbortController|null>(null)
  const {providerID,modelID} = ai.model
  const selected = options.filter(o => o.selected)
  const locked = disabled || busy

  function stop() {
    job.current?.abort(); job.current = null; setBusy(false)
  }
  useLayoutEffect(() => {
    setBusy(false); setOptions([]); setError('')
    return () => { job.current?.abort(); job.current = null }
  },[doc,notes,instruction,disabled,ai.workspace,ai.session,providerID,modelID])

  useLayoutEffect(() => {
    setDraft(undefined)
    const picked = options.filter(o => o.selected)
    if (!picked.length) return
    const controller = new AbortController()
    const {signal} = controller
    void preview(doc,combine(doc,picked),picked.flatMap(o => o.point ? [o.point] : []),signal)
      .then(result => { if (!signal.aborted) setDraft(result) })
      .catch(e => { if (!signal.aborted) setError(String(e)) })
    return () => controller.abort()
  },[options,doc])

  async function propose() {
    if (locked || job.current) return
    const controller = new AbortController()
    job.current = controller
    setOptions([]); setError(''); setBusy(true)
    try {
      const {changes,dark,remaining,remote} = localPlan(doc,boxes,instruction,notes)
      const aiNeeded = remote || remaining.length
      const response = aiNeeded ? await askRevision(ai.client as AIContext['client'] & Partial<RevisionClient>,ai.workspace,{
        sessionId:ai.session, model:{providerID,modelID}, instruction:remote || '请按批注修改当前页',
        notes:remaining, page:revisionPage(doc),
      },controller.signal) : {}
      if (controller.signal.aborted) return
      const edits:Option[] = editsFor(doc,{...response,...changes,positions:{...response.positions,...changes.positions}})
        .map(edit => ({...edit,selected:true}))
      for (const point of dark) edits.push({label:`批注 ${notes.indexOf(point)+1} 附近背景图变暗`,point,patch:{},selected:true})
      if (!edits.length) throw Error('没有可采纳的修改，请换一种说法或检查当前值')
      setOptions(edits)
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (job.current === controller) { job.current = null; setBusy(false) }
    }
  }
  function apply() {
    if (!draft || locked || !selected.length) return
    commit(draft.patch)
    const request = [instruction,...notes.map(n=>n.text)].filter(Boolean).join('；')
    remember(prev => [...prev.slice(-2),`你：${request} · 已采纳 ${selected.length}/${options.length} 项`])
    setOptions([]); write(''); setAnnotation({active:false,notes:[]})
  }
  return <details className="jd-ai" open>
    <summary>当前页改稿 · {notes.length} 条批注</summary>
    <button type="button" disabled={locked} aria-pressed={active} onClick={()=>setAnnotation(a=>({...a,active:!a.active}))}>{active?'结束标点':'在画布上添加批注'}</button>
    {notes.map((note,i)=><div key={i}>
      <label>{i+1} · {labels[note.target]} ({Math.round(note.x)}, {Math.round(note.y)})
        <textarea disabled={locked} rows={2} maxLength={500} value={note.text} placeholder="例如：上移 20px" onChange={e=>{
          const text = e.target.value
          setAnnotation(a=>({...a,notes:a.notes.map((n,j)=>j===i?{...n,text}:n)}))
        }}/>
      </label>
      <button type="button" disabled={locked} aria-label={`删除批注 ${i+1}`} onClick={()=>setAnnotation(a=>({...a,notes:a.notes.filter((_,j)=>j!==i)}))}>删除</button>
    </div>)}
    {notes.length>1 && <button type="button" disabled={locked} onClick={()=>setAnnotation(a=>({...a,notes:[]}))}>清空批注</button>}
    {history.map((entry,i)=><small key={i}>{entry}</small>)}
    <label>改稿要求<textarea disabled={locked} rows={2} value={instruction} maxLength={2000} placeholder="标题放大，或描述文案调整" onChange={e=>write(e.target.value)}/></label>
    <small>标题放大、标题上移 20px、标点后局部变暗（仅背景图）在本地处理。其他要求将向 {modelID || '所选模型'} 发送指令、相关批注及本页文字和布局，不上传图片，不支持重绘。</small>
    {busy ? <button type="button" onClick={stop}>正在改稿 · 取消</button> : <button type="button" disabled={disabled || (!instruction.trim() && !notes.some(n=>n.text.trim()))} onClick={propose}>生成修改预览</button>}
    {!!options.length && <>
      <b>请核对建议 · 勾选要采纳的修改</b>
      {options.map((o,i)=><label key={i}><input type="checkbox" disabled={locked} checked={o.selected} onChange={()=>{
        setError('');setOptions(options.map(item=>item===o?{...item,selected:!item.selected}:item))
      }}/>{o.label}</label>)}
      {draft && <img alt="所选修改预览" src={draft.url}/>}
      {draft?.warnings.map(w=><small role="alert" key={w}>{w}</small>)}
      <button type="button" className="jd-primary" disabled={locked || !draft} onClick={apply}>{selected.length===options.length?'全部采纳':`采纳所选 (${selected.length})`}</button>
      <button type="button" onClick={()=>{setOptions([]);setError('')}}>放弃预览</button>
    </>}
    {error && <small role="alert">{error}</small>}
  </details>
}
