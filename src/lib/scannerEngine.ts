import { estimateRectAspectRatio } from './paperSizes';
import {
  computeHomographyDstToSrc,
  enhanceRgba,
  invert3x3,
  refineCornersFromRgba,
  warpRgba,
} from './imageCore';
import type {
  FilterAdjustments,
  FilterMode,
  PageRotation,
  Point2D,
  QuadCorners,
} from '../types/scanner';

export const DEFAULT_CORNERS: QuadCorners = [
  { x: 0.08, y: 0.08 },
  { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 },
  { x: 0.08, y: 0.92 },
];

export const FULL_CORNERS: QuadCorners = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

/**
 * Orders 4 arbitrary 2D points into [TopLeft, TopRight, BottomRight, BottomLeft].
 * Uses outward edge normal (most-upward edge = Top edge TL->TR) so ordering stays
 * exact across arbitrary document aspect ratios and tilt angles up to ±45°.
 */
export function orderCorners(pts: Point2D[]): QuadCorners {
  if (pts.length !== 4) return DEFAULT_CORNERS;
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) * 0.25;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25;

  // Sort clockwise in screen space (y down => positive angle goes clockwise)
  const cw = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );

  // Pick the edge whose outward unit normal points most strongly upward (smallest ny)
  let topEdgeIdx = 0;
  let minOutNy = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = cw[i];
    const b = cw[(i + 1) % 4];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey) || 1;
    // Two perpendicular unit normals; pick the outward one relative to centroid
    let nx = ey / len;
    let ny = -ex / len;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    if ((mx - cx) * nx + (my - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    if (ny < minOutNy - 1e-4) {
      minOutNy = ny;
      topEdgeIdx = i;
    } else if (Math.abs(ny - minOutNy) <= 1e-4 && mx < (cw[topEdgeIdx].x + cw[(topEdgeIdx + 1) % 4].x) * 0.5) {
      topEdgeIdx = i;
    }
  }

  return [
    cw[topEdgeIdx],
    cw[(topEdgeIdx + 1) % 4],
    cw[(topEdgeIdx + 2) % 4],
    cw[(topEdgeIdx + 3) % 4],
  ];
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function polygonArea(pts: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    area += p.x * q.y - q.x * p.y;
  }
  return Math.abs(area) * 0.5;
}

function convexHull(points: Point2D[]): Point2D[] {
  if (points.length <= 3) return points;
  const pts = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Point2D, a: Point2D, b: Point2D) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point2D[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function perpDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
}

function rdpClosed(ring: Point2D[], epsilon: number): Point2D[] {
  if (ring.length <= 4) return ring;
  // Split ring at farthest pair of points
  let idxA = 0;
  let idxB = Math.floor(ring.length / 2);
  let maxD = -1;
  const step = Math.max(1, Math.floor(ring.length / 36));
  for (let i = 0; i < ring.length; i += step) {
    for (let j = i + 1; j < ring.length; j += step) {
      const d = (ring[i].x - ring[j].x) ** 2 + (ring[i].y - ring[j].y) ** 2;
      if (d > maxD) {
        maxD = d;
        idxA = i;
        idxB = j;
      }
    }
  }

  const rdpOpen = (pts: Point2D[]): Point2D[] => {
    if (pts.length <= 2) return pts;
    let bestIdx = 0;
    let bestD = 0;
    const first = pts[0];
    const last = pts[pts.length - 1];
    for (let i = 1; i < pts.length - 1; i++) {
      const d = perpDist(pts[i], first, last);
      if (d > bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestD > epsilon) {
      const left = rdpOpen(pts.slice(0, bestIdx + 1));
      const right = rdpOpen(pts.slice(bestIdx));
      return left.slice(0, -1).concat(right);
    }
    return [first, last];
  };

  const part1 = ring.slice(idxA, idxB + 1);
  const part2 = ring.slice(idxB).concat(ring.slice(0, idxA + 1));
  const s1 = rdpOpen(part1);
  const s2 = rdpOpen(part2);
  return s1.slice(0, -1).concat(s2.slice(0, -1));
}

/**
 * Fits a straight line (a*x + b*y + c = 0) via 2D PCA (least-squares perpendicular distance)
 * to a set of hull points belonging to one side of a document quad.
 */
function fitLinePCA(pts: Point2D[]): { a: number; b: number; c: number } | null {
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
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  if (sxx + syy < 1e-4) return null;

  // Normal corresponds to eigenvector of smallest eigenvalue of covariance matrix
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const nx = -Math.sin(theta);
  const ny = Math.cos(theta);
  return { a: nx, b: ny, c: -(nx * mx + ny * my) };
}

function intersectLines(
  l1: { a: number; b: number; c: number },
  l2: { a: number; b: number; c: number }
): Point2D | null {
  const det = l1.a * l2.b - l2.a * l1.b;
  if (Math.abs(det) < 1e-4) return null;
  return {
    x: (l1.b * l2.c - l2.b * l1.c) / det,
    y: (l2.a * l1.c - l1.a * l2.c) / det,
  };
}

/**
 * Refines a rough 4-point quad by fitting straight lines along each side of the hull
 * and intersecting adjacent lines (recovers sharp corners even if paper corners are curled).
 */
function refineQuadByEdgeLines(
  quad: QuadCorners,
  hull: Point2D[],
  w: number,
  h: number
): QuadCorners | null {
  const sideBuckets: Point2D[][] = [[], [], [], []];
  const maxDist = Math.max(4, Math.min(w, h) * 0.04);

  for (const p of hull) {
    let bestSide = -1;
    let bestD = maxDist;
    for (let s = 0; s < 4; s++) {
      const a = quad[s];
      const b = quad[(s + 1) % 4];
      const d = perpDist(p, a, b);
      // Ignore points very close to corners so rounded corners don't tilt the line fit
      const dA = Math.hypot(p.x - a.x, p.y - a.y);
      const dB = Math.hypot(p.x - b.x, p.y - b.y);
      const sideLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (d < bestD && dA > sideLen * 0.08 && dB > sideLen * 0.08) {
        bestD = d;
        bestSide = s;
      }
    }
    if (bestSide >= 0) sideBuckets[bestSide].push(p);
  }

  const lines = sideBuckets.map((pts, s) =>
    pts.length >= 3 ? fitLinePCA(pts) : fitLinePCA([quad[s], quad[(s + 1) % 4]])
  );
  if (lines.some((l) => l === null)) return null;

  const refined: Point2D[] = [];
  for (let i = 0; i < 4; i++) {
    const inter = intersectLines(lines[(i + 3) % 4]!, lines[i]!);
    if (!inter) return null;
    // Reject wild intersections far outside the original corner or image frame
    const jump = Math.hypot(inter.x - quad[i].x, inter.y - quad[i].y);
    if (
      jump > Math.min(w, h) * 0.14 ||
      inter.x < -w * 0.05 ||
      inter.x > w * 1.05 ||
      inter.y < -h * 0.05 ||
      inter.y > h * 1.05
    ) {
      return null;
    }
    refined.push({
      x: Math.max(0, Math.min(w, inter.x)),
      y: Math.max(0, Math.min(h, inter.y)),
    });
  }

  const ordered = orderCorners(refined);
  return isValidQuadAngles(ordered) ? ordered : null;
}

/**
 * Fits 4 dominant edges on a hull/point set by rotating coordinate axes and finding extremal quad.
 */
function findBestQuadFromHull(hull: Point2D[], w: number, h: number): QuadCorners[] {
  const candidates: QuadCorners[] = [];
  if (hull.length < 4) return candidates;

  // Compute perimeter for epsilon sweep
  let perim = 0;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i];
    const q = hull[(i + 1) % hull.length];
    perim += Math.hypot(q.x - p.x, q.y - p.y);
  }

  const pushUniqueQuad = (raw: Point2D[]) => {
    const ordered = orderCorners(raw);
    if (!isPlausibleDocumentQuad(ordered)) return;
    candidates.push(ordered);
    const refined = refineQuadByEdgeLines(ordered, hull, w, h);
    if (refined && isPlausibleDocumentQuad(refined)) candidates.push(refined);
  };

  for (let frac = 0.014; frac <= 0.12; frac += 0.018) {
    const approx = rdpClosed(hull, perim * frac);
    if (approx.length === 4) {
      pushUniqueQuad(approx);
    }
  }

  // Rotating Calipers: find the minimum-area oriented bounding rectangle across 0°..87° (step 3°)
  // This ALWAYS yields 4 well-formed rectangular corners aligned with tilted paper (never triangular!).
  let minRectArea = Infinity;
  let bestCalipers: QuadCorners | null = null;
  const topRects: { area: number; quad: QuadCorners }[] = [];

  for (let deg = 0; deg < 90; deg += 3) {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    let minRx = Infinity, maxRx = -Infinity;
    let minRy = Infinity, maxRy = -Infinity;
    for (const p of hull) {
      const rx = p.x * cos + p.y * sin;
      const ry = -p.x * sin + p.y * cos;
      if (rx < minRx) minRx = rx;
      if (rx > maxRx) maxRx = rx;
      if (ry < minRy) minRy = ry;
      if (ry > maxRy) maxRy = ry;
    }

    const area = (maxRx - minRx) * (maxRy - minRy);
    if (area <= 0) continue;

    // Back-project 4 corners into image coords (clamped slightly inside frame)
    const toImg = (rx: number, ry: number): Point2D => ({
      x: Math.max(0, Math.min(w - 1, rx * cos - ry * sin)),
      y: Math.max(0, Math.min(h - 1, rx * sin + ry * cos)),
    });
    const rectQuad: QuadCorners = [
      toImg(minRx, minRy),
      toImg(maxRx, minRy),
      toImg(maxRx, maxRy),
      toImg(minRx, maxRy),
    ];

    if (area < minRectArea) {
      minRectArea = area;
      bestCalipers = rectQuad;
    }
    if (deg % 9 === 0) {
      topRects.push({ area, quad: rectQuad });
    }
  }

  if (bestCalipers) {
    pushUniqueQuad(bestCalipers);
  }
  topRects.sort((a, b) => a.area - b.area);
  for (let k = 0; k < Math.min(3, topRects.length); k++) {
    pushUniqueQuad(topRects[k].quad);
  }

  return candidates;
}

