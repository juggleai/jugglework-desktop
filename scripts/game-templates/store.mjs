import { crc32 } from 'node:zlib'
import { limit } from './source.mjs'

// Classic ZIP, fixed DOS date 1980-01-01, UTF-8, STORE, no descriptor.
export function store(files) {
  const local = [], central = [], paths = new Map()
  let offset = 0
  if (!files.size || files.size > 512) throw Error('file count')
  for (const path of [...files.keys()].sort()) {
    if (path.length > 220 || path.split('/').length > 32) throw Error('path length')
    let prefix = ''
    for (const part of path.split('/')) {
      if (!/^[a-z0-9_-][a-z0-9_.-]*$/i.test(part) || part.endsWith('.') || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) throw Error('unsafe path')
      prefix += (prefix ? '/' : '') + part
      const key = prefix.toLowerCase(), value = prefix + (prefix === path ? '' : '/')
      if (paths.has(key) && paths.get(key) !== value) throw Error('path collision')
      paths.set(key, value)
    }
    const name = Buffer.from(path), data = files.get(path)
    if (data.length > limit / 2) throw Error('file size limit')
    const header = Buffer.alloc(30), entry = Buffer.alloc(46)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(0x800, 6)
    header.writeUInt16LE(33, 12)
    header.writeUInt32LE(crc32(data), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(name.length, 26)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(20, 4)
    header.copy(entry, 6, 4)
    entry.writeUInt32LE(offset, 42)
    local.push(header, name, data)
    central.push(entry, name)
    offset += header.length + name.length + data.length
    if (offset > limit) throw Error('size limit')
  }
  const end = Buffer.alloc(22), directory = Buffer.concat(central)
  if (offset + directory.length + end.length > limit) throw Error('ZIP size limit')
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.size, 8)
  end.writeUInt16LE(files.size, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, directory, end])
}
