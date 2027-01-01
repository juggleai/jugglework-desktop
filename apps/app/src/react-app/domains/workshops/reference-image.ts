const MAX_BYTES = 6 * 1024 * 1024;
// Keep the pre-compression source only for the lifetime of a draft attachment.
const originals = new WeakMap<File, File>();
export function rememberWorkshopOriginal(processed: File, original: File) {
  if (processed !== original) originals.set(processed, original);
}

export function workshopImageSource(file: File) {
  return originals.get(file) ?? file;
}
type ImageInfo = { mime: "image/png" | "image/jpeg" | "image/webp"; width: number; height: number };

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("invalid_workshop_image");
}

function dimensions(mime: ImageInfo["mime"], width: number, height: number): ImageInfo {
  check(width >= 128 && width <= 5000 && height >= 128 && height <= 5000);
  return { mime, width, height };
}

function tag(data: DataView, pos: number) {
  return String.fromCharCode(data.getUint8(pos), data.getUint8(pos + 1), data.getUint8(pos + 2), data.getUint8(pos + 3));
}

// Browsers can ignore damaged ancillary chunks. Verify every PNG chunk, including its type.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function inspectPng(data: DataView): ImageInfo {
  check(data.getUint32(4) === 0x0d0a1a0a);
  let info: ImageInfo | undefined;
  let pixels = 0;
  let ended = false;
  for (let pos = 8; pos + 12 <= data.byteLength;) {
    const size = data.getUint32(pos);
    const type = tag(data, pos + 4);
    const end = pos + 8 + size;
    check(end + 4 <= data.byteLength);
    let crc = -1;
    for (let i = pos + 4; i < end; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data.getUint8(i)) & 255];
    check((~crc >>> 0) === data.getUint32(end));

    if (pos === 8) {
      check(type === "IHDR" && size === 13);
      info = dimensions("image/png", data.getUint32(16), data.getUint32(20));
      check(data.getUint16(26) === 0 && data.getUint8(28) <= 1);
    } else if (type === "IEND") {
      check(info && pixels > 0 && size === 0 && end + 4 === data.byteLength);
      return info;
    } else if (type === "IDAT") {
      check(!ended);
      pixels += size;
    } else {
      check(type === "PLTE" || (/^[a-z][a-zA-Z]{3}$/.test(type) && !["acTL", "fcTL", "fdAT"].includes(type)));
      if (pixels) ended = true;
    }
    pos = end + 4;
  }
  throw new Error("invalid_workshop_image");
}

function inspectJpeg(data: DataView): ImageInfo {
  let info: ImageInfo | undefined;
  let scans = 0;
  let pos = 2;
  while (pos < data.byteLength) {
    check(data.getUint8(pos++) === 0xff);
    while (data.getUint8(pos) === 0xff) pos++;
    const marker = data.getUint8(pos++);
    if (marker === 0xd9) {
      check(info && scans && pos === data.byteLength);
      return info;
    }
    const length = data.getUint16(pos);
    const end = pos + length;
    check(length >= 2 && end <= data.byteLength);
    if (marker >= 0xc0 && marker <= 0xc2) {
      check(!info && length >= 11 && length === 8 + 3 * data.getUint8(pos + 7) && data.getUint8(pos + 2) === 8);
      info = dimensions("image/jpeg", data.getUint16(pos + 5), data.getUint16(pos + 3));
    } else if (marker === 0xda) {
      check(info && length >= 8 && length === 6 + 2 * data.getUint8(pos + 2) && ++scans <= 256);
      pos = end;
      // Progressive scans can contain stuffed FF bytes and restart markers.
      while (pos < data.byteLength) {
        if (data.getUint8(pos) !== 0xff) { pos++; continue; }
        const next = data.getUint8(pos + 1);
        if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
        pos += 2;
      }
      check(pos > end);
      continue;
    } else {
      check((marker >= 0xe0 && marker <= 0xef) || [0xc4, 0xdb, 0xdd, 0xfe].includes(marker));
    }
    pos = end;
  }
  throw new Error("invalid_workshop_image");
}

function inspectWebp(data: DataView): ImageInfo {
  check(tag(data, 8) === "WEBP" && data.getUint32(4, true) + 8 === data.byteLength);
  const uint24 = (pos: number) => data.getUint16(pos, true) + (data.getUint8(pos + 2) << 16);
  let canvas: ImageInfo | undefined;
  let frame: ImageInfo | undefined;
  for (let pos = 12; pos < data.byteLength;) {
    const type = tag(data, pos);
    const size = data.getUint32(pos + 4, true);
    const start = pos + 8;
    const end = start + size;
    check(end <= data.byteLength && (!(size & 1) || data.getUint8(end) === 0));
    if (type === "VP8X") {
      // Reject animation and reserved bits even if there is only one frame.
      check(pos === 12 && size === 10 && !(data.getUint8(start) & 0xc3) && uint24(start + 1) === 0);
      canvas = dimensions("image/webp", 1 + uint24(start + 4), 1 + uint24(start + 7));
    } else if (type === "VP8L") {
      check(!frame && size > 5 && data.getUint8(start) === 0x2f);
      const bits = data.getUint32(start + 1, true);
      check((bits >>> 29) === 0);
      frame = dimensions("image/webp", 1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
    } else if (type === "VP8 ") {
      check(!frame && size > 10 && !(data.getUint8(start) & 1) && uint24(start + 3) === 0x2a019d);
      check((uint24(start) >>> 5) < size - 10);
      frame = dimensions("image/webp", data.getUint16(start + 6, true) & 0x3fff, data.getUint16(start + 8, true) & 0x3fff);
    } else {
      check(canvas && type !== "ANIM" && type !== "ANMF");
    }
    pos = end + (size & 1);
  }
  check(frame && (!canvas || (canvas.width === frame.width && canvas.height === frame.height)));
  return frame;
}

function inspect(data: DataView): ImageInfo {
  if (data.getUint32(0) === 0x89504e47) return inspectPng(data);
  if (data.getUint16(0) === 0xffd8) return inspectJpeg(data);
  if (tag(data, 0) === "RIFF") return inspectWebp(data);
  throw new Error("invalid_workshop_image");
}

export async function snapshotWorkshopImage(file: Blob): Promise<Blob> {
  const { size, type } = file;
  check(size >= 12 && size <= MAX_BYTES);
  const bytes = await file.arrayBuffer();
  check(bytes.byteLength === size);
  const { mime, width, height } = inspect(new DataView(bytes));
  check(type === "" || type === mime);

  // Decode and return the same immutable bytes, never reopen a file-backed Blob.
  const snapshot = new Blob([bytes], { type: mime });
  const bitmap = await createImageBitmap(snapshot);
  try {
    // EXIF rotation may swap the displayed width and height.
    check((bitmap.width === width && bitmap.height === height) ||
      (mime === "image/jpeg" && bitmap.width === height && bitmap.height === width));
    return snapshot;
  } finally {
    bitmap.close();
  }
}
