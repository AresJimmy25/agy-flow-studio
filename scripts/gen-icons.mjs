import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, '..', 'chrome-extension', 'icons');
mkdirSync(OUT_DIR, { recursive: true });

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function lerp(a, b, t) {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const rCorner = size * 0.24;
  const pad = size * 0.08;
  const innerMin = pad;
  const innerMax = size - pad;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = x + 0.5;
      const ny = y + 0.5;

      // Signed distance to rounded rect
      const cx = Math.max(innerMin + rCorner, Math.min(innerMax - rCorner, nx));
      const cy = Math.max(innerMin + rCorner, Math.min(innerMax - rCorner, ny));
      const dist = Math.hypot(nx - cx, ny - cy) - rCorner;
      if (dist > 0.7) continue;

      const alphaMask = Math.max(0, Math.min(1, 0.7 - dist));
      const u = nx / size;
      const v = ny / size;

      // Deep obsidian background
      let r = lerp(23, 13, (u + v) * 0.5);
      let g = lerp(27, 16, (u + v) * 0.5);
      let b = lerp(46, 27, (u + v) * 0.5);

      // Diagonal luminous Flow ribbon + spark dot
      const ribbonDist = Math.abs(u * 0.85 + v * 0.9 - 0.96 - Math.sin((u - 0.5) * 3.1) * 0.06);
      const inRibbon = u > 0.22 && u < 0.78 && v > 0.22 && v < 0.76 && ribbonDist < 0.14;
      const dotDist = Math.hypot(u - 0.7, v - 0.7);
      const inDot = dotDist < 0.095;
      const inBorder = dist > -Math.max(1.2, size * 0.032);

      if (inRibbon || inDot || inBorder) {
        const t = Math.max(0, Math.min(1, (u + (1 - v)) * 0.5));
        const cr = t < 0.5 ? lerp(56, 129, t * 2) : lerp(129, 244, (t - 0.5) * 2);
        const cg = t < 0.5 ? lerp(189, 140, t * 2) : lerp(140, 114, (t - 0.5) * 2);
        const cb = t < 0.5 ? lerp(248, 248, t * 2) : lerp(248, 182, (t - 0.5) * 2);
        const mix = inBorder && !inRibbon && !inDot ? 0.65 : 1.0;
        r = lerp(r, cr, mix);
        g = lerp(g, cg, mix);
        b = lerp(b, cb, mix);
      }

      rgba[idx] = Math.round(r);
      rgba[idx + 1] = Math.round(g);
      rgba[idx + 2] = Math.round(b);
      rgba[idx + 3] = Math.round(255 * alphaMask);
    }
  }
  return encodePng(size, size, rgba);
}

for (const sz of [16, 48, 128]) {
  writeFileSync(join(OUT_DIR, `icon${sz}.png`), renderIcon(sz));
}
console.log('Generated Chrome extension icons: 16, 48, 128');