/**
 * Strictly rejects degenerate triangular / clipped-corner quads.
 * Ensures convexity, angles in [55°..125°], no stubby side, and balanced opposite sides.
 */
function isPlausibleDocumentQuad(q: QuadCorners): boolean {
  const sides = [0, 1, 2, 3].map((i) =>
    Math.hypot(q[(i + 1) % 4].x - q[i].x, q[(i + 1) % 4].y - q[i].y)
  );
  const perim = sides[0] + sides[1] + sides[2] + sides[3];
  const minSide = Math.min(...sides);
  if (minSide < 16 || perim < 64) return false;
  // No stubby clipped corner edge (< 12% of perimeter)
  if (minSide < perim * 0.12) return false;
  // Opposite sides must be reasonably balanced (prevents triangle/trapezoid collapse)
  const wRatio = Math.min(sides[0], sides[2]) / Math.max(sides[0], sides[2]);
  const hRatio = Math.min(sides[1], sides[3]) / Math.max(sides[1], sides[3]);
  if (wRatio < 0.45 || hRatio < 0.45) return false;

  // Check strict convexity and interior angles in [55°..125°] (|cosA| <= 0.58)
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const prev = q[(i + 3) % 4];
    const curr = q[i];
    const next = q[(i + 1) % 4];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 12 || l2 < 12) return false;
    const cross = v1x * v2y - v1y * v2x;
    if (Math.abs(cross) < 1e-3) return false;
    const curSign = cross > 0 ? 1 : -1;
    if (sign === 0) sign = curSign;
    else if (sign !== curSign) return false;
    const cosA = (v1x * v2x + v1y * v2y) / (l1 * l2);
    if (Math.abs(cosA) > 0.58) return false;
  }
  return true;
}

function isValidQuadAngles(q: QuadCorners): boolean {
  return isPlausibleDocumentQuad(q);
}

export { computeHomographyDstToSrc, refineCornersFromRgba };

/**
 * Tìm các đường thẳng mạnh nhất (biến đổi Hough theo hướng gradient) rồi ghép
 * 2 cặp cạnh đối diện thành tứ giác ứng viên.
 */
