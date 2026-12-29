import { useEffect, useMemo, useRef, useState } from 'react'
import { copies, fields, match, readImages, readTable, type Table } from './batch-data'
import { drawPage } from './batch-render'
import type { Design } from './render'

export { exportPages } from './batch-render'

type Props = { doc: Design; disabled: boolean; append: (pages: Design[]) => void }
const message = (error: unknown) => error instanceof Error ? error.message : '批量处理失败'

export function Batch({ doc, disabled, append, separate }: Props & {separate?:boolean}) {
  const [table, setTable] = useState<Table>()
  const [mapping, setMapping] = useState(() => match([]))
  const [images, setImages] = useState(new Map<string, string>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sample, setSample] = useState(0)
  const preview = useRef<HTMLCanvasElement>(null)
  const batch = useMemo(() => table && copies(doc, table, mapping, images), [doc, table, mapping, images])
  const [check, setCheck] = useState<{ batch: typeof batch; warnings: string[]; errors: string[] }>()
  const result = check?.batch === batch ? check : undefined
  const index = batch?.pages[sample] ? sample : 0

  useEffect(() => {
    if (!batch?.pages.length) return
    let active = true
    const canvas = document.createElement('canvas')
    async function inspect(data: NonNullable<typeof batch>) {
      const warnings: string[] = [], errors: string[] = []
      for (const [i, page] of data.pages.entries()) {
        if (!active) return
        const prefix = `第 ${data.lines[i]} 行：`
        try {
          const issues = await drawPage(canvas, page)
          if (issues.length) warnings.push(prefix + issues.join('、'))
        } catch (e) { errors.push(prefix + message(e)) }
        if (i % 5 === 4) await new Promise(resolve => setTimeout(resolve, 0))
      }
      if (active) setCheck({ batch: data, warnings, errors })
    }
    void inspect(batch).finally(() => { canvas.width = canvas.height = 0 })
    return () => { active = false }
  }, [batch])

  useEffect(() => {
    const target = preview.current, page = batch?.pages[index]
    if (!target || !page) return
    const canvas = document.createElement('canvas')
    let active = true
    target.width = 0
    void drawPage(canvas, page).then(() => {
      if (!active) return
      target.width = canvas.width
      target.height = canvas.height
      target.getContext('2d')?.drawImage(canvas, 0, 0)
    }, () => { /* inspect reports failures with row numbers */ })
    return () => { active = false }
  }, [batch, index])

  async function select(input: HTMLInputElement) {
    const files = Array.from(input.files ?? [])
    if (!files.length) return
    input.value = ''
    setBusy(true); setError(''); setSample(0)
    try {
      if (input.multiple) {
        setImages(new Map())
        setImages(await readImages(files))
      } else {
        setTable(undefined)
        const next = await readTable(files[0])
        setMapping(match(next.headers)); setTable(next)
      }
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }

  return <details open>
    <summary>批量生成副本</summary>
    <fieldset disabled={disabled || busy} style={{ minWidth: 0 }}>
      <label>首表含表头，最多 100 行数据<input type="file" accept=".xlsx,.csv" onChange={e => void select(e.currentTarget)} /></label>
      <label>本地背景图片（已选 {images.size} 张）<input type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={e => void select(e.currentTarget)} /></label>
      {error && <p role="alert">{error}</p>}
      {table && batch && <>
        {(Object.keys(fields) as (keyof typeof fields)[]).map(key => <label key={key}>{fields[key]}
          <select value={mapping[key]} onChange={e => setMapping({ ...mapping, [key]: Number(e.target.value) })}>
            <option value={-1}>沿用当前页</option>
            {table.headers.map((h, i) => <option key={i} value={i}>{i + 1} · {h}</option>)}
          </select>
        </label>)}
        {!!batch.pages.length && <>
          <label>样例预览<select value={index} onChange={e => setSample(Number(e.target.value))}>
            {batch.lines.map((line, i) => <option key={line} value={i}>第 {line} 行 · {batch.pages[i].title.slice(0, 24)}</option>)}
          </select></label>
          <canvas ref={preview} style={{ width: '100%', height: 'auto', pointerEvents: 'none' }} />
          {!result && <p>正在检查所有页面…</p>}
        </>}
        <div aria-live="polite" style={{ maxHeight: 160, overflow: 'auto' }}>
          {[...batch.errors, ...result?.errors ?? [], ...result?.warnings ?? []].map(text => <p key={text}>{text}</p>)}
        </div>
        <button type="button" className="jd-primary" disabled={!result || !!result.errors.length || !!batch.errors.length}
          onClick={() => append(batch.pages)}>{separate?'另存':'追加'} {batch.pages.length} 个可编辑副本</button>
      </>}
    </fieldset>
  </details>
}
