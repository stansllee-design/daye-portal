// 簡易 QR Code 產生器（位元組模式、M 級容錯），用來產生驗證器 App 掃描用的 QR Code。
// 演算法依 Project Nayuki qrcodegen 的公開說明改寫，不需要任何外部套件。
'use strict';
const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLK = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];
const rawMods = v => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const na = Math.floor(v / 7) + 2; r -= (25 * na - 10) * na - 55; if (v >= 7) r -= 36; } return r; };
const dataCw = v => Math.floor(rawMods(v) / 8) - ECC[v] * BLK[v];
const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z & 0xff; };
function divisor(d) {
  const r = new Array(d).fill(0); r[d - 1] = 1; let root = 1;
  for (let k = 0; k < d; k++) { for (let j = 0; j < d; j++) { r[j] = mul(r[j], root); if (j + 1 < d) r[j] ^= r[j + 1]; } root = mul(root, 2); }
  return r;
}
function remainder(data, div) {
  const r = new Array(div.length).fill(0);
  for (const b of data) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= mul(c, f); }); }
  return r;
}
function encode(text) {
  const data = Buffer.from(text, 'utf8');
  let ver, cap, ccb;
  for (ver = 1; ver <= 40; ver++) { cap = dataCw(ver) * 8; ccb = ver <= 9 ? 8 : 16; if (4 + ccb + data.length * 8 <= cap) break; }
  if (ver > 40) throw new Error('too long');
  const bits = []; const app = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  app(4, 4); app(data.length, ccb); for (const b of data) app(b, 8);
  app(0, Math.min(4, cap - bits.length)); app(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) app(pad, 8);
  const cw = []; for (let i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  const nb = BLK[ver], el = ECC[ver], raw = Math.floor(rawMods(ver) / 8), nshort = nb - raw % nb, sl = Math.floor(raw / nb), div = divisor(el);
  const blocks = []; let k = 0;
  for (let i = 0; i < nb; i++) {
    let d = cw.slice(k, k + sl - el + (i < nshort ? 0 : 1)); k += d.length;
    const e = remainder(d, div); if (i < nshort) d = d.concat([null]); blocks.push(d.concat(e));
  }
  const out = [];
  for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== sl - el || j >= nshort) out.push(b[i]); });
  return { ver, cw: out };
}
function matrix(text) {
  const { ver, cw } = encode(text), n = ver * 4 + 17;
  const mod = Array.from({ length: n }, () => new Array(n).fill(false)), fn = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, d) => { mod[y][x] = d; fn[y][x] = true; };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (x, y) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && xx < n && yy >= 0 && yy < n) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(xx, yy, d !== 2 && d !== 4); } } };
  finder(3, 3); finder(n - 4, 3); finder(3, n - 4);
  if (ver > 1) {
    const na = Math.floor(ver / 7) + 2, step = Math.floor((ver * 8 + na * 3 + 5) / (na * 4 - 4)) * 2;
    const pos = [6]; for (let i = na - 2; i >= 0; i--) pos.push(n - 7 - i * step);
    for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  const fmt = mask => { const d = 0 << 3 | mask; let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537); return ((d << 10) | r) ^ 0x5412; };
  const drawFmt = mask => {
    const b = fmt(mask), g = i => ((b >>> i) & 1) !== 0;
    for (let i = 0; i < 6; i++) set(8, i, g(i));
    set(8, 7, g(6)); set(8, 8, g(7)); set(7, 8, g(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, g(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, g(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, g(i));
    set(8, n - 8, true);
  };
  drawFmt(0);
  if (ver >= 7) {
    let r = ver; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    const b = ver << 12 | r;
    for (let i = 0; i < 18; i++) { const v = ((b >>> i) & 1) !== 0, a = n - 11 + i % 3, c = Math.floor(i / 3); set(a, c, v); set(c, a, v); }
  }
  let bi = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, up = ((right + 1) & 2) === 0, y = up ? n - 1 - vert : vert;
      if (!fn[y][x] && bi < cw.length * 8) { mod[y][x] = ((cw[bi >>> 3] >>> (7 - (bi & 7))) & 1) !== 0; bi++; }
    }
  }
  const masks = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
    (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
  const apply = m => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fn[y][x] && masks[m](x, y)) mod[y][x] = !mod[y][x]; };
  const runs = line => { let s = 0, c = 1; for (let k = 1; k <= line.length; k++) { if (k < line.length && line[k] === line[k - 1]) c++; else { if (c >= 5) s += c - 2; c = 1; } } return s; };
  const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0].map(Boolean), p2 = p1.slice().reverse();
  const eq = (a, b) => a.every((v, i) => v === b[i]);
  const penalty = () => {
    let p = 0; const col = x => mod.map(r => r[x]);
    for (let y = 0; y < n; y++) p += runs(mod[y]);
    for (let x = 0; x < n; x++) p += runs(col(x));
    for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) { const c = mod[y][x]; if (c === mod[y][x + 1] && c === mod[y + 1][x] && c === mod[y + 1][x + 1]) p += 3; }
    for (let y = 0; y < n; y++) for (let x = 0; x < n - 10; x++) { const s = mod[y].slice(x, x + 11); if (eq(s, p1) || eq(s, p2)) p += 40; }
    for (let x = 0; x < n; x++) { const c = col(x); for (let y = 0; y < n - 10; y++) { const s = c.slice(y, y + 11); if (eq(s, p1) || eq(s, p2)) p += 40; } }
    let dark = 0; mod.forEach(r => r.forEach(v => { if (v) dark++; })); const t = n * n;
    p += (Math.floor((Math.abs(dark * 20 - t * 10) + t - 1) / t) - 1) * 10;
    return p;
  };
  let best = 0, bp = Infinity;
  for (let m = 0; m < 8; m++) { apply(m); drawFmt(m); const pp = penalty(); if (pp < bp) { best = m; bp = pp; } apply(m); }
  apply(best); drawFmt(best);
  return mod;
}
function svg(text, border = 4) {
  const mod = matrix(text), n = mod.length, s = n + border * 2; let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (mod[y][x]) d += `M${x + border},${y + border}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
module.exports = { matrix, svg };
