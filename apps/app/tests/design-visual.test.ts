import { expect, mock, test } from 'bun:test'
import type { JuggleWorkExtensionActionCall, JuggleWorkServerClient } from '../src/app/lib/jugglework-server'
import { generateVisual } from '../src/react-app/domains/design/visual'

const model = { providerID: 'configured', modelID: 'painter' }
const png = [137, 80, 78, 71, 13, 10, 26, 10]

function fixture(header = png, mimeType = 'image/png', length = header.length) {
  const data = new Uint8Array(length)
  data.set(header)
  const artifact = { path: `artifacts/background.${mimeType.split('/')[1]}`, mimeType, bytes: length }
  const models = [{ ref: model }]
  const callExtensionAction = mock(async ({ action }: JuggleWorkExtensionActionCall) => ({
    ok: true, result: action === 'image_models_list' ? { models } : { artifact },
  }))
  const downloadWorkspaceFile = mock(async () => ({ data: data.buffer, contentType: 'application/octet-stream' }))
  const client = { callExtensionAction, downloadWorkspaceFile } as unknown as JuggleWorkServerClient
  const controller = new AbortController()
  const run = (size = '1024x1536') => generateVisual(client, 'ws', 'session', model, '雪山日出', size, controller.signal)
  return { run, controller, models, artifact, callExtensionAction, downloadWorkspaceFile }
}

test('先查可用模型，再按指定模型和尺寸仅请求一次无字底图', async () => {
  const f = fixture()
  expect(await f.run()).toBe('data:image/png;base64,iVBORw0KGgo=')
  const calls = f.callExtensionAction.mock.calls.map(([call]) => call)
  expect(calls.map(c => c.action)).toEqual(['image_models_list', 'image_generate'])
  for (const call of calls) {
    expect(call.extensionId).toBe('openai-image-generation')
    expect(call.context).toMatchObject({ workspaceId: 'ws', sessionId: 'session' })
    expect(call.args?.mode).toBe('text-to-image')
  }
  expect(calls[1].args).toMatchObject({ model, size: '1024x1536' })
  expect(calls[1].args?.prompt).toMatch(/无字底图.*雪山日出.*不得绘制任何文字.*水印/s)
  expect(f.downloadWorkspaceFile).toHaveBeenCalledWith('ws', 'artifacts/background.png')
})

test('JPEG 和 WebP 保留原始字节及类型', async () => {
  expect(await fixture([255, 216, 255, 217], 'image/jpeg').run()).toBe('data:image/jpeg;base64,/9j/2Q==')
  const webp = 'RIFF\x04\0\0\0WEBP'
  expect(await fixture([...webp].map(c => c.charCodeAt(0)), 'image/webp').run()).toBe(`data:image/webp;base64,${btoa(webp)}`)
})

test('尺寸非法或指定供应商缺失时不发起生成', async () => {
  const f = fixture()
  await expect(f.run('0x100')).rejects.toThrow('尺寸')
  f.models[0] = { ref: { ...model, providerID: 'other' } }
  await expect(f.run()).rejects.toThrow('不可用')
  expect(f.callExtensionAction).toHaveBeenCalledTimes(1)
})

test('拒绝路径越界、非支持格式和伪造的图片头', async () => {
  const f = fixture()
  f.artifact.path = 'artifacts/../secret.png'
  await expect(f.run()).rejects.toThrow('有效')
  expect(f.downloadWorkspaceFile).not.toHaveBeenCalled()
  await expect(fixture(png, 'image/svg+xml').run()).rejects.toThrow('有效')
  await expect(fixture(png, 'image/jpeg').run()).rejects.toThrow('不符')
})

test('8 MiB 限制计入前缀和 Base64 膨胀，同时检查实际下载大小', async () => {
  const limit = 8 * 1024 * 1024
  const max = Math.floor((limit - 'data:image/png;base64,'.length) / 4) * 3
  const url = await fixture(png, 'image/png', max).run()
  expect(url.length).toBeLessThanOrEqual(limit)
  expect(atob(url.split(',')[1]).length).toBe(max)
  const f = fixture(png, 'image/png', max + 1)
  await expect(f.run()).rejects.toThrow('8 MiB')
  expect(f.downloadWorkspaceFile).not.toHaveBeenCalled()
  f.artifact.bytes = 1
  await expect(f.run()).rejects.toThrow('8 MiB')
})

test('已取消时不调用工具，等待中取消立即结束且不再生成', async () => {
  const f = fixture()
  f.callExtensionAction.mockImplementationOnce(() => new Promise(() => {}))
  const pending = f.run()
  f.controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await expect(f.run()).rejects.toMatchObject({ name: 'AbortError' })
  expect(f.callExtensionAction).toHaveBeenCalledTimes(1)
  expect(f.downloadWorkspaceFile).not.toHaveBeenCalled()
})
