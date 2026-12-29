import { useEffect, useRef, useState } from 'react'
import { render, type Design } from './render'
import { applyPages, brand, changeLibrary, editPages, loadLibrary, pageLimit, template,
  type Action, type Library, type Preset } from './collection-model'
import './collection-panel.css'

type Meta = { templateName?: string; brandName?: string }
type Props = {
  pages: Design[]; index: number; disabled: boolean; workspace: string
  select(index: number): void
  update(pages: Design[], index: number, meta?: Meta): void
  templateName: string; brandName: string
}

async function decode(src: string) {
  if (!src) return
  const image = new Image()
  image.src = src
  try { await image.decode(); return image } catch { return undefined }
}

function Thumbnail({ page }: { page: Design }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    let active = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return
      observer.disconnect()
      void Promise.all([decode(page.image), decode(page.logo)]).then(([image, logo]) => {
        if (!active) return
        const full = document.createElement('canvas')
        try {
          render(full, page, { image, logo })
          canvas.getContext('2d')?.drawImage(full, 0, 0, canvas.width, canvas.height)
        } finally { full.width = 0 }
      }).catch(() => canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height))
    })
    observer.observe(canvas)
    return () => { active = false; observer.disconnect() }
  }, [page])
  return <canvas aria-hidden ref={ref} width={144} height={Math.round(144 * page.height / page.width)}/>
}

const actions = { add: '新增', copy: '复制', previous: '前移', next: '后移', delete: '删除' }
const fields = { title: '标题', subtitle: '副标题', detail: '详情' }
type Copy = Partial<Pick<Design, keyof typeof fields>>

export function Collection({ pages, index, disabled, select, update, workspace, templateName, brandName }: Props) {
  return <Panel key={workspace} {...{ pages, index, disabled, select, update, workspace, templateName, brandName }}/>
}

function Panel({ pages, index, disabled, select, update, workspace, templateName, brandName }: Props) {
  const [checked, check] = useState<number[]>([])
  const [copy, setCopy] = useState<Copy>({})
  const page = pages[index]
  const selected = new Set(checked.filter(i => pages[i]))
  if (!selected.size) selected.add(index)
  useEffect(() => { check([]) }, [pages.length])
  if (!page) return null
  const full = pages.length >= pageLimit
  const blocked = { add: full, copy: full, previous: !index, next: index === pages.length - 1, delete: pages.length === 1 }
  function edit(action: Action) {
    const result = editPages(pages, index, action)
    if (!result) return
    check([])
    update(result.pages, result.index)
  }
  function apply(patch: Partial<Design>, meta?: Meta) {
    update(applyPages(pages, selected, patch), index, meta)
    setCopy({})
  }
  const target = checked.length ? `已选 ${selected.size} 页` : '当前页'
  return <details className="jd-collection" open>
    <summary>页面 · {index + 1} / {pages.length}</summary>
    <div className="jc-grid">
      {pages.map((p, i) => <span key={i}>
        <button type="button" disabled={disabled} aria-pressed={i === index} title={p.title || '空白页'}
          aria-label={`切换到第 ${i + 1} 页`} onClick={() => select(i)}><Thumbnail page={p}/>{i + 1}</button>
        <input type="checkbox" disabled={disabled} aria-label={`选中第 ${i + 1} 页`} checked={checked.includes(i)}
          onChange={e => check(e.target.checked ? [...checked, i] : checked.filter(n => n !== i))}/>
      </span>)}
    </div>
    <div aria-label="当前页操作">{(Object.keys(actions) as Action[]).map(action =>
      <button type="button" key={action} disabled={disabled || blocked[action]} onClick={() => edit(action)}>{actions[action]}</button>)}</div>
    {full && <small>已达 {pageLimit} 页上限</small>}
    <div><small>应用到{target}</small><button type="button" disabled={disabled}
      onClick={() => check(checked.length === pages.length ? [] : pages.map((_, i) => i))}>{checked.length === pages.length ? '取消全选' : '全选'}</button>
      {!!checked.length && checked.length < pages.length && <button type="button" disabled={disabled} onClick={() => check([])}>清除选择</button>}
    </div>
    <details><summary>替换文案</summary>
      <small>只替换勾选的字段，留空可清除。也可随模板一起应用。</small>
      {(Object.keys(fields) as (keyof Copy)[]).map(key => <label key={key}>
        <span><input type="checkbox" disabled={disabled} checked={key in copy} onChange={e => {
          const next = { ...copy }
          if (e.target.checked) next[key] = ''
          else delete next[key]
          setCopy(next)
        }}/> {fields[key]}</span>
        {key in copy && <textarea rows={2} disabled={disabled} maxLength={key === 'detail' ? 1024 : 500}
          value={copy[key]} onChange={e => setCopy({ ...copy, [key]: e.target.value })}/>}
      </label>)}
      <button type="button" disabled={disabled || !Object.keys(copy).length} onClick={() => apply(copy)}>替换{target}文案</button>
    </details>
    <Shelf {...{ workspace, disabled, page, brandName, templateName, target }} onApply={item => {
      if (item.kind === 'brand') update(applyPages(pages, selected, item.value), index, { brandName: item.name })
      else apply({ ...item.value, ...copy }, { templateName: item.name })
    }}/>
  </details>
}

