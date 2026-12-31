import { deflateSync, inflateSync } from "node:zlib";

/**
 * A contact sheet without an image library and without loading another page: the runner's sandbox
 * blocks non-project origins (data: included), and adding an exception just to draw thumbnails
 * would weaken the very isolation the playtest proves. Decode, scale, re-encode.
 */

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const channelCount = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilter(type, line, previous, channels) {
  for (let index = 0; index < line.length; index += 1) {
    const left = index >= channels ? line[index - channels] : 0;
    const up = previous[index] ?? 0;
    const upLeft = index >= channels ? previous[index - channels] ?? 0 : 0;
    if (type === 1) line[index] = (line[index] + left) & 0xff;
    else if (type === 2) line[index] = (line[index] + up) & 0xff;
    else if (type === 3) line[index] = (line[index] + ((left + up) >> 1)) & 0xff;
    else if (type === 4) line[index] = (line[index] + paeth(left, up, upLeft)) & 0xff;
    else if (type !== 0) throw new Error("不支持的 PNG 过滤类型：" + type);
  }
}

/** Decodes 8-bit, non-interlaced PNG into RGBA. Chromium's captures are always in that subset. */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(signature)) {
    throw new Error("不是有效的 PNG 数据");
  }
  let offset = 8;
  let header = null;
  const data = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        bitDepth: body[8],
        colorType: body[9],
        interlace: body[12],
      };
    } else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (!header || !data.length) throw new Error("PNG 缺少头部或像素数据");
  if (header.bitDepth !== 8 || header.interlace !== 0) throw new Error("只支持 8 位非交错 PNG");
  const channels = channelCount[header.colorType];
  if (!channels) throw new Error("不支持的 PNG 颜色类型：" + header.colorType);

  const { width, height } = header;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(data));
  if (raw.length < height * (stride + 1)) throw new Error("PNG 像素数据不完整");
  const rgba = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const start = y * (stride + 1);
    const line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    unfilter(raw[start], line, previous, channels);
    for (let x = 0; x < width; x += 1) {
      const source = x * channels;
      const target = (y * width + x) * 4;
      const r = line[source];
      const g = channels >= 3 ? line[source + 1] : r;
      const b = channels >= 3 ? line[source + 2] : r;
      const a = channels === 4 ? line[source + 3] : channels === 2 ? line[source + 1] : 255;
      rgba[target] = r;
      rgba[target + 1] = g;
      rgba[target + 2] = b;
      rgba[target + 3] = a;
    }
    previous = line;
  }
  return { width, height, data: rgba };
}

const crcTable = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, body) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length, 0);
  const name = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, body])), 0);
  return Buffer.concat([length, name, body, crc]);
}

/** Encodes RGBA as an 8-bit RGB PNG; the sheet is opaque, so an alpha channel adds nothing. */
export function encodePng({ width, height, data }) {
  const stride = width * 3;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const row = y * (stride + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const source = (y * width + x) * 4;
      const target = row + 1 + x * 3;
      raw[target] = data[source];
      raw[target + 1] = data[source + 1];
      raw[target + 2] = data[source + 2];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const background = [0x0b, 0x0d, 0x10];

/**
 * Draws decoded captures into the geometry computed by sheetLayout. Each image is letterboxed, not
 * stretched: a portrait phone capture must keep its proportions next to a landscape one.
 */
export function composeSheet(images, layout) {
  if (!Array.isArray(images) || images.length < 2) throw new Error("联系表至少需要两张截图");
  if (!layout) throw new Error("联系表缺少版面");
  const width = layout.width;
  const height = layout.height;
  const out = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    out[index * 4] = background[0];
    out[index * 4 + 1] = background[1];
    out[index * 4 + 2] = background[2];
    out[index * 4 + 3] = 255;
  }
  const rowHeight = layout.cellHeight + layout.caption + layout.gutter;
  for (const [index, image] of images.slice(0, layout.columns * layout.rows).entries()) {
    const column = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    const cellX = layout.gutter + column * (layout.cellWidth + layout.gutter);
    const cellY = layout.gutter + row * rowHeight;
    const scale = Math.min(layout.cellWidth / image.width, layout.cellHeight / image.height);
    const drawWidth = Math.max(1, Math.round(image.width * scale));
    const drawHeight = Math.max(1, Math.round(image.height * scale));
    const offsetX = cellX + Math.floor((layout.cellWidth - drawWidth) / 2);
    const offsetY = cellY + Math.floor((layout.cellHeight - drawHeight) / 2);
    const panel = [0x15, 0x18, 0x1d];
    for (let y = 0; y < layout.cellHeight; y += 1) {
      for (let x = 0; x < layout.cellWidth; x += 1) {
        const target = ((cellY + y) * width + cellX + x) * 4;
        out[target] = panel[0];
        out[target + 1] = panel[1];
        out[target + 2] = panel[2];
      }
    }
    for (let y = 0; y < drawHeight; y += 1) {
      const sourceY = Math.min(image.height - 1, Math.floor(y / scale));
      for (let x = 0; x < drawWidth; x += 1) {
        const sourceX = Math.min(image.width - 1, Math.floor(x / scale));
        const source = (sourceY * image.width + sourceX) * 4;
        const target = ((offsetY + y) * width + offsetX + x) * 4;
        out[target] = image.data[source];
        out[target + 1] = image.data[source + 1];
        out[target + 2] = image.data[source + 2];
        out[target + 3] = 255;
      }
    }
  }
  return encodePng({ width, height, data: out });
}
