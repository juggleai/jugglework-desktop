import assert from 'node:assert/strict';

export const maxOutput = 16 * 1024 * 1024;

export function request(read) {
  const buf = Buffer.alloc(65537);
  let offset = 0;
  while (offset < buf.length) {
    const n = read(buf.subarray(offset));
    assert(n > 0 && n <= buf.length - offset);
    const end = offset + n;
    if (buf.subarray(offset, end).includes(10)) {
      assert.equal(buf.indexOf(10), end - 1);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, end - 1));
      const msg = JSON.parse(text);
      assert(msg?.protocol === 1 && Object.keys(msg).length === 2);
      // Only two scalar fields: count separators outside JSON strings to reject duplicate keys.
      assert.equal(text.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length, 3);
      assert(msg.preflight === true || (typeof msg.html === 'string' && msg.html.trim() &&
        msg.html.isWellFormed() && !msg.html.includes('\0')));
      return msg;
    }
    offset = end;
  }
  throw new Error('Request too large');
}

export function reply(bytes, write) {
  assert(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maxOutput);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length);
  for (let part of [header, bytes]) {
    while (part.length) {
      const n = write(part);
      assert(n > 0 && n <= part.length);
      part = part.subarray(n);
    }
  }
}