type ShelfProps = Pick<Props, 'workspace' | 'disabled' | 'brandName' | 'templateName'> & {
  page: Design; target: string; onApply(item: Preset): void
}

function Shelf({ workspace, disabled, page, brandName, templateName, target, onApply }: ShelfProps) {
  const [library, setLibrary] = useState<Library>()
  const [names, setNames] = useState({ brand: '', template: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, refresh] = useState(0)
  useEffect(() => {
    let active = true
    loadLibrary(workspace).then(value => { if (active) setLibrary(value) },
      err => { if (active) setError(String(err)) })
    return () => { active = false }
  }, [workspace, reload])
  async function change(item: Preset, remove = false) {
    if (!library || busy || disabled) return
    setBusy(true)
    setError('')
    try {
      setLibrary(await changeLibrary(workspace, library, item, remove))
      if (!remove) setNames(current => ({ ...current, [item.kind]: '' }))
    } catch (err) { setError(String(err)) }
    finally { setBusy(false) }
  }
  const locked = disabled || busy || !library
  return <>
    {(['brand', 'template'] as const).map(kind => {
      const isBrand = kind === 'brand'
      const label = isBrand ? '品牌套件' : '版式模板'
      const current = isBrand ? brandName : templateName
      const name = names[kind]
      return <details key={kind}>
        <summary>{label}{current && ` · ${current}`}</summary>
        <small>{isBrand ? '取当前页底色、强调色和 Logo。无 Logo 时会移除目标页 Logo。' : '取当前页尺寸、布局、字号、位置和配色。保留目标页图片和未勾选的文案。'}</small>
        <div><input type="text" disabled={locked} aria-label={`${label}名称`} placeholder={`${label}名称`} value={name} maxLength={50}
          onChange={e => setNames({ ...names, [kind]: e.target.value })}/>
          <button type="button" disabled={locked || !name.trim()} onClick={() => void change(isBrand
            ? { kind: 'brand', name, value: brand(page) } : { kind: 'template', name, value: template(page) })}>保存当前页{label}</button>
        </div>
        {library?.items.filter(item => item.kind === kind).map(item => <div className="jc-item" key={item.name}>
          <i style={{ backgroundColor: item.value.background, borderColor: item.value.accent }}/>
          {item.kind === 'brand' && item.value.logo && <img alt="Logo" src={item.value.logo}/>}
          <b>{item.name}</b>
          <button type="button" disabled={locked} onClick={() => onApply(item)}>应用到{target}</button>
          <button type="button" disabled={locked} aria-label={`删除${label} ${item.name}`} onClick={() => void change(item, true)}>删除</button>
        </div>)}
      </details>
    })}
    {error && <div role="alert">{error}<button type="button" disabled={disabled || busy} onClick={() => {
      setLibrary(undefined); setError(''); refresh(n => n + 1)
    }}>重新加载本机库</button></div>}
  </>
}
