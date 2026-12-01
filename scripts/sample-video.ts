// Builds tiny files shaped like real videos, with a chosen length and size. They hold no
// picture data: enough for testing the checks, not for playing.
const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};

export function sampleMp4({ seconds = 15, width = 1080, height = 1920, brand = 'isom', turned = false, indexLast = false } = {}): Buffer {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  const tkhd = Buffer.alloc(84);
  // The matrix: straight, or a quarter turn.
  tkhd.writeInt32BE(turned ? 0 : 0x10000, 40);
  tkhd.writeInt32BE(turned ? 0x10000 : 0, 44);
  tkhd.writeUInt32BE(width * 65536, 76);
  tkhd.writeUInt32BE(height * 65536, 80);
  const ftyp = box('ftyp', Buffer.from(brand.padEnd(4), 'latin1'), Buffer.alloc(4));
  const moov = box('moov', box('mvhd', mvhd), box('trak', box('tkhd', tkhd)));
  const mdat = box('mdat', Buffer.alloc(2048, 7));
  return Buffer.concat(indexLast ? [ftyp, mdat, moov] : [ftyp, moov, mdat]);
}

const ebml = (id: number[], body: Buffer) => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  size[0]! |= 0x10;
  return Buffer.concat([Buffer.from(id), size, body]);
};

export function sampleWebm({ seconds = 12, width = 1280, height = 720 } = {}): Buffer {
  const duration = Buffer.alloc(8);
  duration.writeDoubleBE(seconds * 1000);
  const two = (n: number) => Buffer.from([n >> 8, n & 255]);
  const info = ebml([0x15, 0x49, 0xa9, 0x66], Buffer.concat([ebml([0x2a, 0xd7, 0xb1], Buffer.from([0x0f, 0x42, 0x40])), ebml([0x44, 0x89], duration)]));
  const video = ebml([0xe0], Buffer.concat([ebml([0xb0], two(width)), ebml([0xba], two(height))]));
  const tracks = ebml([0x16, 0x54, 0xae, 0x6b], ebml([0xae], video));
  return Buffer.concat([ebml([0x1a, 0x45, 0xdf, 0xa3], Buffer.alloc(4)), ebml([0x18, 0x53, 0x80, 0x67], Buffer.concat([info, tracks]))]);
}
