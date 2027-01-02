/**
 * Lõi xử lý ảnh thuần số học (không phụ thuộc DOM) để chạy được cả trong trình duyệt,
 * WebView Android và script kiểm thử Node.
 */
import type {
  FilterAdjustments,
  FilterMode,
  Point2D,
  QuadCorners,
} from '../types/scanner';

type Pixels = Uint8ClampedArray;
type Line = { a: number; b: number; c: number };

/* ------------------------------------------------------------------ */
/* Hình học                                                            */
/* ------------------------------------------------------------------ */

/** Solves 8x8 linear system Ax = b via Gaussian elimination with partial pivoting. */
function solveLinear8(A: number[][], b: number[]): number[] {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[maxRow][col])) maxRow = row;
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-10) continue;
    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) M[row][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

/** Computes inverse homography matrix mapping dst (u,v) -> src (x,y). */
export function computeHomographyDstToSrc(
  dstW: number,
  dstH: number,
  srcPts: Point2D[]
): number[] {
  const dstPts: Point2D[] = [
    { x: 0, y: 0 },
    { x: dstW, y: 0 },
    { x: dstW, y: dstH },
    { x: 0, y: dstH },
  ];
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x: u, y: v } = dstPts[i];
    const { x, y } = srcPts[i];
    A.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    b.push(y);
  }
  const h = solveLinear8(A, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function invert3x3(m: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m;
  return [
    e * i - f * h, c * h - b * i, b * f - c * e,
    f * g - d * i, a * i - c * g, c * d - a * f,
    d * h - e * g, b * g - a * h, a * e - b * d,
  ];
}

export function applyHomography(m: number[], p: Point2D): Point2D {
  const w = m[6] * p.x + m[7] * p.y + m[8];
  return {
    x: (m[0] * p.x + m[1] * p.y + m[2]) / w,
    y: (m[3] * p.x + m[4] * p.y + m[5]) / w,
  };
}

/* ------------------------------------------------------------------ */
/* Tinh chỉnh 4 góc ở độ phân giải cao                                  */
/* ------------------------------------------------------------------ */

function fitLine(pts: Point2D[]): Line | null {
  if (pts.length < 2) return null;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
    sxy += (p.x - mx) * (p.y - my);
  }
  if (sxx + syy < 1e-4) return null;
  const t = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const a = -Math.sin(t);
  const b = Math.cos(t);
  return { a, b, c: -(a * mx + b * my) };
}

/**
 * Bộ dò ban đầu chạy trên ảnh 360px nên góc lệch vài chục px so với ảnh 12MP.
 * Hàm này dò lại từng mép giấy trên ảnh lớn, khớp đường thẳng (loại điểm nhiễu)
 * rồi giao các mép để lấy góc chính xác.
 */
