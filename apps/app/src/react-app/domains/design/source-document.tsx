import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JuggleWorkServerClient } from '../../../app/lib/jugglework-server'
import { docxText, maxDocxBytes } from './source-docx'

type Props = {
  client: JuggleWorkServerClient
  workspace: string
  onChange: (text: string) => void
  disabled: boolean
}

const limit = 12000
function supported(path: string) {
  return /\.(txt|md|markdown|docx)$/i.test(path) && !/[:\\\u0000-\u001f]|^(workspaces?|external-files)\//i.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..')
}

export default function SourceDocument({ client, workspace, onChange, disabled }: Props) {
  const [paths, setPaths] = useState<string[]>([])
  const [path, setPath] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const request = useRef(0)
  const notify = useRef(onChange)
  const locked = disabled || !workspace
  useLayoutEffect(() => { notify.current = onChange }, [onChange])

  useLayoutEffect(() => {
    setPaths([])
    setPath('')
    setText('')
    setNotice('')
    setBusy(false)
    notify.current('')
    return () => { request.current++ }
  }, [client, workspace])

  useLayoutEffect(() => {
    if (locked) {
      request.current++
      setBusy(false)
    }
  }, [locked])

  useEffect(() => {
    if (locked) return
    let active = true
    // Both listings are relative to their respective workspace subdirectories.
    async function list(folder: 'inbox' | 'outbox') {
      const { items } = await (folder === 'inbox' ? client.listInbox(workspace) : client.listArtifacts(workspace))
      return items.flatMap(({ path }) => path && supported(path) ? [`.opencode/jugglework/${folder}/${path}`] : [])
    }
    void Promise.allSettled([list('inbox'), list('outbox')]).then(results => {
      if (active) setPaths(results.flatMap(result => result.status === 'fulfilled' ? result.value : []))
    })
    return () => { active = false }
  }, [client, workspace, locked])

  function publish(raw: string) {
    const value = raw.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
    setNotice(raw.length > limit ? '已截取前 12000 字符' : '')
    setText(value)
    notify.current(value)
  }

  function reset(next: string) {
    request.current++
    setPath(next)
    setBusy(false)
    publish('')
  }

  async function load(next: string) {
    if (locked) return
    reset(next)
    if (!next) return
    if (!supported(next)) return setNotice('请输入工作区内 TXT、MD 或 DOCX 文件的相对路径')
    const id = request.current
    setBusy(true)
    let raw: string
    try {
      if (/\.docx$/i.test(next)) {
        const stat = await client.statWorkspaceFile(workspace, next)
        if (id !== request.current) return
        if (stat.kind !== 'file' || stat.size == null || stat.size > maxDocxBytes) throw Error()
        const { data } = await client.downloadWorkspaceFile(workspace, next)
        if (id !== request.current) return
        raw = await docxText(data)
      } else {
        raw = (await client.readWorkspaceFile(workspace, next)).content
        if (raw.includes('\0')) throw Error()
      }
    } catch {
      if (id === request.current) setNotice('读取失败，请检查路径、格式和大小（最多 5 MB）')
      return
    } finally {
      if (id === request.current) setBusy(false)
    }
    if (id !== request.current) return
    publish(raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'))
    if (!raw.trim()) setNotice('文档没有可提取的文字')
  }

  return <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 6 }}>
    <label>参考文档（可选）
      <select disabled={locked} value={paths.includes(path) ? path : ''} onChange={e => void load(e.target.value)}>
        <option value="">选择收件箱或产物中的文档</option>
        {paths.map(item => <option key={item} value={item}>{item.replace('.opencode/jugglework/', '')}</option>)}
      </select>
    </label>
    <input aria-label="工作区相对路径" placeholder="或输入相对路径，如 docs/简介.md" value={path} disabled={locked}
      style={{ minWidth: 0, padding: 6, border: '1px solid #ddd', borderRadius: 6 }}
      onChange={e => reset(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void load(path.trim()) }
      }}/>
    <div>
      <button type="button" disabled={locked || busy || !path.trim()} onClick={() => void load(path.trim())}>提取文本</button>
      <button type="button" disabled={locked || (!path && !text)} onClick={() => reset('')}>清空</button>
    </div>
    <small role="status">{busy ? '正在读取…' : notice || 'TXT、MD、DOCX 正文 · 编辑不会改动原文件'}</small>
    <label>预览与编辑（{text.length}/{limit}）
      <textarea rows={5} disabled={locked || busy} maxLength={limit} value={text} onChange={e => publish(e.target.value)}/>
    </label>
  </div>
}
