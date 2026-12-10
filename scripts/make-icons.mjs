// Generates the Tauri app icons (src-tauri/icons/*.png) when they are missing.
// Plain accent-colored square with a simple mark; RGBA 8-bit, which Tauri requires.
// Usage: node scripts/make-icons.mjs [--force]
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const OUT = "src-tauri/icons";
const ACCENT = [0x7a, 0xa2, 0xf7, 0xff]; // Tokyo Night blue, Wave Post's default accent
const DARK = [0x1a, 0x1b, 0x26, 0xff];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** The mark: a dark square in the middle of the accent square, with an accent dot in it. */
function pixel(x, y, size) {
  const u = x / size;
  const v = y / size;
  const inInner = u >= 0.25 && u < 0.75 && v >= 0.25 && v < 0.75;
  const inDot = u >= 0.4 && u < 0.6 && v >= 0.4 && v < 0.6;
  return inInner && !inDot ? DARK : ACCENT;
}

function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) Buffer.from(pixel(x, y, size)).copy(raw, row + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const FILES = { "32x32.png": 32, "128x128.png": 128, "128x128@2x.png": 256, "icon.png": 512 };
const force = process.argv.includes("--force");
mkdirSync(OUT, { recursive: true });
for (const [name, size] of Object.entries(FILES)) {
  const path = `${OUT}/${name}`;
  if (force || !existsSync(path)) writeFileSync(path, png(size));
}
