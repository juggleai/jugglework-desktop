// Read only the main Word part. Never expand attachments or follow relationships.
export const maxDocxBytes = 5_000_000
const part = 'word/document.xml'

export async function documentXml(buffer: ArrayBuffer) {
  const view = new DataView(buffer)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  const invalid = Error('无法解析 DOCX')
  if (buffer.byteLength > maxDocxBytes) throw invalid
  let end = buffer.byteLength - 22
  while (end >= Math.max(0, buffer.byteLength - 65557) && u32(end) !== 0x06054b50) end--
  if (end < 0 || u32(end) !== 0x06054b50 || u32(end + 4) !== 0) throw invalid
  const directory = u32(end + 16)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pos = directory
  for (let i = 0; i < u16(end + 10); i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) throw invalid
    const length = u16(pos + 28)
    if (length === part.length && decoder.decode(new Uint8Array(buffer, pos + 46, length)) === part) {
      const method = u16(pos + 10), packed = u32(pos + 20), size = u32(pos + 24)
      const local = u32(pos + 42)
      if (size > maxDocxBytes || u16(pos + 8) & 1 || u32(local) !== 0x04034b50 ||
          u16(local + 8) !== method || u16(local + 26) !== length ||
          decoder.decode(new Uint8Array(buffer, local + 30, length)) !== part) throw invalid
      const start = local + 30 + length + u16(local + 28)
      if (start + packed > directory) throw invalid
      const data = new Uint8Array(buffer, start, packed)
      if (method === 0 && packed === size) return decoder.decode(data)
      if (method !== 8) throw invalid
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
      const bytes = new Uint8Array(size)
      let offset = 0
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes.set(chunk.value, offset) // Reject output exceeding the declared, capped length.
          offset += chunk.value.length
        }
      } finally { await reader.cancel() }
      if (offset !== size) throw invalid
      return decoder.decode(bytes)
    }
    pos += 46 + length + u16(pos + 30) + u16(pos + 32)
  }
  throw invalid
}

export async function docxText(buffer: ArrayBuffer) {
  const xml = await documentXml(buffer)
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('不支持 DTD')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const root = doc.documentElement
  if (root.localName !== 'document' || doc.getElementsByTagName('parsererror').length) throw Error('无效的正文')
  const words: string[] = []
  for (const node of root.getElementsByTagNameNS(root.namespaceURI, '*')) {
    switch (node.localName) {
      case 'p': if (words.length) words.push('\n'); break
      case 't': words.push(node.textContent ?? ''); break
      case 'tab': words.push('\t'); break
      case 'br': case 'cr': words.push('\n'); break
    }
  }
  return words.join('')
}
