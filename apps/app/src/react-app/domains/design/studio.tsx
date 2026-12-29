import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { render, type Design } from './render'
import './studio.css'
import { Planner, type AIContext } from './planner'
import { Collection } from './collection'
import { Batch, exportPages } from './batch'
import { Revisions, type AnnotationState } from './revisions'
import { pack, unpack, type Book, type DesignProject } from './project'
import type { Plan } from './layout'

type Props = {
  view:React.MutableRefObject<{index:number;revision:number;page:Design}|null>
  initialIndex:number
  onPage(index:number):void
  editRequest?:object
  draft: string
  close(): void
  attach(file: File): Promise<void>
  initialProject?: DesignProject
  initialRevision: number
  saveProject: (expectedRevision: number, project: DesignProject, thumbnail: string) => Promise<number>
  onDirty: (dirty: boolean) => void
}
type Layer = keyof Design['positions']
const fields = { title: '主标题', subtitle: '副标题', detail: '活动详情' }
const initial: Design = {
  title: '夜航设计节', subtitle: 'NIGHT BY THE RIVER', detail: '', layout: 'left',
  width: 1024, height: 1536, accent: '#ffaf63', background: '#132343',
  positions: {}, image: '', logo: '', titleSize: 90,
}

async function decode(src: string) {
  if (!src) return undefined
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(src)) throw Error('图片格式不支持')
  const asset = new Image()
  asset.src = src
  await asset.decode()
  if (asset.naturalWidth * asset.naturalHeight > 25000000) throw Error('请使用 2500 万像素以内的图片')
  return asset
}

function readImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) return reject(Error('单张图片不能超过 8 MB'))
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

function thumbnail(source: HTMLCanvasElement) {
  const preview = document.createElement('canvas')
  const scale = 240 / Math.max(source.width, source.height)
  preview.width = Math.round(source.width * scale)
  preview.height = Math.round(source.height * scale)
  const ctx = preview.getContext('2d')
  if (!ctx) throw Error('缩略图生成失败')
  ctx.drawImage(source, 0, 0, preview.width, preview.height)
  return preview.toDataURL('image/jpeg', 0.8)
}

