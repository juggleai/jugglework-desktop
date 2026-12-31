import { useEffect, useRef, useState } from 'react'
import type { JuggleWorkServerClient } from '../../../app/lib/jugglework-server'
import SourceDocument from './source-document'
import { fitPlan, type Plan, type PlanRequest } from './layout'
import { render, type Design } from './render'
import { generateVisual } from './visual'

export type AIContext = {
  client:JuggleWorkServerClient; workspace:string; session:string; model:PlanRequest['model']
  images:(PlanRequest['model'] & {modelName:string})[]
}
type Props = {ai:AIContext; draft:string; doc:Design; assets:Parameters<typeof render>[2]; commit:(doc:Design)=>void; disabled:boolean}

async function compress(file:File) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 8*1024*1024) throw Error('请选择 8 MB 以内的 PNG、JPEG 或 WebP')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1280/Math.max(bitmap.width,bitmap.height))
    canvas.width = Math.max(1,Math.round(scale*bitmap.width))
    canvas.height = Math.max(1,Math.round(scale*bitmap.height))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'; ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
    const result = canvas.toDataURL('image/jpeg',0.8)
    if (result.length > 2*1024*1024) throw Error('参考图过大，请缩小后重试')
    return result
  } finally { bitmap.close() }
}

const keyOf = (model:PlanRequest['model']) => JSON.stringify([model.providerID,model.modelID])
export function Planner({ai,draft,doc,assets,commit,disabled,chatPlan}:Props & {chatPlan?:{brief:string;plan:Plan}}) {
  const [brief,setBrief] = useState(draft.slice(0,8192))
  const [documentText,setText] = useState('')
  const [reference,setReference] = useState('')
  const [plan,setPlan] = useState<Plan>()
  const [image,setImage] = useState('')
  const [modelKey,select] = useState('')
  const [status,setStatus] = useState('')
  const [error,setError] = useState('')
  const job = useRef<AbortController | null>(null)
  const base = useRef(doc)
  const model = modelKey ? ai.images.find(m => keyOf(m) === modelKey) : ai.images[0]
  const locked = !!status || disabled
  useEffect(() => () => job.current?.abort(), [])
  useEffect(()=>{
    if(!chatPlan)return
    job.current?.abort();setPlan(chatPlan.plan);setBrief(chatPlan.brief);setImage('');setError('')
    base.current=doc
  },[chatPlan])
  function reset() { setPlan(undefined); setImage(''); setError('') }
  async function run(label:string, task:(signal:AbortSignal)=>Promise<void>) {
    if (job.current) return
    const controller = new AbortController()
    job.current = controller; setStatus(label); setError('')
    try { await task(controller.signal) } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '生成失败')
    } finally {
      if (job.current === controller) { job.current = null; setStatus('') }
    }
  }
  function propose() {
    void run('正在规划设计',async signal => {
      const {providerID,modelID} = ai.model
      const {plan:next} = await ai.client.planDesign(ai.workspace,{
        sessionId:ai.session, model:{providerID,modelID}, brief, documentText, reference,
        format:doc.width === doc.height ? 'square' : doc.width > doc.height ? 'landscape' : 'portrait',
      },signal)
      signal.throwIfAborted(); base.current = doc; setPlan(next); setImage('')
    })
  }
  function generate() {
    if (!model || !plan) return
    void run('正在生成主视觉',async signal => {
      const url = await generateVisual(ai.client,ai.workspace,ai.session,model,plan.visualPrompt,`${doc.width}x${doc.height}`,signal)
      const img = new Image(); img.src = url; await img.decode()
      if (img.naturalWidth * img.naturalHeight > 25000000) throw Error('主视觉分辨率过大')
      signal.throwIfAborted(); setImage(url)
    })
  }
  function apply(backgroundOnly:boolean) {
    if (!plan) return
    if (!backgroundOnly && doc !== base.current && !window.confirm('画布已有修改，仍要替换文案并重新排版吗？')) return
    try {
      const canvas = document.createElement('canvas')
      const next = backgroundOnly ? doc : fitPlan(doc,plan,d => render(canvas,d,assets))
      commit({...next,image:image || doc.image}); setError('')
    } catch (e) { setError(String(e)) }
  }
  return <details className="jd-ai" open>
    <summary>AI 设计</summary>
    <label>设计需求<textarea rows={3} disabled={locked} maxLength={8192} value={brief} placeholder="例如：为夜航设计节做一张蓝色海报" onChange={e => {reset();setBrief(e.target.value)}}/></label>
    <label>风格参考图（可选）<input disabled={locked} type="file" accept="image/jpeg,image/png,image/webp" onChange={e => {
      const file = e.target.files?.[0]; e.target.value = ''
      if (file) { reset();setReference('');void run('正在处理图片',async signal => {
        const url = await compress(file); signal.throwIfAborted();setReference(url)
      }) }
    }}/></label>
    {reference && <div><img src={reference} width={70} alt="风格参考"/><button type="button" disabled={locked} onClick={() => {reset();setReference('')}}>移除参考</button></div>}
    <details><summary>工作区文档{documentText && ` · ${documentText.length} 字符`}</summary>
      <SourceDocument client={ai.client} workspace={ai.workspace} disabled={locked} onChange={value => {reset();setText(value)}}/>
    </details>
    <small>将需求、所选图片及文档正文发送至 {ai.model.modelID || '未选择模型'}。参考图需视觉模型。</small>
    <button type="button" className="jd-primary" disabled={locked || !ai.model.modelID || !(brief.trim() || documentText.trim() || reference)} onClick={propose}>生成设计方案</button>
    {plan && <>
      <b>核对方案 · {plan.layout === 'center' ? '居中' : '左对齐'} · {plan.titleSize}px</b>
      {(['title','subtitle','detail','visualPrompt'] as const).map((key,i) => <label key={key}>{['标题','副标题','详情（请核对日期与价格）','主视觉描述（仅此项发送给图片模型）'][i]}
        <textarea rows={key === 'visualPrompt' ? 4 : 2} value={plan[key]} disabled={locked} maxLength={[128,256,1024,4096][i]} onChange={e => {
          if (key === 'visualPrompt') setImage('')
          setPlan({...plan,[key]:e.target.value})
        }}/></label>)}
      {model || ai.images.length ? <>
        <select aria-label="主视觉模型" disabled={locked} value={model ? keyOf(model) : ''} onChange={e => select(e.target.value)}>
          {!model && <option value="">重新选择图片模型</option>}
          {ai.images.map(m => <option key={keyOf(m)} value={keyOf(m)}>{m.modelName} · {m.providerID}</option>)}
        </select>
        <button type="button" disabled={locked || !model || !plan.visualPrompt.trim()} onClick={generate}>生成主视觉 · 1 次生图，可能收费</button>
      </> : <small>暂无图片模型，可用现有背景排版。</small>}
      {image && <><img alt="候选主视觉" src={image}/><button type="button" disabled={locked} onClick={() => apply(true)}>只换背景，保留手动修改</button></>}
      <button type="button" className="jd-primary" disabled={locked || !plan.title.trim()} onClick={() => apply(false)}>{image ? '应用主视觉并自动排版' : '沿用当前背景并自动排版'}</button>
    </>}
    {status && <button type="button" onClick={() => {job.current?.abort();job.current=null;setStatus('');setError('已停止等待，已提交的请求仍可能计费')}}>{status} · 停止等待</button>}
    {error && <small role="alert">{error}</small>}
  </details>
}