function houghQuads(
  gx: Float32Array,
  gy: Float32Array,
  w: number,
  h: number
): QuadCorners[] {
  const T = 90; // bước 2 độ
  const diag = Math.ceil(Math.hypot(w, h));
  const R = diag + 1; // rho từ -diag..diag, bước 2px
  const acc = new Float32Array(T * R);
  const cosT = Array.from({ length: T }, (_, t) => Math.cos((t * Math.PI) / T));
  const sinT = Array.from({ length: T }, (_, t) => Math.sin((t * Math.PI) / T));

  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      const i = y * w + x;
      const mag = Math.hypot(gx[i], gy[i]);
      if (mag < 2.2) continue;
      // Chỉ giữ đỉnh gradient theo hướng pháp tuyến
      const sx = Math.round(gx[i] / mag);
      const sy = Math.round(gy[i] / mag);
      const a = i + sy * w + sx;
      const b = i - sy * w - sx;
      if (Math.hypot(gx[a], gy[a]) > mag || Math.hypot(gx[b], gy[b]) > mag) continue;
      const th = Math.round((Math.atan2(gy[i], gx[i]) / Math.PI) * T);
      const weight = Math.min(mag, 9); // mép mờ vẫn có tiếng nói so với chữ đậm
      for (let d = -1; d <= 1; d++) {
        const t = (((th + d) % T) + T) % T;
        const rho = (x * cosT[t] + y * sinT[t] + diag) / 2;
        acc[t * R + Math.round(rho)] += weight * (d === 0 ? 1 : 0.6);
      }
    }
  }

  const lines: { t: number; rho: number }[] = [];
  const minVotes = Math.min(w, h) * 0.5;
  for (let k = 0; k < 16; k++) {
    let best = minVotes;
    let bi = -1;
    for (let i = 0; i < acc.length; i++) {
      if (acc[i] > best) {
        best = acc[i];
        bi = i;
      }
    }
    if (bi < 0) break;
    const t = Math.floor(bi / R);
    const r = bi % R;
    lines.push({ t, rho: r * 2 - diag });
    for (let dt = -4; dt <= 4; dt++) {
      const wrap = t + dt < 0 || t + dt >= T;
      const tt = (t + dt + T) % T;
      const rc = wrap ? diag - r : r;
      for (let dr = -4; dr <= 4; dr++) {
        const rr = rc + dr;
        if (rr >= 0 && rr < R) acc[tt * R + rr] = 0;
      }
    }
  }

  const angle = (a: number, b: number) => {
    const d = Math.abs(a - b) * (180 / T);
    return Math.min(d, 180 - d);
  };
  const pairs: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      if (angle(lines[i].t, lines[j].t) <= 28) pairs.push([i, j]);
    }
  }
  const cross = (i: number, j: number): Point2D | null =>
    intersectLines(
      { a: cosT[lines[i].t], b: sinT[lines[i].t], c: -lines[i].rho },
      { a: cosT[lines[j].t], b: sinT[lines[j].t], c: -lines[j].rho }
    );

  const out: { q: QuadCorners; area: number }[] = [];
  for (let p = 0; p < pairs.length; p++) {
    for (let r = p + 1; r < pairs.length; r++) {
      const [a, b] = pairs[p];
      const [c, d] = pairs[r];
      if (a === c || a === d || b === c || b === d) continue;
      if (angle(lines[a].t, lines[c].t) < 50) continue;
      const pts = [cross(a, c), cross(c, b), cross(b, d), cross(d, a)];
      if (
        pts.some(
          (pt) => !pt || pt.x < -w * 0.04 || pt.x > w * 1.04 || pt.y < -h * 0.04 || pt.y > h * 1.04
        )
      ) {
        continue;
      }
      const q = orderCorners(
        (pts as Point2D[]).map((pt) => ({
          x: Math.max(0, Math.min(w, pt.x)),
          y: Math.max(0, Math.min(h, pt.y)),
        }))
      );
      const area = polygonArea(q);
      if (area < w * h * 0.1 || !isPlausibleDocumentQuad(q)) continue;
      out.push({ q, area });
    }
  }
  return out
    .sort((m, n) => n.area - m.area)
    .slice(0, 160)
    .map((o) => o.q);
}

export interface DetectionOutcome {
  detected: boolean;
  confidence: number;
  corners: QuadCorners;
}

/**
 * Core document corner detection operating directly on RGBA pixel data (usable in both browser & Node tests).
 */