export default function Studio({ view, initialIndex, onPage, editRequest, ai, draft, close, attach, initialProject = initial, initialRevision, saveProject, onDirty, saveCopy }: Props & { ai:AIContext; saveCopy(project:DesignProject,thumbnail:string):Promise<void> }) {
  const [editing,setEditing]=useState(false)
  const [chatPlan,setChatPlan]=useState<{plan:Plan;brief:string}|undefined>(()=>{
    const prompt=(initialProject as DesignProject).visualPrompt
    const page=unpack(initialProject).pages[initialIndex]
    return prompt&&page?{plan:{...page,visualPrompt:prompt},brief:''}:undefined
  })
  const canvas = useRef<HTMLCanvasElement>(null)
  const [book,setBook] = useState(() => ({...unpack(initialProject),index:initialIndex}))
  const {pages,index} = book
  useEffect(()=>{onPage(index)},[index])
  useEffect(()=>{
    if(!editRequest)return
    setEditing(true)
    if(index!==initialIndex&&pages[initialIndex])switchBook({...book,index:initialIndex})
  },[editRequest])
  const doc = pages[index]!
  const [saved, setSaved] = useState(pages)
  const [annotation,setAnnotation] = useState<AnnotationState>({active:false,notes:[]})
  const [tab,setTab] = useState('设计')
  const [separate,setSeparate] = useState(false)
  const [epoch,resetPage] = useState(0)
  const [revision, setRevision] = useState(initialRevision)
  const [past, history] = useState<Book[]>([])
  const [future, redo] = useState<Book[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [assets, setAssets] = useState<Parameters<typeof render>[2]>({})
  const [result, setResult] = useState<ReturnType<typeof render>>({ boxes: {}, warnings: [] })
  const drag = useRef<{ key: Layer; start: Design; dx: number; dy: number; pointer: number } | null>(null)
  const dirty = pages !== saved
  const exit = () => { if (!busy && (!dirty || window.confirm('放弃未保存的修改？'))) close() }

  useLayoutEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  useEffect(() => {
    let active = true
    setAssets({})
    Promise.all([decode(doc.image), decode(doc.logo)]).then(([image, logo]) => {
      if (active) setAssets({ image, logo })
    }).catch(e => { if (active) setError(String(e)) })
    return () => { active = false }
  }, [doc.image, doc.logo])

  useLayoutEffect(() => {
    setResult(render(canvas.current!, doc, {
      image: assets.image?.src === doc.image ? assets.image : undefined,
      logo: assets.logo?.src === doc.logo ? assets.logo : undefined,
    }))
  }, [doc, assets])

  function pageBook(page:Design) {
    return {...book,pages:pages.map((p,i) => i === index ? page : p)}
  }
  function switchBook(next:Book) {
    setChatPlan(undefined)
    setBook(next); resetPage(n=>n+1); setAnnotation({active:false,notes:[]});setError('')
  }
  function update(next:Design[], selected:number, meta?:{templateName?:string;brandName?:string}) {
    if (next.length > 100) { setError('项目最多 100 页，请减少导入行数'); return }
    history(entries => [...entries.slice(-29), book]); redo([])
    switchBook({...book,...meta,pages:next,index:selected})
  }
  function commit(change: Partial<Design>, before?:Design) {
    history(entries => [...entries.slice(-29), before ? pageBook(before) : book]); redo([])
    setBook(pageBook({...doc,...change})); setError('')
  }

  async function run(action: () => Promise<void>) {
    setBusy(true); setError('')
    try { await action() } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  async function cover() {
    if (!index) return thumbnail(canvas.current!)
    const first = pages[0]!
    const source = document.createElement('canvas')
    render(source,first,{image:await decode(first.image),logo:await decode(first.logo)})
    return thumbnail(source)
  }
  async function save() {
    if (dirty || !revision) {
      const next = await saveProject(revision, pack(book), await cover())
      setSaved(pages); setRevision(next)
    }
  }

  async function output(toChat: boolean) {
    await save()
    const source = canvas.current
    if (!source) return
    const blob = await new Promise<Blob>((resolve, reject) => source.toBlob(b => b ? resolve(b) : reject(Error('导出失败'))))
    if (!canvas.current) return
    const file = new File([blob], `JuggleDesign-${Date.now()}.png`, { type: 'image/png' })
    if (toChat) { await attach(file); if (canvas.current) close(); return }
    const link = document.createElement('a')
    link.download = file.name; link.href = URL.createObjectURL(file); link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }

  function point(event: React.PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - rect.left) * doc.width / rect.width, y: (event.clientY - rect.top) * doc.height / rect.height }
  }
  const pending = busy || (!!doc.image && assets.image?.src !== doc.image) || (!!doc.logo && assets.logo?.src !== doc.logo)
  const invalid = pending || !!result.warnings.length
  useLayoutEffect(()=>{
    view.current=pending?null:{index,revision,page:doc}
    return ()=>{view.current=null}
  },[view,pending,index,revision,doc])
  useEffect(()=>{
    if(!dirty||pending||error||drag.current)return
    const timer=setTimeout(()=>void run(save),650)
    return ()=>clearTimeout(timer)
  },[dirty,pending,error,book,revision])
  return <aside className="jd-studio" aria-label="JuggleDesign 图文工作台"
    onPaste={e => e.stopPropagation()} onKeyDown={e => {
      e.stopPropagation()
      if (e.key === 'Escape' && !e.nativeEvent.isComposing && !e.repeat) exit()
    }}>
    <header><strong>设计预览</strong><small>{busy ? '处理中' : dirty || !revision ? '未保存' : `已保存 · v${revision}`}</small>
      <button type="button" aria-pressed={editing} onClick={()=>setEditing(!editing)}>{editing?'收起编辑':'编辑'}</button>
      <button type="button" disabled={busy || !past.length} onClick={() => { redo([book,...future]); switchBook(past[past.length-1]!); history(past.slice(0,-1)) }}>撤销</button>
      <button type="button" disabled={busy || !future.length} onClick={() => { history([...past,book]); switchBook(future[0]!); redo(future.slice(1)) }}>重做</button>
      <button type="button" disabled={pending} onClick={() => run(save)}>保存</button>
      {revision > 0 && <button type="button" disabled={pending} onClick={() => run(async () => saveCopy(pack(book),await cover()))}>另存副本</button>}
      {pages.length > 1 && <button type="button" disabled={pending} onClick={() => run(async () => { await save(); await exportPages(pages) })}>全部 ZIP</button>}
      <button type="button" disabled={invalid} onClick={() => run(() => output(true))}>添加到会话</button>
      <button type="button" className="jd-primary" disabled={invalid} onClick={() => run(() => output(false))}>下载 PNG</button>
      <button type="button" disabled={busy} onClick={exit} aria-label="关闭">✕</button>
    </header>
    {editing && <nav className="jd-tabs" aria-label="设计工具">{['设计','改稿','页面与品牌','批量'].map(t => <button key={t} type="button" aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}</button>)}<small>{index+1} / {pages.length} 页</small></nav>}
    {!editing && pages.length>1 && <nav className="jd-tabs"><button type="button" disabled={!index||busy} onClick={()=>switchBook({...book,index:index-1})}>上一页</button>{index+1} / {pages.length}<button type="button" disabled={index===pages.length-1||busy} onClick={()=>switchBook({...book,index:index+1})}>下一页</button></nav>}
    <div className={editing?'jd-body':'jd-body jd-preview'}><section><div className="jd-sheet" style={{aspectRatio:`${doc.width}/${doc.height}`,width:`min(100%, ${100*doc.width/doc.height}cqh)`}}><canvas ref={canvas} tabIndex={0} aria-label="设计预览，可拖动文字和 Logo"
      onPointerDown={e => {
        if (!editing || busy || drag.current) return
        const { x,y } = point(e)
        if (tab === '改稿' && annotation.active) {
          const target = (Object.keys(result.boxes).reverse() as Layer[]).find(key => {
            const b=result.boxes[key]!
            return x>=b.x && y>=b.y && x<=b.x+b.width && y<=b.y+b.height
          }) ?? 'background'
          if(annotation.notes.length>=12) {setError('一次最多添加 12 条批注');return}
          setAnnotation(a=>({...a,notes:[...a.notes,{target,x:Math.round(x),y:Math.round(y),text:''}]}));return
        }
        for (const key of Object.keys(result.boxes).reverse() as Layer[]) {
          const box = result.boxes[key]!
          if (x < box.x || y < box.y || x > box.x + box.width || y > box.y + box.height) continue
          drag.current = { key, start: doc, dx:x-box.x, dy:y-box.y, pointer:e.pointerId }
          e.currentTarget.setPointerCapture(e.pointerId); break
        }
      }} onPointerMove={e => {
        const d = drag.current
        if (!d || e.pointerId !== d.pointer) return
        const box = result.boxes[d.key]!, p = point(e)
        const x = Math.max(0,Math.min(doc.width-box.width, Math.round(p.x-d.dx)))
        const y = Math.max(0,Math.min(doc.height-box.height, Math.round(p.y-d.dy)))
        setBook(pageBook({ ...doc, positions: { ...doc.positions, [d.key]:{x,y} } }))
      }} onLostPointerCapture={e => {
        const d = drag.current
        if (d && e.pointerId === d.pointer) { if (d.start !== doc) commit({}, d.start); drag.current = null }
      }}/>{tab==='改稿' && annotation.notes.map((n,i)=><span key={i} style={{left:`${100*n.x/doc.width}%`,top:`${100*n.y/doc.height}%`}}>{i+1}</span>)}</div></section>
      <fieldset disabled={busy} hidden={tab!=='改稿'}>
        <Revisions key={epoch} ai={ai} doc={doc} commit={commit} disabled={pending} annotation={annotation} setAnnotation={setAnnotation} boxes={result.boxes}/>
      </fieldset>
      <fieldset disabled={busy} hidden={tab!=='页面与品牌'}>
        {tab==='页面与品牌' && <Collection pages={pages} index={index} disabled={pending} select={i=>switchBook({...book,index:i})} update={update} workspace={ai.workspace} templateName={book.templateName??''} brandName={book.brandName??''}/>}
      </fieldset>
      <fieldset disabled={busy} hidden={tab!=='批量'}>
        <label><input type="checkbox" checked={separate} onChange={e=>setSeparate(e.target.checked)}/>仅将生成页另存为新项目（先保存原稿）</label>
        <small>{separate?'最多生成 100 页':`当前项目还可追加 ${100-pages.length} 页`} · 保存请求上限 24 MiB</small>
        <Batch doc={doc} disabled={pending} separate={separate} append={rows=>{
          if (separate) {
            void run(async()=>{
              const first = rows[0]!
              const source = document.createElement('canvas')
              render(source, first, {image:await decode(first.image),logo:await decode(first.logo)})
              await save()
              await saveCopy(pack({...book,pages:rows,index:0}),thumbnail(source))
            }); return
          }
          update([...pages,...rows],pages.length)
          if (pages.length+rows.length<=100) setTab('页面与品牌')
        }}/>
      </fieldset>
      <fieldset disabled={busy} hidden={tab!=='设计'}>
        <Planner key={epoch} chatPlan={chatPlan} ai={ai} draft={draft} doc={doc} assets={assets} commit={commit} disabled={pending}/>
        <b>内容与排版</b>
        {draft && <button type="button" onClick={() => {
          const [title, subtitle, ...detail] = draft.split('\n')
          commit({ title: title ?? '', subtitle: subtitle ?? '', detail: detail.join('\n') })
        }}>按行导入会话输入框文字</button>}
        {(Object.keys(fields) as (keyof typeof fields)[]).map(key => <label key={key}>{fields[key]}
          <textarea rows={2} maxLength={key === 'detail' ? 1024 : 500} value={doc[key]} onChange={e => commit({ [key]:e.target.value })}/></label>)}
        <label>标题字号 · {doc.titleSize}<input type="range" min="42" max="152" value={doc.titleSize} onChange={e => commit({titleSize:+e.target.value})}/></label>
        <div>{(['left','center'] as const).map(layout => <button type="button" key={layout} aria-pressed={doc.layout === layout}
          onClick={() => commit({ layout, positions:{} })}>{layout === 'left' ? 'A 左对齐' : 'B 居中'}</button>)}</div>
        <select aria-label="画布尺寸" value={`${doc.width}x${doc.height}`} onChange={e => {
          const [w,h] = e.target.value.split('x'); commit({width:Number(w),height:Number(h),positions:{}})
        }}><option value="1024x1536">竖版 1024 × 1536</option><option value="1024x1024">方形 1024 × 1024</option><option value="1536x1024">横版 1536 × 1024</option></select>
        <small>拖动文字或 Logo 调整位置。切换版式或尺寸会重置位置。</small>
        <div>{(['background','accent'] as const).map(key => <label key={key}>{key === 'accent' ? '强调色' : '底色'}<input type="color" value={doc[key]} onChange={e => commit({ [key]:e.target.value })}/></label>)}</div>
        {(['image','logo'] as const).map(key => <div key={key}><label>{key === 'image' ? '背景图片' : 'Logo'}
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ''
            if (file) void run(async () => { const src = await readImage(file); await decode(src); commit({ [key]:src }) })
          }}/></label>{doc[key] && <button type="button" onClick={() => commit({ [key]:'' })}>移除</button>}</div>)}
      </fieldset>
    </div>
    {(error || result.warnings.length > 0) && <footer role="alert">{error || result.warnings.join('；')}</footer>}
  </aside>
}
