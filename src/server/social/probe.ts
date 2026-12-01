// Reads a video's length and size from the file itself, because SmartPost's API checks neither.
// Understands MP4, M4V and MOV (the ISO base media format) and WebM.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

export interface VideoInfo {
  container: 'mp4' | 'mov' | 'webm';
  duration: number;
  width: number;
  height: number;
}

const MAX_HEADER = 40 * 1024 * 1024;

interface Reader {
  size: number;
  read(at: number, length: number): Buffer;
}

function open(path: string): Reader & { close(): void } {
  const fd = openSync(path, 'r');
  const size = fstatSync(fd).size;
  return {
    size,
    read(at, length) {
      const out = Buffer.alloc(Math.max(0, Math.min(length, size - at)));
      readSync(fd, out, 0, out.length, at);
      return out;
    },
    close: () => closeSync(fd),
  };
}

/** The boxes directly inside a buffer. */
function* boxes(data: Buffer): Generator<{ type: string; body: Buffer }> {
  for (let at = 0; at + 8 <= data.length; ) {
    let length = data.readUInt32BE(at);
    let header = 8;
    if (length === 1 && at + 16 <= data.length) {
      length = Number(data.readBigUInt64BE(at + 8));
      header = 16;
    } else if (length === 0) length = data.length - at;
    if (length < header || at + length > data.length) return;
    yield { type: data.toString('latin1', at + 4, at + 8), body: data.subarray(at + header, at + length) };
    at += length;
  }
}

const child = (data: Buffer, type: string) => [...boxes(data)].find((b) => b.type === type)?.body;

function movie(reader: Reader): VideoInfo | null {
  let brand = '';
  // Walk the top level by size only: the picture and sound data is never read into memory.
  for (let at = 0, count = 0; at + 8 <= reader.size && count < 10_000; count++) {
    const head = reader.read(at, 16);
    let length = head.readUInt32BE(0);
    let header = 8;
    const type = head.toString('latin1', 4, 8);
    if (length === 1) {
      length = Number(head.readBigUInt64BE(8));
      header = 16;
    } else if (length === 0) length = reader.size - at;
    if (length < header) return null;
    if (type === 'ftyp') brand = reader.read(at + header, 4).toString('latin1');
    if (type === 'moov') {
      if (length > MAX_HEADER) return null;
      const moov = reader.read(at + header, length - header);
      const mvhd = child(moov, 'mvhd');
      if (!mvhd) return null;
      const long = mvhd[0] === 1;
      const timescale = mvhd.readUInt32BE(long ? 20 : 12);
      const ticks = long ? Number(mvhd.readBigUInt64BE(24)) : mvhd.readUInt32BE(16);
      let width = 0;
      let height = 0;
      for (const box of boxes(moov)) {
        if (box.type !== 'trak') continue;
        const tkhd = child(box.body, 'tkhd');
        if (!tkhd || tkhd.length < 84) continue;
        const base = tkhd[0] === 1 ? 52 : 40;
        const w = tkhd.readUInt32BE(base + 36) / 65536;
        const h = tkhd.readUInt32BE(base + 40) / 65536;
        if (w > width && h > 0) {
          // A quarter turn is stored as a matrix, which swaps width and height on screen.
          const turned = tkhd.readInt32BE(base) === 0 && tkhd.readInt32BE(base + 4) !== 0;
          [width, height] = turned ? [h, w] : [w, h];
        }
      }
      if (!timescale || !ticks || !width) return null;
      return { container: brand.startsWith('qt') ? 'mov' : 'mp4', duration: ticks / timescale, width: Math.round(width), height: Math.round(height) };
    }
    at += length;
  }
  return null;
}

/** One EBML element: its id, where its content starts, and how long it is. */
function element(data: Buffer, at: number): { id: number; start: number; length: number } | null {
  const vint = (from: number, keepMarker: boolean) => {
    const first = data[from];
    if (!first) return null;
    const width = Math.clz32(first) - 23;
    if (width > 8 || from + width > data.length) return null;
    let value = keepMarker ? first : first & ((1 << (8 - width)) - 1);
    let allOnes = !keepMarker && value === (1 << (8 - width)) - 1;
    for (let i = 1; i < width; i++) {
      value = value * 256 + data[from + i]!;
      allOnes &&= data[from + i] === 0xff;
    }
    return { value: allOnes ? -1 : value, width };
  };
  const id = vint(at, true);
  const size = id && vint(at + id.width, false);
  if (!id || !size) return null;
  const start = at + id.width + size.width;
  // An unknown length runs to the end of what we have.
  return { id: id.value, start, length: size.value < 0 ? data.length - start : size.value };
}

function webm(reader: Reader): VideoInfo | null {
  // Length and picture size sit near the start of a normal WebM file.
  const data = reader.read(0, 4 * 1024 * 1024);
  let scale = 1_000_000;
  let duration = 0;
  let width = 0;
  let height = 0;
  const CONTAINERS = new Set([0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0]);
  const walk = (from: number, to: number, depth: number) => {
    for (let at = from, count = 0; at < to && count < 5000; count++) {
      const found = element(data, at);
      if (!found) return;
      const end = Math.min(to, found.start + found.length);
      const body = data.subarray(found.start, end);
      if (found.id === 0x2ad7b1 && body.length) scale = body.readUIntBE(0, Math.min(6, body.length));
      else if (found.id === 0x4489) duration = body.length === 8 ? body.readDoubleBE() : body.length === 4 ? body.readFloatBE() : 0;
      else if (found.id === 0xb0 && body.length) width = body.readUIntBE(0, Math.min(4, body.length));
      else if (found.id === 0xba && body.length) height = body.readUIntBE(0, Math.min(4, body.length));
      else if (CONTAINERS.has(found.id) && depth < 6) walk(found.start, end, depth + 1);
      if (found.id === 0x1f43b675) return;
      at = found.start + found.length;
    }
  };
  walk(0, data.length, 0);
  const seconds = (duration * scale) / 1e9;
  return seconds > 0 && width && height ? { container: 'webm', duration: seconds, width, height } : null;
}

export function probeVideo(path: string): VideoInfo | null {
  const reader = open(path);
  try {
    const start = reader.read(0, 12);
    if (start.length < 12) return null;
    if (start.readUInt32BE(0) === 0x1a45dfa3) return webm(reader);
    return ['ftyp', 'moov', 'wide', 'mdat', 'free'].includes(start.toString('latin1', 4, 8)) ? movie(reader) : null;
  } catch {
    return null;
  } finally {
    reader.close();
  }
}