export function refineCornersFromRgba(
  data: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  corners: QuadCorners
): QuadCorners {
  const maxDim = Math.max(w, h);
  const win = Math.max(5, maxDim * 0.013);
  const gap = Math.max(1.5, maxDim / 700);
  const pts = corners.map((c) => ({ x: c.x * w, y: c.y * h }));
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;

  const sample = (x: number, y: number, out: Float64Array) => {
    const ix = x < 0 ? 0 : x >= w ? w - 1 : x | 0;
    const iy = y < 0 ? 0 : y >= h ? h - 1 : y | 0;
    const i = (iy * w + ix) * 4;
    out[0] += data[i];
    out[1] += data[i + 1];
    out[2] += data[i + 2];
  };

  const lines: Line[] = [];
  const pa = new Float64Array(3);
  const pb = new Float64Array(3);
  for (let s = 0; s < 4; s++) {
    const a = pts[s];
    const b = pts[(s + 1) % 4];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const fallback = fitLine([a, b]);
    if (!fallback || len < 20) return corners;
    const tx = (b.x - a.x) / len;
    const ty = (b.y - a.y) / len;
    let nx = -ty;
    let ny = tx;
    if (((a.x + b.x) / 2 - cx) * nx + ((a.y + b.y) / 2 - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    const hits: Point2D[] = [];
    const N = 72;
    for (let k = 0; k < N; k++) {
      const t = 0.05 + (0.9 * k) / (N - 1);
      const bx = a.x + (b.x - a.x) * t;
      const by = a.y + (b.y - a.y) * t;
      let best = 0;
      let bestOff = 0;
      for (let off = -win; off <= win; off += 1) {
        const ex = bx + nx * off;
        const ey = by + ny * off;
        if (ex < 3 || ey < 3 || ex > w - 4 || ey > h - 4) continue;
        pa.fill(0);
        pb.fill(0);
        // Trung bình 5 điểm dọc mép x 2 điểm theo pháp tuyến để khử nhiễu
        for (let q = -2; q <= 2; q++) {
          const ox = tx * q * gap;
          const oy = ty * q * gap;
          for (let m = 1; m <= 2; m++) {
            sample(ex - nx * gap * m + ox, ey - ny * gap * m + oy, pa);
            sample(ex + nx * gap * m + ox, ey + ny * gap * m + oy, pb);
          }
        }
        const d =
          Math.abs(pa[0] - pb[0]) + Math.abs(pa[1] - pb[1]) + Math.abs(pa[2] - pb[2]);
        const weighted = d * (1 - 0.35 * (Math.abs(off) / win));
        if (weighted > best) {
          best = weighted;
          bestOff = off;
        }
      }
      if (best / 30 >= 5) hits.push({ x: bx + nx * bestOff, y: by + ny * bestOff });
    }

    // RANSAC tất định: thử mọi cặp điểm cách xa nhau
    const tol = Math.max(1.2, maxDim / 900);
    let bestIn: Point2D[] = [];
    for (let i = 0; i < hits.length; i += 2) {
      for (let j = i + 10; j < hits.length; j += 3) {
        const l = fitLine([hits[i], hits[j]]);
        if (!l) continue;
        const inl = hits.filter((p) => Math.abs(l.a * p.x + l.b * p.y + l.c) <= tol);
        if (inl.length > bestIn.length) bestIn = inl;
      }
    }
    const fitted = bestIn.length >= N * 0.33 ? fitLine(bestIn) : null;
    lines.push(fitted || fallback);
  }

  const out: Point2D[] = [];
  for (let i = 0; i < 4; i++) {
    const l1 = lines[(i + 3) % 4];
    const l2 = lines[i];
    const det = l1.a * l2.b - l2.a * l1.b;
    if (Math.abs(det) < 1e-4) return corners;
    const x = (l1.b * l2.c - l2.b * l1.c) / det;
    const y = (l2.a * l1.c - l1.a * l2.c) / det;
    if (Math.hypot(x - pts[i].x, y - pts[i].y) > win * 2) {
      out.push({ ...corners[i] });
    } else {
      out.push({ x: Math.max(0, Math.min(1, x / w)), y: Math.max(0, Math.min(1, y / h)) });
    }
  }
  return out as QuadCorners;
}

/* ------------------------------------------------------------------ */
/* Nắn phẳng phối cảnh                                                 */
/* ------------------------------------------------------------------ */

/** Nắn tứ giác về hình chữ nhật. Lấy mẫu 2x2 khi phải thu nhỏ để chữ không bị răng cưa. */
export function warpRgba(
  src: Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number,
  pxCorners: Point2D[],
  dst: Pixels,
  outW: number,
  outH: number
): void {
  const H = computeHomographyDstToSrc(outW, outH, pxCorners);
  const side = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);
  const minify = Math.max(
    Math.max(side(pxCorners[0], pxCorners[1]), side(pxCorners[3], pxCorners[2])) / outW,
    Math.max(side(pxCorners[0], pxCorners[3]), side(pxCorners[1], pxCorners[2])) / outH
  );
  const grid = minify > 2.4 ? 3 : minify > 1.2 ? 2 : 1;
  const taps = grid * grid;
  const maxX = srcW - 1.001;
  const maxY = srcH - 1.001;
  const stride = srcW * 4;

  for (let v = 0; v < outH; v++) {
    for (let u = 0; u < outW; u++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = 0; k < taps; k++) {
        const uu = u + ((k % grid) + 0.5) / grid;
        const vv = v + (((k / grid) | 0) + 0.5) / grid;
        const inv = 1 / (H[6] * uu + H[7] * vv + H[8]);
        let sx = (H[0] * uu + H[1] * vv + H[2]) * inv - 0.5;
        let sy = (H[3] * uu + H[4] * vv + H[5]) * inv - 0.5;
        sx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
        sy = sy < 0 ? 0 : sy > maxY ? maxY : sy;
        const x0 = sx | 0;
        const y0 = sy | 0;
        const fx = sx - x0;
        const fy = sy - y0;
        const w11 = fx * fy;
        const w10 = fx - w11;
        const w01 = fy - w11;
        const w00 = 1 - fx - w01;
        const i = y0 * stride + x0 * 4;
        const j = i + stride;
        r += src[i] * w00 + src[i + 4] * w10 + src[j] * w01 + src[j + 4] * w11;
        g += src[i + 1] * w00 + src[i + 5] * w10 + src[j + 1] * w01 + src[j + 5] * w11;
        b += src[i + 2] * w00 + src[i + 6] * w10 + src[j + 2] * w01 + src[j + 6] * w11;
      }
      const o = (v * outW + u) * 4;
      dst[o] = r / taps;
      dst[o + 1] = g / taps;
      dst[o + 2] = b / taps;
      dst[o + 3] = 255;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Ước lượng nền giấy + bộ lọc                                          */
/* ------------------------------------------------------------------ */

interface Background {
  gw: number;
  gh: number;
  cell: number;
  rgb: Float32Array; // gw * gh * 3
}

function slideExtreme(src: Float32Array, gw: number, gh: number, r: number, max: boolean): Float32Array {
  const pick = max ? Math.max : Math.min;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let m = src[y * gw + x];
      for (let k = Math.max(0, x - r); k <= Math.min(gw - 1, x + r); k++) m = pick(m, src[y * gw + k]);
      tmp[y * gw + x] = m;
    }
  }
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let m = tmp[y * gw + x];
      for (let k = Math.max(0, y - r); k <= Math.min(gh - 1, y + r); k++) m = pick(m, tmp[k * gw + x]);
      out[y * gw + x] = m;
    }
  }
  return out;
}