export function detectDocumentCornersFromRgba(
  data: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number
): DetectionOutcome {
  const n = w * h;
  if (w < 32 || h < 32) {
    return { detected: false, confidence: 0, corners: DEFAULT_CORNERS };
  }

  // YCbCr Luminance, Chroma (shadow-invariant!), and Saturation maps
  const lum = new Float32Array(n);
  const sat = new Float32Array(n);
  const cbMap = new Float32Array(n);
  const crMap = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    cbMap[i] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    crMap[i] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    sat[i] = mx > 0 ? ((mx - mn) / mx) * 255 : 0;
  }

  // Smooth Cb/Cr quickly with a box 3x3 filter to suppress table noise & ink fringes
  const smoothChroma = (src: Float32Array): Float32Array => {
    const out = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - 1);
      const y1 = Math.min(h - 1, y + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - 1);
        const x1 = Math.min(w - 1, x + 1);
        let s = 0;
        let c = 0;
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            s += src[yy * w + xx];
            c++;
          }
        }
        out[y * w + x] = s / c;
      }
    }
    return out;
  };
  const cbBlur = smoothChroma(cbMap);
  const crBlur = smoothChroma(crMap);

  // Separable 5x5 Gaussian blur on luminance
  const blur = new Float32Array(n);
  const tmp = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const xm2 = Math.max(0, x - 2);
      const xm1 = Math.max(0, x - 1);
      const xp1 = Math.min(w - 1, x + 1);
      const xp2 = Math.min(w - 1, x + 2);
      tmp[row + x] =
        (lum[row + xm2] +
          4 * lum[row + xm1] +
          6 * lum[row + x] +
          4 * lum[row + xp1] +
          lum[row + xp2]) /
        16;
    }
  }
  for (let y = 0; y < h; y++) {
    const ym2 = Math.max(0, y - 2) * w;
    const ym1 = Math.max(0, y - 1) * w;
    const y0 = y * w;
    const yp1 = Math.min(h - 1, y + 1) * w;
    const yp2 = Math.min(h - 1, y + 2) * w;
    for (let x = 0; x < w; x++) {
      blur[y0 + x] =
        (tmp[ym2 + x] +
          4 * tmp[ym1 + x] +
          6 * tmp[y0 + x] +
          4 * tmp[yp1 + x] +
          tmp[yp2 + x]) /
        16;
    }
  }

  // Directional Sobel gradients on blurred luminance + saturation edge boost
  const grad = new Float32Array(n);
  const gxMap = new Float32Array(n);
  const gyMap = new Float32Array(n);
  let gradSum = 0;
  for (let y = 1; y < h - 1; y++) {
    const r0 = (y - 1) * w;
    const r1 = y * w;
    const r2 = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -blur[r0 + x - 1] + blur[r0 + x + 1] -
        2 * blur[r1 + x - 1] + 2 * blur[r1 + x + 1] -
        blur[r2 + x - 1] + blur[r2 + x + 1];
      const gy =
        -blur[r0 + x - 1] - 2 * blur[r0 + x] - blur[r0 + x + 1] +
        blur[r2 + x - 1] + 2 * blur[r2 + x] + blur[r2 + x + 1];

      const sgx = sat[r1 + x + 1] - sat[r1 + x - 1];
      const sgy = sat[r2 + x] - sat[r0 + x];

      gxMap[r1 + x] = gx * 0.25;
      gyMap[r1 + x] = gy * 0.25;
      const gMag = Math.hypot(gx, gy) * 0.4 + Math.hypot(sgx, sgy) * 0.35;
      grad[r1 + x] = gMag;
      gradSum += gMag;
    }
  }

  const meanGrad = gradSum / n;
  const candidateQuads: QuadCorners[] = [];

  // Paper whiteness score: bright & low saturation (paper is usually neutral bright)
  const scoreMap = new Float32Array(n);
  const hist = new Int32Array(256);
  for (let i = 0; i < n; i++) {
    const sc = Math.max(0, Math.min(255, blur[i] - sat[i] * 0.28));
    scoreMap[i] = sc;
    hist[Math.round(sc)]++;
  }

  // Otsu threshold + percentiles (60%, 72%, 82%)
  let sumTotal = 0;
  for (let t = 0; t < 256; t++) sumTotal += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let maxVar = 0;
  let otsuThresh = 140;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = n - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumTotal - sumB) / wF;
    const varBetween = wB * wF * (mB - mF) * (mB - mF);
    if (varBetween > maxVar) {
      maxVar = varBetween;
      otsuThresh = t;
    }
  }

  const percentileThresh = (frac: number): number => {
    let acc = 0;
    const target = n * frac;
    for (let t = 0; t < 256; t++) {
      acc += hist[t];
      if (acc >= target) return t;
    }
    return 180;
  };

  const rawThresholds = [
    otsuThresh,
    Math.min(235, otsuThresh + 18),
    Math.max(85, otsuThresh - 18),
    percentileThresh(0.6),
    percentileThresh(0.72),
    percentileThresh(0.82),
  ];
  const thresholds: number[] = [];
  for (const t of rawThresholds) {
    if (!thresholds.some((e) => Math.abs(e - t) < 8)) thresholds.push(t);
  }

  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const dxs = [-1, 1, 0, 0];
  const dys = [0, 0, -1, 1];

  // Strategy 0: Shadow-Invariant YCbCr Neutral-Paper Mask
  // Merges sunlit AND shadowed halves of a white/neutral paper sheet on colored/wood desks!
  const centerCbs: number[] = [];
  const centerCrs: number[] = [];
  const centerLums: number[] = [];
  const yStartC = Math.floor(h * 0.25);
  const yEndC = Math.ceil(h * 0.75);
  const xStartC = Math.floor(w * 0.25);
  const xEndC = Math.ceil(w * 0.75);
  for (let y = yStartC; y < yEndC; y += 3) {
    for (let x = xStartC; x < xEndC; x += 3) {
      const idx = y * w + x;
      const distNeutral = Math.hypot(cbBlur[idx] - 128, crBlur[idx] - 128);
      if (distNeutral < 14 && blur[idx] > 60) {
        centerCbs.push(cbBlur[idx]);
        centerCrs.push(crBlur[idx]);
        centerLums.push(blur[idx]);
      }
    }
  }

  if (centerCbs.length >= 25) {
    centerCbs.sort((a, b) => a - b);
    centerCrs.sort((a, b) => a - b);
    centerLums.sort((a, b) => a - b);
    const medCb = centerCbs[Math.floor(centerCbs.length * 0.5)];
    const medCr = centerCrs[Math.floor(centerCrs.length * 0.5)];
    const minLumShadow = Math.max(40, centerLums[Math.floor(centerLums.length * 0.1)] * 0.72);

    // Test both tighter & looser chroma tolerances to separate neutral paper from colored desks
    for (const chromaTol of [7.5, 11.5]) {
      labels.fill(0);
      let compId = 0;
      let bestCompSize = 0;
      let bestPts: Point2D[] = [];

      for (let y = 2; y < h - 2; y += 2) {
        for (let x = 2; x < w - 2; x += 2) {
          const idx = y * w + x;
          const cDist = Math.hypot(cbBlur[idx] - medCb, crBlur[idx] - medCr);
          if (labels[idx] !== 0 || cDist > chromaTol || blur[idx] < minLumShadow) continue;

          compId++;
          let head = 0;
          let tail = 0;
          queue[tail++] = idx;
          labels[idx] = compId;
          const boundary: Point2D[] = [];
          let edgeTouches = 0;

          while (head < tail) {
            const cur = queue[head++];
            const cx = cur % w;
            const cy = (cur - cx) / w;
            const atBorder = cx === 0 || cx === w - 1 || cy === 0 || cy === h - 1;
            if (atBorder) edgeTouches++;

            let isEdge = atBorder;
            for (let d = 0; d < 4; d++) {
              const nx = cx + dxs[d];
              const ny = cy + dys[d];
              if (nx < 0 || nx >= w || ny < 0 || ny >= h) {
                isEdge = true;
                continue;
              }
              const nb = ny * w + nx;
              const nbDist = Math.hypot(cbBlur[nb] - medCb, crBlur[nb] - medCr);
              if (nbDist <= chromaTol && blur[nb] >= minLumShadow) {
                if (labels[nb] === 0) {
                  labels[nb] = compId;
                  queue[tail++] = nb;
                }
              } else {
                isEdge = true;
              }
            }
            if (isEdge && (cx + cy) % 2 === 0) {
              boundary.push({ x: cx, y: cy });
            }
          }

          const areaFrac = tail / n;
          const borderRatio = edgeTouches / Math.max(1, 2 * (w + h));
          if (
            tail > bestCompSize &&
            areaFrac > 0.08 &&
            areaFrac < 0.94 &&
            borderRatio < 0.65 &&
            boundary.length >= 20
          ) {
            bestCompSize = tail;
            bestPts = boundary;
          }
        }
      }

      if (bestPts.length >= 16) {
        const hull = convexHull(bestPts);
        for (const q of findBestQuadFromHull(hull, w, h)) {
          candidateQuads.push(q);
        }
      }
    }
  }

  // Strategy 1: Bright paper region segmentation (bounds-safe BFS, handles single-edge contact)
  for (const thresh of thresholds) {
    labels.fill(0);
    let compId = 0;
    let bestCompSize = 0;
    let bestPts: Point2D[] = [];

    for (let y = 2; y < h - 2; y += 2) {
      for (let x = 2; x < w - 2; x += 2) {
        const idx = y * w + x;
        if (labels[idx] !== 0 || scoreMap[idx] < thresh) continue;

        compId++;
        let head = 0;
        let tail = 0;
        queue[tail++] = idx;
        labels[idx] = compId;
        const boundary: Point2D[] = [];
        let edgeTouches = 0;

        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          const atBorder = cx === 0 || cx === w - 1 || cy === 0 || cy === h - 1;
          if (atBorder) edgeTouches++;

          let isEdge = atBorder;
          for (let d = 0; d < 4; d++) {
            const nx = cx + dxs[d];
            const ny = cy + dys[d];
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) {
              isEdge = true;
              continue;
            }
            const nb = ny * w + nx;
            if (scoreMap[nb] >= thresh) {
              if (labels[nb] === 0) {
                labels[nb] = compId;
                queue[tail++] = nb;
              }
            } else {
              isEdge = true;
            }
          }
          if (isEdge && (cx + cy) % 2 === 0) {
            boundary.push({ x: cx, y: cy });
          }
        }

        const areaFrac = tail / n;
        // Reject full-frame background flood while still allowing sheets close to one edge
        const borderRatio = edgeTouches / Math.max(1, 2 * (w + h));
        if (
          tail > bestCompSize &&
          areaFrac > 0.06 &&
          areaFrac < 0.94 &&
          borderRatio < 0.7 &&
          boundary.length >= 16
        ) {
          bestCompSize = tail;
          bestPts = boundary;
        }
      }
    }

    if (bestPts.length >= 12) {
      const hull = convexHull(bestPts);
      for (const q of findBestQuadFromHull(hull, w, h)) {
        candidateQuads.push(q);
      }
    }
  }

  // Strategy 2: Dilated connected-component edges (isolates paper outline from cluttered desk/trees!)
  const edgeMask = new Uint8Array(n);
  const edgeThresh = Math.max(15, meanGrad * 1.95);
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      if (grad[row + x] >= edgeThresh) {
        edgeMask[row + x] = 1;
        edgeMask[row + x - 1] = 1;
        edgeMask[row + x + 1] = 1;
        edgeMask[row - w + x] = 1;
        edgeMask[row + w + x] = 1;
      }
    }
  }

  labels.fill(0);
  let edgeCompId = 0;
  let bestEdgeHullArea = 0;
  let bestEdgePts: Point2D[] = [];

  for (let y = 2; y < h - 2; y += 2) {
    for (let x = 2; x < w - 2; x += 2) {
      const idx = y * w + x;
      if (!edgeMask[idx] || labels[idx] !== 0) continue;

      edgeCompId++;
      let head = 0;
      let tail = 0;
      queue[tail++] = idx;
      labels[idx] = edgeCompId;
      let minX = x, maxX = x, minY = y, maxY = y;
      const compPts: Point2D[] = [];

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (tail % 3 === 0) compPts.push({ x: cx, y: cy });

        for (let d = 0; d < 4; d++) {
          const nx = cx + dxs[d];
          const ny = cy + dys[d];
          if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
          const nb = ny * w + nx;
          if (edgeMask[nb] && labels[nb] === 0) {
            labels[nb] = edgeCompId;
            queue[tail++] = nb;
          }
        }
      }

      const bboxAreaFrac = ((maxX - minX) * (maxY - minY)) / n;
      // Ignore tiny clutter (leaves/icons) and full-frame border noise
      if (tail >= 80 && bboxAreaFrac > 0.09 && bboxAreaFrac < 0.94 && bboxAreaFrac > bestEdgeHullArea) {
        bestEdgeHullArea = bboxAreaFrac;
        bestEdgePts = compPts;
      }
    }
  }

  if (bestEdgePts.length >= 16) {
    const hull = convexHull(bestEdgePts);
    for (const q of findBestQuadFromHull(hull, w, h)) {
      candidateQuads.push(q);
    }
  }

  // Strategy 3: Hough lines (bắt được mép giấy mờ: giấy trắng trên bàn trắng, mép bị đứt đoạn)
  for (const q of houghQuads(gxMap, gyMap, w, h)) candidateQuads.push(q);

  // Score every candidate quad by directed step contrast (luminance + chroma inside vs outside!)
  // Strongly penalizes diagonal lines cutting through the middle of the paper where both sides are paper!
  let bestQuad: QuadCorners | null = null;
  let bestScore = 0;

  const sampleSideMetrics = (
    a: Point2D,
    b: Point2D,
    centroid: Point2D
  ): { edgeSupport: number; stepScore: number; borderSupport: number } => {
    const samples = 28;
    let totalDirGrad = 0;
    let stepHits = 0;
    let totalStepContrast = 0;
    let borderSamples = 0;
    let pairCount = 0;

    // Outward unit normal relative to quad centroid
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const eLen = Math.hypot(ex, ey) || 1;
    let nx = -ey / eLen;
    let ny = ex / eLen;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    if ((mx - centroid.x) * nx + (my - centroid.y) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    for (let s = 1; s < samples; s++) {
      const t = s / samples;
      const sx = a.x + ex * t;
      const sy = a.y + ey * t;
      const ix = Math.round(sx);
      const iy = Math.round(sy);

      // Edge touches image frame boundary (legitimate clipped paper edge)
      if (ix <= 3 || ix >= w - 4 || iy <= 3 || iy >= h - 4) {
        borderSamples++;
        pairCount++;
        continue;
      }

      // Directed gradient perpendicular to side (paper->background transition has strong normal component)
      let localBestDir = 0;
      for (let d = -2; d <= 2; d++) {
        const xx = Math.max(1, Math.min(w - 2, Math.round(sx + nx * d)));
        const yy = Math.max(1, Math.min(h - 2, Math.round(sy + ny * d)));
        const idx = yy * w + xx;
        const dirG = Math.abs(gxMap[idx] * nx + gyMap[idx] * ny);
        if (dirG > localBestDir) localBestDir = dirG;
      }
      totalDirGrad += localBestDir;

      // Inside vs outside step contrast in YCbCr (immune to paper shadows AND ignores text lines inside paper!)
      const inX = Math.round(sx - nx * 7);
      const inY = Math.round(sy - ny * 7);
      const outX = Math.round(sx + nx * 7);
      const outY = Math.round(sy + ny * 7);
      if (
        inX >= 0 && inX < w && inY >= 0 && inY < h &&
        outX >= 0 && outX < w && outY >= 0 && outY < h
      ) {
        const inIdx = inY * w + inX;
        const outIdx = outY * w + outX;
        const dLum = Math.abs(blur[inIdx] - blur[outIdx]);
        const dChroma = Math.hypot(
          cbBlur[inIdx] - cbBlur[outIdx],
          crBlur[inIdx] - crBlur[outIdx]
        );
        const step = Math.hypot(dLum, dChroma * 2.8);
        totalStepContrast += step;
        if (step >= 18) stepHits++;
        pairCount++;
      }
    }

    const denom = Math.max(1, pairCount);
    const nonBorder = Math.max(1, samples - 1 - borderSamples);
    const avgDirG = totalDirGrad / nonBorder;
    const avgStep = totalStepContrast / denom;
    const stepCoverage = (stepHits + borderSamples * 0.7) / denom;
    const edgeSupport = (avgDirG * 0.65 + avgStep * 0.85) * (0.35 + 0.65 * stepCoverage);
    const stepScore = Math.max(0.25, stepCoverage);
    return { edgeSupport, stepScore, borderSupport: borderSamples / denom };
  };

  // Dải sát bên trong mép giấy phải đồng màu; nếu lẫn nền (ô caro, đồ vật) thì tứ giác đã lấn ra
  // ngoài giấy. Chỉ xét sắc độ, không xét độ sáng, để trang bị bóng đổ không bị loại oan.
  const innerConsistency = (q: QuadCorners, c: Point2D): number => {
    const cb: number[] = [];
    const cr: number[] = [];
    for (let i = 0; i < 4; i++) {
      const a = q[i];
      const b = q[(i + 1) % 4];
      for (let k = 1; k < 24; k++) {
        const ex = a.x + ((b.x - a.x) * k) / 24;
        const ey = a.y + ((b.y - a.y) * k) / 24;
        const len = Math.hypot(c.x - ex, c.y - ey) || 1;
        const x = Math.round(ex + ((c.x - ex) / len) * 6);
        const y = Math.round(ey + ((c.y - ey) / len) * 6);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        cb.push(cbBlur[y * w + x]);
        cr.push(crBlur[y * w + x]);
      }
    }
    if (cb.length < 20) return 1;
    const med = (v: number[]) => [...v].sort((m, k) => m - k)[v.length >> 1];
    const mb = med(cb);
    const mr = med(cr);
    const good = cb.filter((v, k) => Math.hypot(v - mb, cr[k] - mr) < 11).length;
    return Math.pow(good / cb.length, 2.5);
  };

  for (const q of candidateQuads) {
    const areaFrac = polygonArea(q) / n;
    if (areaFrac < 0.06 || areaFrac > 0.96) continue;

    const centroid: Point2D = {
      x: (q[0].x + q[1].x + q[2].x + q[3].x) * 0.25,
      y: (q[0].y + q[1].y + q[2].y + q[3].y) * 0.25,
    };

    const m0 = sampleSideMetrics(q[0], q[1], centroid);
    const m1 = sampleSideMetrics(q[1], q[2], centroid);
    const m2 = sampleSideMetrics(q[2], q[3], centroid);
    const m3 = sampleSideMetrics(q[3], q[0], centroid);

    const edgeScore = Math.pow(
      (m0.edgeSupport + 1) * (m1.edgeSupport + 1) * (m2.edgeSupport + 1) * (m3.edgeSupport + 1),
      0.25
    );
    const stepFactor = Math.pow(
      m0.stepScore * m1.stepScore * m2.stepScore * m3.stepScore,
      0.35
    );
    const areaFactor = Math.pow(areaFrac, 0.36);

    // Gentle bonus if the 3D aspect ratio matches a real standard paper/card (A4, Letter, ID_CARD)
    const normQ: QuadCorners = [
      { x: clamp01(q[0].x / w), y: clamp01(q[0].y / h) },
      { x: clamp01(q[1].x / w), y: clamp01(q[1].y / h) },
      { x: clamp01(q[2].x / w), y: clamp01(q[2].y / h) },
      { x: clamp01(q[3].x / w), y: clamp01(q[3].y / h) },
    ];
    const ratioWH = estimateRectAspectRatio(normQ, w, h).ratioWH;
    const longShort = ratioWH >= 1 ? ratioWH : 1 / Math.max(0.05, ratioWH);
    const minStdDiff = Math.min(
      Math.abs(longShort - 1.4142),
      Math.abs(longShort - 1.5858),
      Math.abs(longShort - 1.2941)
    );
    const paperPrior = minStdDiff < 0.08 ? 1.08 : 1.0;

    const totalScore =
      edgeScore * stepFactor * areaFactor * paperPrior * innerConsistency(q, centroid);

    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestQuad = q;
    }
  }

  if (!bestQuad || bestScore < Math.max(8.0, meanGrad * 0.72)) {
    return { detected: false, confidence: 0, corners: DEFAULT_CORNERS };
  }

  const normalized: QuadCorners = [
    { x: clamp01(bestQuad[0].x / w), y: clamp01(bestQuad[0].y / h) },
    { x: clamp01(bestQuad[1].x / w), y: clamp01(bestQuad[1].y / h) },
    { x: clamp01(bestQuad[2].x / w), y: clamp01(bestQuad[2].y / h) },
    { x: clamp01(bestQuad[3].x / w), y: clamp01(bestQuad[3].y / h) },
  ];

  const confidence = Math.round(
    Math.max(60, Math.min(99, (bestScore / Math.max(12, meanGrad * 1.75)) * 78))
  );
  return {
    detected: true,
    confidence,
    corners: normalized,
  };
}

