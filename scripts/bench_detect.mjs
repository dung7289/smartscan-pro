// Đo độ chính xác bắt 4 góc trên các cảnh tổng hợp có đáp án (ground truth).
// Chạy: node scripts/bench_detect.mjs
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let out = workerData?.out, tmpDir;
if (isMainThread) {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartscan-bench-'));
  out = path.join(tmpDir, 'engine.mjs');
  await build({ entryPoints: [path.join(root, 'src/lib/scannerEngine.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'error' });
}
const engine = await import(pathToFileURL(out).href);

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
const W = 1200, H = 1600;

// Nhiễu mượt (value noise) cho vân bàn / bóng đổ
function makeNoise(r, cell) {
  const gw = Math.ceil(W / cell) + 2, gh = Math.ceil(H / cell) + 2;
  const g = Float32Array.from({ length: gw * gh }, () => r() * 2 - 1);
  return (x, y) => {
    const fx = x / cell, fy = y / cell, ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
    const a = g[iy * gw + ix], b = g[iy * gw + ix + 1], c = g[(iy + 1) * gw + ix], d = g[(iy + 1) * gw + ix + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };
}

const SCENES = {
  'Bàn gỗ tối': { bg: [70, 50, 38], grain: 10, paper: 225 },
  'Bàn gỗ sáng': { bg: [188, 160, 126], grain: 12, paper: 232 },
  'Bàn trắng (tương phản thấp)': { bg: [205, 204, 200], grain: 3, paper: 236 },
  'Bàn xám': { bg: [150, 152, 155], grain: 5, paper: 228 },
  'Bóng đổ đậm': { bg: [120, 90, 65], grain: 8, paper: 225, shadow: 0.5 },
  'Khăn caro / lộn xộn': { bg: [120, 120, 130], grain: 5, paper: 230, checker: true },
  'Giấy có khung & ảnh tối': { bg: [140, 110, 80], grain: 8, paper: 228, frame: true },
  'Thiếu sáng, nhiễu': { bg: [50, 42, 36], grain: 6, paper: 105, noise: 9 },
};

function renderScene(cfg, seed) {
  const r = rng(seed * 7919 + 13);
  const aspect = 297 / 210;
  const halfW = W * (0.27 + r() * 0.1), halfH = Math.min(halfW * aspect, H * 0.45);
  const ang = (r() - 0.5) * 0.5;
  const cx = W / 2 + (r() - 0.5) * 50, cy = H / 2 + (r() - 0.5) * 60;
  const j = () => (r() - 0.5) * W * 0.07;
  const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const x = sx * halfW * 0.95, y = sy * halfH * 0.9;
    return {
      x: Math.min(W - 15, Math.max(15, cx + x * Math.cos(ang) - y * Math.sin(ang) + j())),
      y: Math.min(H - 15, Math.max(15, cy + x * Math.sin(ang) + y * Math.cos(ang) + j())),
    };
  });
  const DW = 840, DH = 1188;
  // ảnh -> toạ độ giấy
  const Hinv = (() => {
    const fwd = engine.computeHomographyDstToSrc(DW, DH, quad); // giấy -> ảnh
    const [a, b, c, d, e, f, g, h, i] = fwd;
    return [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
  })();
  const n1 = makeNoise(r, 9), n2 = makeNoise(r, 130), nS = makeNoise(r, 500);
  const shAng = r() * Math.PI * 2, sc = Math.cos(shAng), ss = Math.sin(shAng);
  const data = new Uint8ClampedArray(W * H * 4);
  const SS = [0.25, 0.75];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let light = 1 + nS(x, y) * 0.12;
    if (cfg.shadow) {
      const d = (x - W / 2) * sc + (y - H / 2) * ss;
      light *= 1 - cfg.shadow / (1 + Math.exp(-d / 18));
    }
    let R = 0, G = 0, B = 0;
    for (const oy of SS) for (const ox of SS) {
      const px = x + ox, py = y + oy;
      const w = Hinv[6] * px + Hinv[7] * py + Hinv[8];
      const u = (Hinv[0] * px + Hinv[1] * py + Hinv[2]) / w, v = (Hinv[3] * px + Hinv[4] * py + Hinv[5]) / w;
      let c;
      if (u >= 0 && u <= DW && v >= 0 && v <= DH) {
        let p = cfg.paper;
        const row = Math.floor(v / 30), inRow = v % 30;
        if (v > 90 && v < 1100 && u > 80 && u < 760 && inRow > 9 && inRow < 22 && (Math.floor(u / 7) * 31 + row * 17) % 5 < 3 && row % 9) p *= 0.3;
        if (cfg.frame) {
          const m = Math.min(u - 50, DW - 50 - u, v - 50, DH - 50 - v);
          if (m > 0 && m < 6) p = cfg.paper * 0.25;
          if (u > 90 && u < 420 && v > 120 && v < 480) p = cfg.paper * 0.3;
        }
        c = [p, p * 0.985, p * 0.955];
      } else {
        const g = n1(x * 0.25, y) * cfg.grain + n2(x, y) * cfg.grain;
        c = cfg.bg.map((k) => k + g);
        if (cfg.checker && ((Math.floor(x / 90) + Math.floor(y / 90)) & 1)) c = [200, 60, 60];
      }
      R += c[0]; G += c[1]; B += c[2];
    }
    const nz = (r() - 0.5) * 2 * (cfg.noise || 3), i = (y * W + x) * 4;
    data[i] = (R / 4) * light + nz; data[i + 1] = (G / 4) * light + nz; data[i + 2] = (B / 4) * light + nz; data[i + 3] = 255;
  }
  return { data, quad };
}

// Thu nhỏ trung bình vùng, giống drawImage của trình duyệt
function shrink(src, maxDim) {
  const s = maxDim / Math.max(W, H), w = Math.round(W * s), h = Math.round(H * s);
  const o = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x / s), x1 = Math.max(x0 + 1, Math.floor((x + 1) / s)), y0 = Math.floor(y / s), y1 = Math.max(y0 + 1, Math.floor((y + 1) / s));
    const a = [0, 0, 0]; let c = 0;
    for (let yy = y0; yy < y1 && yy < H; yy++) for (let xx = x0; xx < x1 && xx < W; xx++) { const i = (yy * W + xx) * 4; a[0] += src[i]; a[1] += src[i + 1]; a[2] += src[i + 2]; c++; }
    const k = (y * w + x) * 4; o[k] = a[0] / c; o[k + 1] = a[1] / c; o[k + 2] = a[2] / c; o[k + 3] = 255;
  }
  return { data: o, w, h };
}

function runScene(name, N, verbose) {
  const cfg = SCENES[name], errs = [], ms = [], notes = [];
  let ok = 0;
  for (let s = 1; s <= N; s++) {
    const { data, quad } = renderScene(cfg, s);
    const small = shrink(data, 360);
    const t = performance.now();
    let det = engine.detectDocumentCornersFromRgba(small.data, small.w, small.h);
    ms.push(performance.now() - t);
    if (det.detected && engine.refineCornersFromRgba) det = { ...det, corners: engine.refineCornersFromRgba(data, W, H, det.corners) };
    let worst = 1;
    if (det.detected) {
      const e = quad.map((q) => Math.min(...det.corners.map((c) => Math.hypot(c.x * W - q.x, c.y * H - q.y))) / H);
      worst = Math.max(...e);
      if (worst < 0.03) { ok++; errs.push(...e); }
    }
    if (verbose && worst >= 0.03) notes.push(`   hỏng ${name} #${s} detected=${det.detected} lệch=${worst.toFixed(3)} conf=${det.confidence}`);
  }
  return { name, ok, N, errs, ms, notes };
}

if (!isMainThread) {
  parentPort.on('message', (name) => parentPort.postMessage(runScene(name, workerData.N, workerData.verbose)));
} else {
  const N = Number(process.argv[2] || 10), verbose = Boolean(process.argv[3]);
  const names = Object.keys(SCENES), queue = [...names], results = {};
  // Chừa lại 2 nhân để máy không bị đơ
  const threads = Math.max(1, Math.min(names.length, os.cpus().length - 2));
  await Promise.all(Array.from({ length: threads }, () => new Promise((resolve, reject) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { out, N, verbose } });
    const next = () => { const n = queue.shift(); if (n) w.postMessage(n); else w.terminate().then(resolve); };
    w.on('message', (r) => { results[r.name] = r; next(); });
    w.on('error', reject);
    next();
  })));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const all = names.map((n) => results[n]);
  for (const r of all) {
    console.log(r.name.padEnd(32), `${r.ok}/${r.N}`.padEnd(7), r.errs.length ? (mean(r.errs) * 100).toFixed(3) : '-');
    r.notes.forEach((n) => console.log(n));
  }
  const ms = all.flatMap((r) => r.ms).sort((a, b) => a - b);
  console.log(`TỔNG: ${all.reduce((a, r) => a + r.ok, 0)}/${N * all.length} đúng | sai số TB ${(mean(all.flatMap((r) => r.errs)) * 100).toFixed(3)}% cạnh dài | ${ms[ms.length >> 1].toFixed(0)} ms/khung`);
}