const closing = (s: Float32Array, gw: number, gh: number, r: number) =>
  slideExtreme(slideExtreme(s, gw, gh, r, true), gw, gh, r, false);

function smoothGrid(s: Float32Array, gw: number, gh: number): Float32Array {
  const out = new Float32Array(s.length);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let sum = 0;
      let c = 0;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(gh - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(gw - 1, x + 1); xx++) {
          sum += s[yy * gw + xx];
          c++;
        }
      }
      out[y * gw + x] = sum / c;
    }
  }
  return out;
}

/**
 * Ước lượng màu giấy (gồm cả bóng đổ) trên lưới thô ~130 ô.
 * - Mỗi ô lấy màu của nhóm điểm sáng nhất => bỏ qua nét chữ.
 * - "Closing" nhỏ lấp chữ đậm; "closing" lớn chỉ áp dụng cho vùng rất tối hoặc có màu
 *   (con dấu, ảnh thẻ, logo) để chúng không bị coi là nền rồi tẩy trắng.
 */
function estimateBackground(data: Pixels, w: number, h: number): Background {
  const maxDim = Math.max(w, h);
  const cell = Math.max(2, Math.round(maxDim / 130));
  const gw = Math.ceil(w / cell);
  const gh = Math.ceil(h / cell);
  const ch = [0, 1, 2].map(() => new Float32Array(gw * gh));
  const step = Math.max(1, Math.floor(cell / 7));
  const hist = new Uint16Array(256);

  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      hist.fill(0);
      const x1 = Math.min(w, (gx + 1) * cell);
      const y1 = Math.min(h, (gy + 1) * cell);
      let count = 0;
      for (let y = gy * cell; y < y1; y += step) {
        for (let x = gx * cell; x < x1; x += step) {
          const i = (y * w + x) * 4;
          hist[(data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8]++;
          count++;
        }
      }
      let need = Math.max(1, count * 0.35);
      let t = 255;
      while (t > 0 && need > hist[t]) need -= hist[t--];
      let r = 0;
      let g = 0;
      let b = 0;
      let c = 0;
      for (let y = gy * cell; y < y1; y += step) {
        for (let x = gx * cell; x < x1; x += step) {
          const i = (y * w + x) * 4;
          if ((data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8 >= t) {
            r += data[i];
            g += data[i + 1];
            b += data[i + 2];
            c++;
          }
        }
      }
      const o = gy * gw + gx;
      ch[0][o] = r / c;
      ch[1][o] = g / c;
      ch[2][o] = b / c;
    }
  }

  const small = ch.map((s) => closing(s, gw, gh, 3));
  const large = ch.map((s) => closing(s, gw, gh, 13));
  const rgb = new Float32Array(gw * gh * 3);
  const merged = [0, 1, 2].map(() => new Float32Array(gw * gh));
  for (let i = 0; i < gw * gh; i++) {
    const ratios = [0, 1, 2].map((c) => small[c][i] / Math.max(1, large[c][i]));
    const lo = Math.min(...ratios);
    const hi = Math.max(...ratios);
    // Tối hơn 45% so với giấy quanh nó, hoặc lệch màu rõ => là nội dung chứ không phải bóng
    const dark = Math.max(0, Math.min(1, (0.55 - hi) / 0.15));
    const tinted = Math.max(0, Math.min(1, (1 - lo / Math.max(0.01, hi) - 0.1) / 0.1));
    const k = Math.max(dark, tinted);
    for (let c = 0; c < 3; c++) merged[c][i] = small[c][i] + (large[c][i] - small[c][i]) * k;
  }
  for (let c = 0; c < 3; c++) {
    const sm = smoothGrid(merged[c], gw, gh);
    for (let i = 0; i < gw * gh; i++) rgb[i * 3 + c] = Math.max(24, sm[i]);
  }
  return { gw, gh, cell, rgb };
}

