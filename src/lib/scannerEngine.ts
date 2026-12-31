import { estimateRectAspectRatio } from './paperSizes';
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
  { x: 0.01, y: 0.01 },
  { x: 0.99, y: 0.01 },
  { x: 0.99, y: 0.99 },
  { x: 0.01, y: 0.99 },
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

    const totalScore = edgeScore * stepFactor * areaFactor * paperPrior;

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

/**
 * Automatically detects the 4 corners of a paper document in an image or video frame.
 */
export function detectDocumentCorners(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
): DetectionOutcome {
  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth || source.width
        : source.width;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight || source.height
        : source.height;

  if (!srcW || !srcH) {
    return { detected: false, confidence: 0, corners: DEFAULT_CORNERS };
  }

  const maxDim = 360;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(48, Math.round(srcW * scale));
  const h = Math.max(48, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { detected: false, confidence: 0, corners: DEFAULT_CORNERS };

  ctx.drawImage(source, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  return detectDocumentCornersFromRgba(imgData.data, w, h);
}

/**
 * Solves 8x8 linear system Ax = b via Gaussian elimination with partial pivoting.
 */
function solveLinear8(A: number[][], b: number[]): number[] {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[maxRow][col])) {
        maxRow = row;
      }
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-10) continue;

    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

