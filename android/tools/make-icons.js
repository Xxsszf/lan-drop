// Generate Android launcher icons for 局域网快传 from the web app's icon-512.png.
// Pure Node (zlib only): decodes the 1024x1024 source PNG, writes legacy mipmaps
// and an adaptive-icon foreground (white arrows, transparent background).
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.resolve(ROOT, '..', 'lan-share-mini', 'public', 'icon-512.png');

function crcTable() {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
}
const CRC = crcTable();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readPng(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error('not a png: ' + file);
  let off = 8, idat = [], w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
  while (off < b.length) {
    const len = b.readUInt32BE(off);
    const type = b.toString('ascii', off + 4, off + 8);
    const data = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      depth = data[8]; ctype = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8 || (ctype !== 6 && ctype !== 2) || interlace !== 0) {
    throw new Error('unsupported png format depth=' + depth + ' ctype=' + ctype + ' interlace=' + interlace);
  }
  const bpp = ctype === 6 ? 4 : 3;
  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const base = y * (stride + 1);
    const ft = raw[base];
    const row = raw.subarray(base + 1, base + 1 + stride);
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const up = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = row[x];
      switch (ft) {
        case 0: break;
        case 1: v = (v + a) & 255; break;
        case 2: v = (v + up) & 255; break;
        case 3: v = (v + ((a + up) >> 1)) & 255; break;
        case 4: {
          const p = a + up - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
          v = (v + pr) & 255;
          break;
        }
        default: throw new Error('bad filter ' + ft);
      }
      cur[x] = v;
    }
    for (let x = 0; x < w; x++) {
      out[(y * w + x) * 4] = cur[x * bpp];
      out[(y * w + x) * 4 + 1] = cur[x * bpp + 1];
      out[(y * w + x) * 4 + 2] = cur[x * bpp + 2];
      out[(y * w + x) * 4 + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    prev = cur;
  }
  return { w, h, data: out };
}

function writePng(file, w, h, rgba) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const deflated = zlib.deflateSync(raw, { level: 9 });
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflated), chunk('IEND', Buffer.alloc(0)),
  ]));
}

// Area-average downscale (handles non-integer ratios cleanly).
function downscale(src, dw, dh) {
  const sw = src.w, sh = src.h, s = src.data;
  const out = Buffer.alloc(dw * dh * 4);
  for (let dy = 0; dy < dh; dy++) {
    const y0 = (dy * sh) / dh, y1 = ((dy + 1) * sh) / dh;
    const sy0 = Math.floor(y0), sy1 = Math.min(sh, Math.ceil(y1));
    for (let dx = 0; dx < dw; dx++) {
      const x0 = (dx * sw) / dw, x1 = ((dx + 1) * sw) / dw;
      const sx0 = Math.floor(x0), sx1 = Math.min(sw, Math.ceil(x1));
      let r = 0, g = 0, b = 0, a = 0, wsum = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        if (wy <= 0) continue;
        for (let sx = sx0; sx < sx1; sx++) {
          const wgt = wy * (Math.min(sx + 1, x1) - Math.max(sx, x0));
          if (wgt <= 0) continue;
          const i = (sy * sw + sx) * 4;
          r += s[i] * wgt; g += s[i + 1] * wgt; b += s[i + 2] * wgt; a += s[i + 3] * wgt;
          wsum += wgt;
        }
      }
      const o = (dy * dw + dx) * 4;
      out[o] = Math.round(r / wsum); out[o + 1] = Math.round(g / wsum);
      out[o + 2] = Math.round(b / wsum); out[o + 3] = Math.round(a / wsum);
    }
  }
  return { w: dw, h: dh, data: out };
}

// Extract the white arrows from the source as a transparent foreground.
function extractArrows(src) {
  const { w, h, data } = src;
  const alpha = new Float32Array(w * h);
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const mn = Math.min(data[i], data[i + 1], data[i + 2]);
      // Background indigo has min-channel <= ~120; white arrows have min ~255.
      let a = (mn - 130) / 115;
      if (a < 0) a = 0; else if (a > 1) a = 1;
      if (a < 0.12) a = 0;
      alpha[y * w + x] = a;
      if (a > 0.25) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  console.log('arrows bbox:', minX, minY, bw, 'x', bh);
  return { w, h, alpha, minX, minY, bw, bh };
}

function makeForeground(arrows, size, frac) {
  const out = Buffer.alloc(size * size * 4);
  const targetW = size * frac;
  const scale = targetW / arrows.bw;
  const targetH = arrows.bh * scale;
  const ox = (size - targetW) / 2, oy = (size - targetH) / 2;
  const a = arrows.alpha, aw = arrows.w, ah = arrows.h;
  function sample(px, py) {
    // bilinear alpha sample at source coords
    if (px < 0 || py < 0 || px > aw - 1 || py > ah - 1) return 0;
    const x0 = Math.floor(px), y0 = Math.floor(py);
    const x1 = Math.min(aw - 1, x0 + 1), y1 = Math.min(ah - 1, y0 + 1);
    const fx = px - x0, fy = py - y0;
    const v00 = a[y0 * aw + x0], v10 = a[y0 * aw + x1], v01 = a[y1 * aw + x0], v11 = a[y1 * aw + x1];
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  }
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      // 2x2 supersampling
      let acc = 0;
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          const ux = dx + (sx + 0.5) / 2, uy = dy + (sy + 0.5) / 2;
          const px = arrows.minX + ((ux - ox) / targetW) * arrows.bw;
          const py = arrows.minY + ((uy - oy) / targetH) * arrows.bh;
          acc += sample(px - 0.5, py - 0.5);
        }
      }
      const al = Math.round(Math.min(1, acc / 4) * 255);
      if (al > 0) {
        const o = (dy * size + dx) * 4;
        out[o] = 255; out[o + 1] = 255; out[o + 2] = 255; out[o + 3] = al;
      }
    }
  }
  return { w: size, h: size, data: out };
}

function px(src, x, y) {
  const i = (y * src.w + x) * 4;
  return [src.data[i], src.data[i + 1], src.data[i + 2]];
}
function hex(c) { return '#' + c.map(v => v.toString(16).padStart(2, '0')).join(''); }

const main = () => {
  const src = readPng(SRC);
  console.log('source:', src.w, 'x', src.h);
  for (const [x, y] of [[40, 40], [40, src.h - 40], [src.w - 40, 40], [src.w - 40, src.h - 40], [src.w / 2, 100], [src.w / 2, src.h - 100]]) {
    console.log('bg sample', x, y, hex(px(src, x | 0, y | 0)));
  }
  const sizes = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  for (const [d, s] of Object.entries(sizes)) {
    const img = downscale(src, s, s);
    const file = path.join(ROOT, 'res', 'mipmap-' + d, 'ic_launcher.png');
    writePng(file, s, s, img.data);
    console.log('wrote', file, s + 'x' + s);
  }
  const arrows = extractArrows(src);
  const fg = makeForeground(arrows, 432, 0.60);
  const fgFile = path.join(ROOT, 'res', 'mipmap-xxxhdpi', 'ic_launcher_foreground.png');
  writePng(fgFile, 432, 432, fg.data);
  console.log('wrote', fgFile, '432x432');
};
main();