/** Nội suy nền cho một hàng điểm ảnh vào `row` (w * 3). */
function backgroundRow(bg: Background, y: number, w: number, row: Float32Array): void {
  const { gw, gh, cell, rgb } = bg;
  const gyf = Math.max(0, Math.min(gh - 1, (y + 0.5) / cell - 0.5));
  const gy = Math.min(gh - 1, gyf | 0);
  const gy1 = Math.min(gh - 1, gy + 1);
  const fy = gyf - gy;
  for (let x = 0; x < w; x++) {
    const gxf = Math.max(0, Math.min(gw - 1, (x + 0.5) / cell - 0.5));
    const gx = gxf | 0;
    const gx1 = gx + 1 < gw ? gx + 1 : gx;
    const fx = gxf - gx;
    const a = (gy * gw + gx) * 3;
    const b = (gy * gw + gx1) * 3;
    const c = (gy1 * gw + gx) * 3;
    const d = (gy1 * gw + gx1) * 3;
    for (let k = 0; k < 3; k++) {
      const top = rgb[a + k] + (rgb[b + k] - rgb[a + k]) * fx;
      const bot = rgb[c + k] + (rgb[d + k] - rgb[c + k]) * fx;
      row[x * 3 + k] = top + (bot - top) * fy;
    }
  }
}

/** Mức đen của mực (tỉ lệ so với giấy) để chữ nhạt vẫn được kéo về đậm. */
function estimateInkLevel(data: Pixels, w: number, h: number, bg: Background): number {
  const hist = new Uint32Array(128);
  const row = new Float32Array(w * 3);
  const step = Math.max(1, Math.floor(Math.max(w, h) / 700));
  for (let y = 0; y < h; y += step) {
    backgroundRow(bg, y, w, row);
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      const l = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      const b = row[x * 3] * 0.299 + row[x * 3 + 1] * 0.587 + row[x * 3 + 2] * 0.114;
      const q = l / b;
      if (q < 0.72) hist[(q * 127) | 0]++;
    }
  }
  let total = 0;
  for (const c of hist) total += c;
  if (total < 40) return 0.25;
  let acc = 0;
  for (let t = 0; t < 128; t++) {
    acc += hist[t];
    if (acc >= total * 0.2) return Math.max(0.06, Math.min(0.45, t / 127));
  }
  return 0.25;
}

