import { afterEach, expect, test } from 'bun:test'
import { act, createElement, type ComponentProps } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import SourceDocument from '../src/react-app/domains/design/source-document'
import { documentXml } from '../src/react-app/domains/design/source-docx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let view: ReactTestRenderer
afterEach(async () => { await act(async () => { view?.unmount() }) })

async function mount(read: (workspace: string, path: string) => Promise<string>) {
  const changes: string[] = []
  const client = {
    listInbox: async () => ({ items: [{ path: 'a.MD' }, { path: '../secret.md' }, { path: 'a.pdf' }] }),
    listArtifacts: async () => ({ items: [{ path: 'b.txt' }] }),
    readWorkspaceFile: async (workspace: string, path: string) => ({ content: await read(workspace, path) }),
  } as unknown as ComponentProps<typeof SourceDocument>['client']
  function render(workspace: string, disabled = false) {
    return createElement(SourceDocument, { client, workspace, disabled, onChange: text => changes.push(text) })
  }
  await act(async () => { view = create(render('one')) })
  const change = (tag: 'input' | 'select' | 'textarea', value: string) => act(async () => {
    view.root.findByType(tag).props.onChange({ target: { value } })
  })
  return {
    changes, change,
    switchTo: (id: string, disabled = false) => act(async () => { view.update(render(id, disabled)) }),
    load: async (path: string) => {
      await change('input', path)
      await act(async () => { view.root.findAllByType('button')[0].props.onClick() })
    },
  }
}

test('only reads the chosen document, normalizes and bounds preview and edits', async () => {
  const reads: string[] = []
  const ui = await mount(async (_, path) => { reads.push(path); return '\uFEFF# 标题\r\n' + '字'.repeat(12000) })
  const options = view.root.findAllByType('option').map(item => item.props.value)
  expect(options).toEqual(['', '.opencode/jugglework/inbox/a.MD', '.opencode/jugglework/outbox/b.txt'])
  expect(reads).toEqual([])
  await ui.change('select', options[1])
  expect(reads).toEqual([options[1]])
  expect(ui.changes.at(-1)).toBe('# 标题\n' + '字'.repeat(11995))
  expect(view.root.findByType('textarea').props.value).toBe(ui.changes.at(-1))
  await ui.change('textarea', 'a'.repeat(11999) + '😀')
  expect(ui.changes.at(-1)).toBe('a'.repeat(11999))
  await ui.switchTo('two')
  expect(ui.changes.at(-1)).toBe('')
  expect(view.root.findByType('input').props.value).toBe('')
})

test('rejects unsafe paths and clears previous text on failed reads', async () => {
  const paths: string[] = []
  const ui = await mount(async (_, path) => { paths.push(path); throw Error('private') })
  for (const path of ['../x.txt', 'd/../x.md', '/x.md', 'C:\\x.md', 'external-files/x.txt', 'file.pdf']) await ui.load(path)
  await ui.change('textarea', '旧内容')
  await ui.load('docs/简介.txt')
  expect(paths).toEqual(['docs/简介.txt'])
  expect(ui.changes.at(-1)).toBe('')
  expect(view.root.findByProps({ role: 'status' }).children.join('')).toContain('读取失败')
})

test('late reads cannot overwrite a new selection, another workspace or disabled state', async () => {
  const pending: Array<(value: string) => void> = []
  const ui = await mount(() => new Promise(resolve => pending.push(resolve)))
  await ui.load('a.md')
  await ui.load('b.txt')
  await act(async () => { pending[1]('当前'); pending[0]('过期') })
  expect(ui.changes.at(-1)).toBe('当前')
  await ui.load('c.txt')
  await ui.switchTo('two')
  await act(async () => { pending[2]('过期') })
  await ui.load('d.txt')
  await ui.switchTo('two', true)
  await act(async () => { pending[3]('过期') })
  expect(ui.changes).not.toContain('过期')
  expect(view.root.findByType('textarea').props.disabled).toBe(true)
})

test('DOCX reads deflated main part and rejects understated output size', async () => {
  const xml = '<w:document><w:t>设计</w:t></w:document>'
  const bytes = new TextEncoder().encode(xml)
  const packed = Bun.deflateSync(bytes)
  const name = new TextEncoder().encode('word/document.xml')
  const dir = 30 + name.length + packed.length, end = dir + 46 + name.length
  const buffer = new ArrayBuffer(end + 22), view = new DataView(buffer)
  const put = (at: number, n: number) => view.setUint32(at, n, true)
  put(0, 0x04034b50); put(8, 8); put(26, name.length)
  new Uint8Array(buffer, 30).set(name)
  new Uint8Array(buffer, 30 + name.length).set(packed)
  put(dir, 0x02014b50); put(dir + 10, 8); put(dir + 20, packed.length)
  put(dir + 24, bytes.length); put(dir + 28, name.length)
  new Uint8Array(buffer, dir + 46).set(name)
  put(end, 0x06054b50); put(end + 10, 1); put(end + 16, dir)
  expect(await documentXml(buffer)).toBe(xml)
  put(dir + 24, 1)
  await expect(documentXml(buffer)).rejects.toThrow()
})