/**
 * Computes inverse homography matrix mapping dst (u,v) -> src (x,y).
 */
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
    const u = dstPts[i].x;
    const v = dstPts[i].y;
    const x = srcPts[i].x;
    const y = srcPts[i].y;
    A.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    b.push(y);
  }

  const h = solveLinear8(A, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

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
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Performs bilinear-interpolated perspective warp + optional paper aspect ratio normalization + rotation.
 */
export function warpPerspective(
  source: HTMLImageElement | HTMLCanvasElement,
  corners: QuadCorners,
  options: WarpOptions = {}
): HTMLCanvasElement {
  const srcW = source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width;
  const srcH = source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height;
  const maxDim = options.maxDimension ?? 1800;
  const rotation = options.rotation ?? 0;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
  srcCtx.drawImage(source, 0, 0, srcW, srcH);
  const srcData = srcCtx.getImageData(0, 0, srcW, srcH).data;

  const pxCorners = corners.map((c) => ({
    x: c.x * srcW,
    y: c.y * srcH,
  }));

  const topW = Math.hypot(pxCorners[1].x - pxCorners[0].x, pxCorners[1].y - pxCorners[0].y);
  const botW = Math.hypot(pxCorners[2].x - pxCorners[3].x, pxCorners[2].y - pxCorners[3].y);
  const leftH = Math.hypot(pxCorners[3].x - pxCorners[0].x, pxCorners[3].y - pxCorners[0].y);
  const rightH = Math.hypot(pxCorners[2].x - pxCorners[1].x, pxCorners[2].y - pxCorners[1].y);

  let outW = Math.max(60, Math.round(Math.max(topW, botW)));
  let outH = Math.max(60, Math.round(Math.max(leftH, rightH)));
  const area = outW * outH;

  if (options.targetRatio && options.targetRatio > 0) {
    // targetRatio applies to final rotated orientation; adjust pre-rotation W/H accordingly
    const preRotRatio =
      rotation === 90 || rotation === 270
        ? 1 / options.targetRatio
        : options.targetRatio;
    outW = Math.max(60, Math.round(Math.sqrt(area * preRotRatio)));
    outH = Math.max(60, Math.round(outW / preRotRatio));
  } else {
    // Use 3D perspective-corrected aspect ratio so tilted sheets never warp flat/wide
    const est3d = estimateRectAspectRatio(corners, srcW, srcH);
    const ratio = Math.max(0.2, Math.min(5, est3d.ratioWH));
    outW = Math.max(60, Math.round(Math.sqrt(area * ratio)));
    outH = Math.max(60, Math.round(outW / ratio));
  }

  if (Math.max(outW, outH) > maxDim) {
    const s = maxDim / Math.max(outW, outH);
    outW = Math.max(40, Math.round(outW * s));
    outH = Math.max(40, Math.round(outH * s));
  }

  const H = computeHomographyDstToSrc(outW, outH, pxCorners);
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dstCtx = dstCanvas.getContext('2d')!;
  const dstImg = dstCtx.createImageData(outW, outH);
  const dstData = dstImg.data;

  for (let v = 0; v < outH; v++) {
    for (let u = 0; u < outW; u++) {
      const denom = H[6] * u + H[7] * v + H[8];
      const sx = (H[0] * u + H[1] * v + H[2]) / denom;
      const sy = (H[3] * u + H[4] * v + H[5]) / denom;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const dstIdx = (v * outW + u) * 4;

      if (x0 < 0 || x0 >= srcW - 1 || y0 < 0 || y0 >= srcH - 1) {
        const cx = Math.max(0, Math.min(srcW - 1, Math.round(sx)));
        const cy = Math.max(0, Math.min(srcH - 1, Math.round(sy)));
        const si = (cy * srcW + cx) * 4;
        dstData[dstIdx] = srcData[si];
        dstData[dstIdx + 1] = srcData[si + 1];
        dstData[dstIdx + 2] = srcData[si + 2];
        dstData[dstIdx + 3] = 255;
        continue;
      }

      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + srcW * 4;
      const i11 = i01 + 4;

      dstData[dstIdx] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      dstData[dstIdx + 1] = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
      dstData[dstIdx + 2] = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
      dstData[dstIdx + 3] = 255;
    }
  }

  dstCtx.putImageData(dstImg, 0, 0);

  if (rotation === 0) return dstCanvas;

  const rotCanvas = document.createElement('canvas');
  rotCanvas.width = rotation === 90 || rotation === 270 ? outH : outW;
  rotCanvas.height = rotation === 90 || rotation === 270 ? outW : outH;
  const rotCtx = rotCanvas.getContext('2d')!;
  rotCtx.translate(rotCanvas.width * 0.5, rotCanvas.height * 0.5);
  rotCtx.rotate((rotation * Math.PI) / 180);
  rotCtx.drawImage(dstCanvas, -outW * 0.5, -outH * 0.5);
  return rotCanvas;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * Applies CamScanner-style document enhancement filters using O(1) Integral Images
 * for uneven lighting/shadow removal + crisp Vietnamese diacritic preservation.
 */
export function applyEnhancementFilter(
  inputCanvas: HTMLCanvasElement,
  filter: FilterMode,
  adjustments: FilterAdjustments = { brightness: 0, contrast: 0, sharpness: 25 }
): HTMLCanvasElement {
  const w = inputCanvas.width;
  const h = inputCanvas.height;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;

  const inCtx = inputCanvas.getContext('2d', { willReadFrequently: true })!;
  const outCtx = outCanvas.getContext('2d')!;
  const srcImg = inCtx.getImageData(0, 0, w, h);
  const src = srcImg.data;
  const dstImg = outCtx.createImageData(w, h);
  const dst = dstImg.data;
  const n = w * h;

  const needIntegral = filter !== 'original';
  const radius = Math.max(12, Math.round(Math.max(w, h) / 24));
  const stride = w + 1;

  let intR: Float64Array | null = null;
  let intG: Float64Array | null = null;
  let intB: Float64Array | null = null;
  let intL: Float64Array | null = null;

  if (needIntegral) {
    intR = new Float64Array((w + 1) * (h + 1));
    intG = new Float64Array((w + 1) * (h + 1));
    intB = new Float64Array((w + 1) * (h + 1));
    intL = new Float64Array((w + 1) * (h + 1));

    for (let y = 0; y < h; y++) {
      let sumR = 0, sumG = 0, sumB = 0, sumL = 0;
      const rowOff = y * w;
      const curRow = (y + 1) * stride;
      const prevRow = y * stride;
      for (let x = 0; x < w; x++) {
        const i4 = (rowOff + x) * 4;
        const r = src[i4];
        const g = src[i4 + 1];
        const b = src[i4 + 2];
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        sumR += r; sumG += g; sumB += b; sumL += l;
        intR[curRow + x + 1] = intR[prevRow + x + 1] + sumR;
        intG[curRow + x + 1] = intG[prevRow + x + 1] + sumG;
        intB[curRow + x + 1] = intB[prevRow + x + 1] + sumB;
        intL[curRow + x + 1] = intL[prevRow + x + 1] + sumL;
      }
    }
  }

  const querySum = (table: Float64Array, x0: number, y0: number, x1: number, y1: number) =>
    table[(y1 + 1) * stride + (x1 + 1)] -
    table[y0 * stride + (x1 + 1)] -
    table[(y1 + 1) * stride + x0] +
    table[y0 * stride + x0];

  const brightOffset = adjustments.brightness * 1.4;
  const contrastFactor = (259 * (adjustments.contrast * 1.6 + 255)) / (255 * (259 - adjustments.contrast * 1.6));

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const i4 = idx * 4;
      let r = src[i4];
      let g = src[i4 + 1];
      let b = src[i4 + 2];

      if (filter === 'magic_color' && intR && intG && intB && intL) {
        const x0 = Math.max(0, x - radius);
        const x1 = Math.min(w - 1, x + radius);
        const area = (x1 - x0 + 1) * (y1 - y0 + 1);
        const bgR = Math.max(40, querySum(intR, x0, y0, x1, y1) / area);
        const bgG = Math.max(40, querySum(intG, x0, y0, x1, y1) / area);
        const bgB = Math.max(40, querySum(intB, x0, y0, x1, y1) / area);

        // Divide illumination to whiten paper background while keeping ink & colored stamps
        let nr = (r / bgR) * 242;
        let ng = (g / bgG) * 242;
        let nb = (b / bgB) * 242;

        const lum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
        const maxC = Math.max(nr, ng, nb);
        const minC = Math.min(nr, ng, nb);
        const chroma = maxC - minC;

        // Clean paper background to pure white if low chroma & bright
        if (lum > 188 && chroma < 38) {
          const t = Math.min(1, (lum - 188) / 48);
          nr = nr + (255 - nr) * t;
          ng = ng + (255 - ng) * t;
          nb = nb + (255 - nb) * t;
        } else {
          // Boost contrast & ink saturation for stamps/signatures/text
          nr = (nr - 135) * 1.28 + 135;
          ng = (ng - 135) * 1.28 + 135;
          nb = (nb - 135) * 1.28 + 135;
          if (chroma > 18) {
            const avg = (nr + ng + nb) / 3;
            nr = avg + (nr - avg) * 1.32;
            ng = avg + (ng - avg) * 1.32;
            nb = avg + (nb - avg) * 1.32;
          }
        }
        r = nr; g = ng; b = nb;
      } else if (filter === 'bw_sharp' && intL) {
        const bwRad = Math.max(8, Math.round(radius * 0.65));
        const x0 = Math.max(0, x - bwRad);
        const x1 = Math.min(w - 1, x + bwRad);
        const yy0 = Math.max(0, y - bwRad);
        const yy1 = Math.min(h - 1, y + bwRad);
        const area = (x1 - x0 + 1) * (yy1 - yy0 + 1);
        const localMean = querySum(intL, x0, yy0, x1, yy1) / area;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;

        // Bradley adaptive threshold with smooth anti-aliased ramp for sharp diacritics
        const thresh = localMean * 0.89 - 4;
        const diff = lum - thresh;
        let val = 255;
        if (diff < -12) val = 10;
        else if (diff > 10) val = 255;
        else {
          const t = (diff + 12) / 22;
          const s = t * t * (3 - 2 * t);
          val = 10 + s * 245;
        }
        r = g = b = val;
      } else if (filter === 'lighten' && intL) {
        const x0 = Math.max(0, x - radius);
        const x1 = Math.min(w - 1, x + radius);
        const area = (x1 - x0 + 1) * (y1 - y0 + 1);
        const localMean = Math.max(55, querySum(intL, x0, y0, x1, y1) / area);
        const gain = Math.min(2.1, 228 / localMean);
        // Gentle illumination normalization preserving photos/ID portraits
        const blendGain = 1 + (gain - 1) * 0.68;
        r = r * blendGain + 8;
        g = g * blendGain + 8;
        b = b * blendGain + 8;
      } else if (filter === 'grayscale' && intL) {
        const x0 = Math.max(0, x - radius);
        const x1 = Math.min(w - 1, x + radius);
        const area = (x1 - x0 + 1) * (y1 - y0 + 1);
        const localMean = Math.max(45, querySum(intL, x0, y0, x1, y1) / area);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        let v = (lum / localMean) * 238;
        v = (v - 135) * 1.25 + 135;
        if (v > 215) v = 255;
        r = g = b = v;
      }

      // Apply user adjustments (brightness & contrast)
      r = contrastFactor * (r + brightOffset - 128) + 128;
      g = contrastFactor * (g + brightOffset - 128) + 128;
      b = contrastFactor * (b + brightOffset - 128) + 128;

      dst[i4] = clamp255(r);
      dst[i4 + 1] = clamp255(g);
      dst[i4 + 2] = clamp255(b);
      dst[i4 + 3] = 255;
    }
  }

  // Lightweight Unsharp Mask for text crispness
  const sharpStrength = (adjustments.sharpness / 100) * 0.65;
  if (sharpStrength > 0.02 && w > 4 && h > 4) {
    const copy = new Uint8ClampedArray(dst);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i4 = (row + x) * 4;
        for (let c = 0; c < 3; c++) {
          const center = copy[i4 + c];
          const avgNb =
            (copy[i4 - 4 + c] +
              copy[i4 + 4 + c] +
              copy[i4 - w * 4 + c] +
              copy[i4 + w * 4 + c]) *
            0.25;
          dst[i4 + c] = clamp255(center + (center - avgNb) * sharpStrength);
        }
      }
    }
  }

  // Silence unused variable warning when n is referenced
  if (n < 0) return outCanvas;

  outCtx.putImageData(dstImg, 0, 0);
  return outCanvas;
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
  const srcPts: Point2D[] = [
    { x: 0, y: 0 },
    { x: docW, y: 0 },
    { x: docW, y: docH },
    { x: 0, y: docH },
  ];
  const A: number[][] = [];
  const bVec: number[] = [];
  for (let i = 0; i < 4; i++) {
    const u = dstQuad[i].x;
    const v = dstQuad[i].y;
    const x = srcPts[i].x;
    const y = srcPts[i].y;
    A.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    bVec.push(x);
    A.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    bVec.push(y);
  }
  const hMat = solveLinear8(A, bVec);
  const homography = [hMat[0], hMat[1], hMat[2], hMat[3], hMat[4], hMat[5], hMat[6], hMat[7], 1];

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