/** Áp bộ lọc trực tiếp lên vùng nhớ RGBA. */
export function enhanceRgba(
  data: Pixels,
  w: number,
  h: number,
  filter: FilterMode,
  adj: FilterAdjustments
): void {
  // Bảng tra cho thanh chỉnh sáng / tương phản
  const bright = adj.brightness * 1.4;
  const cf =
    (259 * (adj.contrast * 1.6 + 255)) / (255 * (259 - adj.contrast * 1.6));
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = cf * (i + bright - 128) + 128;
  // Nền đã tẩy trắng phải luôn trắng khi chỉ tăng tương phản
  const q = (v: number) => lut[v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0];

  if (filter === 'original') {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = lut[data[i]];
      data[i + 1] = lut[data[i + 1]];
      data[i + 2] = lut[data[i + 2]];
    }
  } else {
    const bg = estimateBackground(data, w, h);
    const ink = filter === 'lighten' ? 0 : estimateInkLevel(data, w, h, bg);
    const row = new Float32Array(w * 3);
    const white = 0.9;
    const black = ink * 0.8;
    const span = white - black;
    // Ngưỡng đủ cao để chữ mờ / bút chì không bị đứt nét
    const mid = Math.max(0.79, ink + (0.93 - ink) * 0.62);

    for (let y = 0; y < h; y++) {
      backgroundRow(bg, y, w, row);
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const br = row[x * 3];
        const bgG = row[x * 3 + 1];
        const bb = row[x * 3 + 2];
        let r = data[i] / br;
        let g = data[i + 1] / bgG;
        let b = data[i + 2] / bb;

        if (filter === 'magic_color') {
          const l = r * 0.299 + g * 0.587 + b * 0.114;
          let t = (l - black) / span;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          // Đường cong chữ S nhẹ: nền trắng hẳn, mực đậm hơn
          const s = t * t * (3 - 2 * t) * 0.55 + t * 0.45;
          const mx = Math.max(r, g, b);
          const chroma = mx - Math.min(r, g, b);
          // Tăng màu dấu đỏ / mực xanh, khử ám màu của mực đen và giấy
          const sat = chroma < 0.07 ? chroma / 0.07 : Math.min(1.45, 1 + (chroma - 0.07) * 2.2);
          r = (s + (r - l) * sat) * 255;
          g = (s + (g - l) * sat) * 255;
          b = (s + (b - l) * sat) * 255;
        } else if (filter === 'lighten') {
          // Xóa bóng, giữ nguyên tông màu tự nhiên
          const lb = br * 0.299 + bgG * 0.587 + bb * 0.114;
          const keep = 0.25;
          r = r * 250 * (1 - keep * (1 - br / lb));
          g = g * 250 * (1 - keep * (1 - bgG / lb));
          b = b * 250 * (1 - keep * (1 - bb / lb));
        } else {
          const l = r * 0.299 + g * 0.587 + b * 0.114;
          let t: number;
          if (filter === 'bw_sharp') {
            t = (l - (mid - 0.08)) / 0.15;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            t = t * t * (3 - 2 * t);
          } else {
            t = (l - black) / span;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
          }
          r = g = b = t * 255;
        }
        data[i] = q(r);
        data[i + 1] = q(g);
        data[i + 2] = q(b);
      }
    }
  }

  sharpenRgba(data, w, h, (adj.sharpness / 100) * 0.9);
}

/** Unsharp mask trên độ sáng (không gây viền màu), chỉ giữ 3 hàng đệm thay vì nhân đôi ảnh. */
function sharpenRgba(data: Pixels, w: number, h: number, strength: number): void {
  const d = Math.max(1, Math.round(Math.max(w, h) / 2200));
  if (strength <= 0.02 || w <= d * 2 || h <= d * 2) return;
  const size = d * 2 + 1;
  const rows = Array.from({ length: size }, () => new Float32Array(w));
  const load = (y: number) => {
    const r = rows[y % size];
    for (let x = 0, i = y * w * 4; x < w; x++, i += 4) {
      r[x] = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    }
  };
  for (let y = 0; y < d * 2; y++) load(y);
  for (let y = d; y < h - d; y++) {
    load(y + d);
    const up = rows[(y - d) % size];
    const cur = rows[y % size];
    const dn = rows[(y + d) % size];
    for (let x = d, i = (y * w + d) * 4; x < w - d; x++, i += 4) {
      const e = (cur[x] - (cur[x - d] + cur[x + d] + up[x] + dn[x]) * 0.25) * strength;
      if (e > 0.5 || e < -0.5) {
        data[i] += e;
        data[i + 1] += e;
        data[i + 2] += e;
      }
    }
  }
}
