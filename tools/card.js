// Draws the picture that social networks show for a link, 1200 x 630, from site/logo.svg.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from './layout.js';

const W = 1200, H = 630, SS = 4;
const RAMP = [[0, 0, 252, 217], [.16, 8, 225, 224], [.4, 75, 148, 244], [.64, 141, 82, 255], [.86, 210, 30, 252], [1, 244, 6, 246]];
const colour = (t) => { let i = 1; while (i < 5 && t > RAMP[i][0]) i++; const a = RAMP[i - 1], b = RAMP[i], k = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))); return [1, 2, 3].map((j) => a[j] + (b[j] - a[j]) * k); };

function outline(d) {
  const t = d.match(/[MLCZ]|-?[\d.]+/g), out = [];
  let p = [], x = 0, y = 0, i = 0, op = '';
  const n = () => Number(t[i++]);
  while (i < t.length) {
    if (/[A-Z]/.test(t[i])) op = t[i++];
    if (op === 'Z') { out.push(p); p = []; } else if (op === 'C') {
      const a = [n(), n(), n(), n(), n(), n()];
      for (let k = 1; k <= 12; k++) { const u = k / 12, v = 1 - u; p.push([v ** 3 * x + 3 * v * v * u * a[0] + 3 * v * u * u * a[2] + u ** 3 * a[4], v ** 3 * y + 3 * v * v * u * a[1] + 3 * v * u * u * a[3] + u ** 3 * a[5]]); }
      [x, y] = [a[4], a[5]];
    } else { x = n(); y = n(); p.push([x, y]); }
  }
  return out;
}

export function makeCard(to) {
  const svg = fs.readFileSync(path.join(ROOT, 'site', 'logo.svg'), 'utf8'), [, , vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  const cover = new Float32Array(W * H), px = Buffer.alloc(W * H * 3);
  const fill = (polys, top, high) => {
    cover.fill(0);
    for (let sy = 0; sy < H * SS; sy++) {
      const y = (sy + .5) / SS, xs = [];
      for (const p of polys) for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; if ((a[1] <= y) !== (b[1] <= y)) xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])); }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.floor(xs[i])); x < Math.min(W, Math.ceil(xs[i + 1])); x++) cover[(sy / SS | 0) * W + x] += Math.max(0, Math.min(x + 1, xs[i + 1]) - Math.max(x, xs[i])) / SS;
    }
    for (let i = 0; i < W * H; i++) if (cover[i] > 0) { const c = colour(((i / W | 0) - top) / high), k = Math.min(1, cover[i]); for (let j = 0; j < 3; j++) px[i * 3 + j] = Math.round(px[i * 3 + j] * (1 - k) + c[j] * k); }
  };
  const k = 1040 / vw, lx = 80, ly = 96;
  fill(outline(svg.match(/ d="([^"]+)"/)[1]).map((p) => p.map(([x, y]) => [lx + x * k, ly + y * k])), ly, vh * k);
  const cells = [];
  for (let r = 0; r < 5; r++) for (let c = 0; c < 34; c++) { const x = 82 + c * 30.6, y = 392 + r * 34; cells.push([[x + 6, y], [x + 30, y], [x + 24, y + 27], [x, y + 27]]); }
  fill(cells, 392, 150);
  const raw = Buffer.alloc(H * (W * 3 + 1));
  for (let y = 0; y < H; y++) px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
  const part = (type, b) => { const o = Buffer.alloc(12 + b.length); o.writeUInt32BE(b.length, 0); o.write(type, 4, 'latin1'); b.copy(o, 8); o.writeUInt32BE(zlib.crc32(o.subarray(4, 8 + b.length)), 8 + b.length); return o; };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head.set([8, 2, 0, 0, 0], 8);
  fs.writeFileSync(to, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', head), part('IDAT', zlib.deflateSync(raw, { level: 9 })), part('IEND', Buffer.alloc(0))]));
}