function sourceSize(source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement) {
  if (source instanceof HTMLVideoElement) return { sw: source.videoWidth, sh: source.videoHeight };
  if (source instanceof HTMLImageElement) {
    return { sw: source.naturalWidth || source.width, sh: source.naturalHeight || source.height };
  }
  return { sw: source.width, sh: source.height };
}

const scratch: Record<string, HTMLCanvasElement> = {};

/** Đọc điểm ảnh đã thu nhỏ; dùng lại canvas đệm vì camera gọi hàm này liên tục. */
function readScaledPixels(
  key: string,
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  maxDim: number
): ImageData | null {
  const { sw, sh } = sourceSize(source);
  if (!sw || !sh) return null;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const w = Math.max(48, Math.round(sw * scale));
  const h = Math.max(48, Math.round(sh * scale));
  const canvas = (scratch[key] ??= document.createElement('canvas'));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

/**
 * Automatically detects the 4 corners of a paper document in an image or video frame.
 * `refine` dò lại mép giấy ở độ phân giải cao (dùng cho ảnh đã chụp, không dùng cho khung video).
 */
export function detectDocumentCorners(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  options: { refine?: boolean } = {}
): DetectionOutcome {
  const small = readScaledPixels('detect', source, 360);
  if (!small) return { detected: false, confidence: 0, corners: DEFAULT_CORNERS };
  const res = detectDocumentCornersFromRgba(small.data, small.width, small.height);
  if (!res.detected || !options.refine) return res;
  const big = readScaledPixels('refine', source, 1600);
  if (!big) return res;
  return { ...res, corners: refineCornersFromRgba(big.data, big.width, big.height, res.corners) };
}

/** Giới hạn cạnh dài ảnh kết quả: ~275 DPI với A4, đủ nét để in và OCR. */
export const MAX_OUTPUT_DIM = 3200;

export interface WarpOptions {
  targetRatio?: number; // desired width / height after rotation
  maxDimension?: number;
  rotation?: PageRotation;
}

/**
 * Loads a DataURL or URL into an HTMLImageElement.
 */
export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không đọc được file ảnh này.'));
    img.src = src;
  });
}

