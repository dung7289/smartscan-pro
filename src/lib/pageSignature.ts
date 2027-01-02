import type { QuadCorners } from '../types/scanner';
import { warpRgba } from './imageCore';

const W = 72;
const H = 100;
/** Độ lệch tối đa (ô) được phép giữa hai lần dò góc. */
const SHIFT = 2;
let scratch: HTMLCanvasElement | null = null;

function boxMean(g: Float32Array, w: number, h: number, r: number): Float32Array {
  const sat = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += g[y * w + x];
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Float32Array(g.length);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const sum =
        sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0];
      out[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/** Chuẩn hóa độ sáng theo vùng: bỏ bóng đổ, chỉ giữ bố cục chữ và hình. */
export function signatureFromRgba(rgba: ArrayLike<number>, w = W, h = H): Float32Array {
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) {
    g[i] = rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114;
  }
  const fine = boxMean(g, w, h, 1);
  const coarse = boxMean(g, w, h, 9);
  const out = new Float32Array(g.length);
  let mean = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      // Bỏ viền ngoài: hay lẫn mặt bàn khi góc dò lệch nhẹ
      const edge = x < 4 || y < 4 || x >= w - 4 || y >= h - 4;
      const v = edge ? 0 : fine[i] / Math.max(20, coarse[i]) - 1;
      out[y * w + x] = v;
      mean += v;
    }
  }
  mean /= out.length;
  let norm = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] -= mean;
    norm += out[i] * out[i];
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

/** Dấu vân bố cục của trang giấy nằm trong 4 góc đã dò. */
export function pageSignature(video: HTMLVideoElement, quad: QuadCorners): Float32Array | null {
  const k = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
  const w = Math.round(video.videoWidth * k);
  const h = Math.round(video.videoHeight * k);
  if (!w || !h) return null;
  scratch ??= document.createElement('canvas');
  if (scratch.width !== w || scratch.height !== h) {
    scratch.width = w;
    scratch.height = h;
  }
  const ctx = scratch.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(video, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h).data;
  const dst = new Uint8ClampedArray(W * H * 4);
  warpRgba(src, w, h, quad.map((c) => ({ x: c.x * w, y: c.y * h })), dst, W, H);
  return signatureFromRgba(dst);
}

const BLOCK = 12;
const BLOCK_MATCH = 0.6;

/**
 * Tỉ lệ các ô có chữ trùng nhau giữa hai trang (0..1). So từng ô thay vì cả trang, nên hai tờ
 * cùng mẫu biểu, cùng tiêu đề và con dấu vẫn được nhận ra là khác nhau ở phần nội dung.
 */
export function signatureSimilarity(a: Float32Array, b: Float32Array): number {
  const energyFloor = (0.15 * BLOCK * BLOCK) / (W * H);
  let inked = 0;
  let matched = 0;
  for (let by = SHIFT + 2; by + BLOCK <= H - SHIFT - 2; by += BLOCK) {
    for (let bx = SHIFT + 2; bx + BLOCK <= W - SHIFT - 2; bx += BLOCK) {
      let ea = 0;
      let eb0 = 0;
      for (let y = by; y < by + BLOCK; y++) {
        for (let x = bx; x < bx + BLOCK; x++) {
          ea += a[y * W + x] ** 2;
          eb0 += b[y * W + x] ** 2;
        }
      }
      if (Math.max(ea, eb0) < energyFloor) continue;
      inked++;
      let best = 0;
      for (let dy = -SHIFT; dy <= SHIFT; dy++) {
        for (let dx = -SHIFT; dx <= SHIFT; dx++) {
          let sum = 0;
          let eb = 0;
          for (let y = by; y < by + BLOCK; y++) {
            for (let x = bx; x < bx + BLOCK; x++) {
              const v = b[(y + dy) * W + x + dx];
              sum += a[y * W + x] * v;
              eb += v * v;
            }
          }
          best = Math.max(best, sum / (Math.sqrt(ea * eb) || 1));
        }
      }
      if (best >= BLOCK_MATCH) matched++;
    }
  }
  return inked === 0 ? 1 : matched / inked;
}