/**
 * Perspective warp + optional paper aspect ratio normalization + rotation.
 */
export function warpPerspective(
  source: HTMLImageElement | HTMLCanvasElement,
  corners: QuadCorners,
  options: WarpOptions = {}
): HTMLCanvasElement {
  const { sw, sh } = sourceSize(source);
  const maxDim = options.maxDimension ?? MAX_OUTPUT_DIM;
  const rotation = options.rotation ?? 0;

  const dist = (a: Point2D, b: Point2D) => Math.hypot((a.x - b.x) * sw, (a.y - b.y) * sh);
  const area =
    Math.max(60, dist(corners[0], corners[1]), dist(corners[3], corners[2])) *
    Math.max(60, dist(corners[0], corners[3]), dist(corners[1], corners[2]));

  // targetRatio applies to the final rotated orientation; otherwise use the 3D-corrected ratio
  const sideways = rotation === 90 || rotation === 270;
  let ratio: number;
  if (options.targetRatio && options.targetRatio > 0) {
    ratio = sideways ? 1 / options.targetRatio : options.targetRatio;
  } else {
    ratio = Math.max(0.2, Math.min(5, estimateRectAspectRatio(corners, sw, sh).ratioWH));
  }
  let outW = Math.sqrt(area * ratio);
  let outH = outW / ratio;
  const shrink = Math.min(1, maxDim / Math.max(outW, outH));
  outW = Math.max(40, Math.round(outW * shrink));
  outH = Math.max(40, Math.round(outH * shrink));

  // Không cần đọc ảnh gốc ở độ phân giải cao hơn nhiều so với đầu ra (nhanh hơn cho bản xem trước)
  const srcScale = Math.min(1, shrink * 1.5);
  const rw = Math.max(1, Math.round(sw * srcScale));
  const rh = Math.max(1, Math.round(sh * srcScale));
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = rw;
  srcCanvas.height = rh;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
  srcCtx.imageSmoothingQuality = 'high';
  srcCtx.drawImage(source, 0, 0, rw, rh);
  const src = srcCtx.getImageData(0, 0, rw, rh).data;
  srcCanvas.width = srcCanvas.height = 0; // trả bộ nhớ ngay (quan trọng trên điện thoại)

  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dstCtx = dstCanvas.getContext('2d')!;
  const dstImg = dstCtx.createImageData(outW, outH);
  warpRgba(src, rw, rh, corners.map((c) => ({ x: c.x * rw, y: c.y * rh })), dstImg.data, outW, outH);
  dstCtx.putImageData(dstImg, 0, 0);
  if (rotation === 0) return dstCanvas;

  const rotCanvas = document.createElement('canvas');
  rotCanvas.width = sideways ? outH : outW;
  rotCanvas.height = sideways ? outW : outH;
  const rotCtx = rotCanvas.getContext('2d')!;
  // Quay quanh góc nguyên (không quanh tâm .5px) để chữ không bị nhòe
  if (rotation === 90) rotCtx.setTransform(0, 1, -1, 0, outH, 0);
  else if (rotation === 180) rotCtx.setTransform(-1, 0, 0, -1, outW, outH);
  else rotCtx.setTransform(0, -1, 1, 0, 0, outW);
  rotCtx.drawImage(dstCanvas, 0, 0);
  return rotCanvas;
}

/**
 * Applies a document enhancement filter and returns a new canvas.
 */
export function applyEnhancementFilter(
  inputCanvas: HTMLCanvasElement,
  filter: FilterMode,
  adjustments: FilterAdjustments = { brightness: 0, contrast: 0, sharpness: 25 }
): HTMLCanvasElement {
  const { width: w, height: h } = inputCanvas;
  const img = inputCanvas
    .getContext('2d', { willReadFrequently: true })!
    .getImageData(0, 0, w, h);
  enhanceRgba(img.data, w, h, filter, adjustments);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d')!.putImageData(img, 0, 0);
  return out;
}

/**
 * Generates a realistic perspective-skewed A4 sample document on a dark wooden desk
 * so the user can test auto-border detection, A4 size recognition, Magic Color & Vietnamese OCR immediately.
 */
export function generateDemoSceneDataUrl(): string {
  const W = 1000;
  const H = 1320;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Dark walnut desk background
  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, '#2C221E');
  bgGrad.addColorStop(0.5, '#3E2F28');
  bgGrad.addColorStop(1, '#1F1815');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle wood grain lines
  ctx.strokeStyle = 'rgba(255,255,255,0.03)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 40; i++) {
    ctx.beginPath();
    ctx.moveTo(0, i * 36);
    ctx.bezierCurveTo(W * 0.3, i * 36 + 15, W * 0.7, i * 36 - 15, W, i * 36 + 5);
    ctx.stroke();
  }

  // Render crisp flat A4 sheet offscreen first (210:297 ratio -> 630x891)
  const docW = 630;
  const docH = 891;
  const docCanvas = document.createElement('canvas');
  docCanvas.width = docW;
  docCanvas.height = docH;
  const dCtx = docCanvas.getContext('2d')!;

  // Paper with slight warm shadow gradient (to demonstrate Magic Color shadow removal)
  const paperGrad = dCtx.createLinearGradient(0, 0, docW, docH);
  paperGrad.addColorStop(0, '#F8F7F2');
  paperGrad.addColorStop(0.6, '#ECEAE2');
  paperGrad.addColorStop(1, '#DCD8CE');
  dCtx.fillStyle = paperGrad;
  dCtx.fillRect(0, 0, docW, docH);

  // Header
  dCtx.fillStyle = '#0F172A';
  dCtx.font = 'bold 20px sans-serif';
  dCtx.textAlign = 'center';
  dCtx.fillText('CONG HOA XA HOI CHU NGHIA VIET NAM', docW / 2, 62);
  dCtx.font = 'bold 16px sans-serif';
  dCtx.fillText('Doc lap - Tu do - Hanh phuc', docW / 2, 88);
  dCtx.fillRect(docW / 2 - 90, 98, 180, 2);

  dCtx.fillStyle = '#1E3A8A';
  dCtx.font = 'bold 26px sans-serif';
  dCtx.fillText('BIEN BAN BAN GIAO TAI LIEU', docW / 2, 152);
  dCtx.fillStyle = '#475569';
  dCtx.font = '15px sans-serif';
  dCtx.fillText('Mau thu tu dong nhan dien kho giay A4 (210 x 297 mm)', docW / 2, 180);

  // Body lines
  dCtx.textAlign = 'left';
  dCtx.fillStyle = '#1E293B';
  dCtx.font = '16px sans-serif';
  const lines = [
    'So hieu ho so: SS-2026/A4-001',
    'Ngay lap: 27/11/2026 - Dia diem: Ha Noi, Viet Nam',
    'Ho va ten: NGUYEN VAN DUONG',
    'So CCCD: 027095012345',
    'Dien thoai: 0912345678',
    'Don vi su dung: He thong SmartScan Pro',
    '',
    '1. Kho giay chuan: A4 Doc (210 x 297 mm)',
  ];
  lines.forEach((line, idx) => {
    dCtx.fillText(line, 56, 232 + idx * 28);
  });

  // Table
  const ty = 480;
  dCtx.strokeStyle = '#334155';
  dCtx.lineWidth = 1.5;
  dCtx.strokeRect(56, ty, docW - 112, 150);
  dCtx.beginPath();
  dCtx.moveTo(56, ty + 40);
  dCtx.lineTo(docW - 56, ty + 40);
  dCtx.moveTo(56, ty + 95);
  dCtx.lineTo(docW - 56, ty + 95);
  dCtx.moveTo(130, ty);
  dCtx.lineTo(130, ty + 150);
  dCtx.moveTo(430, ty);
  dCtx.lineTo(430, ty + 150);
  dCtx.stroke();

  dCtx.font = 'bold 15px sans-serif';
  dCtx.fillText('STT', 78, ty + 25);
  dCtx.fillText('Hang muc kiem tra', 150, ty + 25);
  dCtx.fillText('Trang thai', 460, ty + 25);

  dCtx.font = '15px sans-serif';
  dCtx.fillText('01', 84, ty + 73);
  dCtx.fillText('Tu dong bat 4 goc & nan phang', 150, ty + 73);
  dCtx.fillStyle = '#059669';
  dCtx.fillText('Dat chuan', 460, ty + 73);

  dCtx.fillStyle = '#1E293B';
  dCtx.fillText('02', 84, ty + 128);
  dCtx.fillText('Xuat PDF chuan in an & OCR', 150, ty + 128);
  dCtx.fillStyle = '#059669';
  dCtx.fillText('San sang', 460, ty + 128);

  // Red Stamp
  dCtx.save();
  dCtx.translate(455, 735);
  dCtx.strokeStyle = 'rgba(220, 38, 38, 0.82)';
  dCtx.lineWidth = 4;
  dCtx.beginPath();
  dCtx.arc(0, 0, 56, 0, Math.PI * 2);
  dCtx.stroke();
  dCtx.lineWidth = 1.5;
  dCtx.beginPath();
  dCtx.arc(0, 0, 48, 0, Math.PI * 2);
  dCtx.stroke();
  dCtx.fillStyle = 'rgba(220, 38, 38, 0.85)';
  dCtx.font = 'bold 12px sans-serif';
  dCtx.textAlign = 'center';
  dCtx.fillText('SMARTSCAN PRO', 0, -10);
  dCtx.font = 'bold 14px sans-serif';
  dCtx.fillText('DA KIEM DUYET', 0, 10);
  dCtx.font = '11px sans-serif';
  dCtx.fillText('2026', 0, 28);
  dCtx.restore();

  // Blue Signature
  dCtx.strokeStyle = '#1D4ED8';
  dCtx.lineWidth = 3;
  dCtx.beginPath();
  dCtx.moveTo(400, 745);
  dCtx.bezierCurveTo(420, 700, 455, 780, 485, 725);
  dCtx.bezierCurveTo(500, 705, 515, 760, 540, 735);
  dCtx.stroke();

  // Target perspective quad on the 1000x1320 desk (exact A4 proportion skewed slightly)
  const dstQuad: QuadCorners = [
    { x: 185, y: 155 },
    { x: 830, y: 188 },
    { x: 880, y: 1125 },
    { x: 118, y: 1095 },
  ];

  // Drop shadow behind paper
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.filter = 'blur(18px)';
  ctx.beginPath();
  ctx.moveTo(dstQuad[0].x + 12, dstQuad[0].y + 18);
  ctx.lineTo(dstQuad[1].x + 12, dstQuad[1].y + 18);
  ctx.lineTo(dstQuad[2].x + 12, dstQuad[2].y + 18);
  ctx.lineTo(dstQuad[3].x + 12, dstQuad[3].y + 18);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Forward-warp docCanvas into dstQuad via inverse homography inside bounding box
  const homography = invert3x3(computeHomographyDstToSrc(docW, docH, dstQuad));

  const docImg = dCtx.getImageData(0, 0, docW, docH).data;
  const sceneImg = ctx.getImageData(0, 0, W, H);
  const sData = sceneImg.data;

  const minX = Math.floor(Math.min(...dstQuad.map((p) => p.x)));
  const maxX = Math.ceil(Math.max(...dstQuad.map((p) => p.x)));
  const minY = Math.floor(Math.min(...dstQuad.map((p) => p.y)));
  const maxY = Math.ceil(Math.max(...dstQuad.map((p) => p.y)));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const denom = homography[6] * x + homography[7] * y + homography[8];
      const sx = (homography[0] * x + homography[1] * y + homography[2]) / denom;
      const sy = (homography[3] * x + homography[4] * y + homography[5]) / denom;
      if (sx >= 0 && sx < docW - 1 && sy >= 0 && sy < docH - 1) {
        const ix = Math.round(sx);
        const iy = Math.round(sy);
        const di = (iy * docW + ix) * 4;
        const si = (y * W + x) * 4;
        sData[si] = docImg[di];
        sData[si + 1] = docImg[di + 1];
        sData[si + 2] = docImg[di + 2];
        sData[si + 3] = 255;
      }
    }
  }
  ctx.putImageData(sceneImg, 0, 0);

  return canvas.toDataURL('image/jpeg', 0.9);
}
