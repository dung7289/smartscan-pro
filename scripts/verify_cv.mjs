import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { build } = await import('esbuild');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outFile = path.join(rootDir, 'scanned_docs', '.cv_test_bundle.mjs');
const outEngine = path.join(rootDir, 'scanned_docs', '.engine_test_bundle.mjs');

await build({
  entryPoints: [path.join(rootDir, 'src', 'lib', 'paperSizes.ts')],
  bundle: true,
  format: 'esm',
  outfile: outFile,
});

await build({
  entryPoints: [path.join(rootDir, 'src', 'lib', 'scannerEngine.ts')],
  bundle: true,
  format: 'esm',
  outfile: outEngine,
});

const { classifyPaperSize, estimateRectAspectRatio, getTargetAspectRatio } = await import(
  `file://${outFile.replace(/\\/g, '/')}`
);
const { orderCorners, computeHomographyDstToSrc, detectDocumentCornersFromRgba } = await import(
  `file://${outEngine.replace(/\\/g, '/')}`
);

// Helper: project a 3D rectangle (w x h) tilted by pitchX (deg) & yawY (deg) through pinhole camera f
function projectTiltedRect(wMm, hMm, pitchDeg, yawDeg, imgW, imgH, fScale = 0.85) {
  const f = fScale * Math.max(imgW, imgH);
  const px = (pitchDeg * Math.PI) / 180;
  const py = (yawDeg * Math.PI) / 180;
  const zDist = 650;
  const corners3d = [
    [-wMm / 2, -hMm / 2, 0],
    [wMm / 2, -hMm / 2, 0],
    [wMm / 2, hMm / 2, 0],
    [-wMm / 2, hMm / 2, 0],
  ];
  const worldScale = (0.62 * Math.min(imgW, imgH)) / wMm * (zDist / f);
  return corners3d.map(([x0, y0]) => {
    const X = x0 * worldScale;
    const Y = y0 * worldScale;
    // Rotate around X (pitch: top away, bottom closer)
    const y1 = Y * Math.cos(px);
    const z1 = Y * Math.sin(px);
    // Rotate around Y (yaw)
    const x2 = X * Math.cos(py) + z1 * Math.sin(py);
    const z2 = -X * Math.sin(py) + z1 * Math.cos(py) + zDist;
    return {
      x: (imgW * 0.5 + (f * x2) / z2) / imgW,
      y: (imgH * 0.5 + (f * y1) / z2) / imgH,
    };
  });
}

// Test 1: Flat A4 Portrait (210 x 297)
const a4Res = classifyPaperSize(
  [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
    { x: 0.9, y: 0.9 },
    { x: 0.1, y: 0.9 },
  ],
  1000,
  1414,
  0
);
assert.equal(a4Res.sizeId, 'A4', `Expected A4, got ${a4Res.sizeId}`);

// Test 2: Pure 35-deg pitch A4 (2D ratio is foreshortened ~1.15 -> MUST recover 3D A4 ~1.41!)
const pitchedA4Corners = projectTiltedRect(210, 297, -35, 0, 1200, 1600);
const pitchedA4Est = estimateRectAspectRatio(pitchedA4Corners, 1200, 1600);
const pitchedA4Res = classifyPaperSize(pitchedA4Corners, 1200, 1600, 0);
assert.equal(
  pitchedA4Res.sizeId,
  'A4',
  `Expected 35-deg pitched A4, got ${pitchedA4Res.sizeId} (3D ratio=${(1 / pitchedA4Est.ratioWH).toFixed(3)})`
);

// Test 3: Two-axis tilted A4 (pitch -28 deg, yaw 22 deg)
const dualTiltedA4 = projectTiltedRect(210, 297, -28, 22, 1200, 1600);
const dualA4Res = classifyPaperSize(dualTiltedA4, 1200, 1600, 0);
assert.equal(
  dualA4Res.sizeId,
  'A4',
  `Expected dual-tilted A4, got ${dualA4Res.sizeId} (ratio=${dualA4Res.measuredRatio.toFixed(3)})`
);

// Test 4: Tilted CCCD / ID Card landscape (85.6 x 53.98)
const tiltedId = projectTiltedRect(85.6, 53.98, -25, 10, 1200, 1200);
const idCardRes = classifyPaperSize(tiltedId, 1200, 1200, 0);
assert.equal(
  idCardRes.sizeId,
  'ID_CARD',
  `Expected tilted ID_CARD, got ${idCardRes.sizeId} (ratio=${idCardRes.measuredRatio.toFixed(3)})`
);

// Test 5: Tilted US Letter (215.9 x 279.4)
const tiltedLetter = projectTiltedRect(215.9, 279.4, -22, -12, 1200, 1600);
const letterRes = classifyPaperSize(tiltedLetter, 1200, 1600, 0);
assert.equal(
  letterRes.sizeId,
  'Letter',
  `Expected tilted Letter, got ${letterRes.sizeId} (ratio=${letterRes.measuredRatio.toFixed(3)})`
);

// Test 6: getTargetAspectRatio returns exact standard ratio when auto + confident A4
const autoRatio = getTargetAspectRatio('auto', pitchedA4Res, true);
assert.ok(autoRatio && Math.abs(autoRatio - 210 / 297) < 0.002, `Expected exact A4 targetRatio, got ${autoRatio}`);

// Test 7: End-to-end corner detection on synthetic desk image WITH noisy clutter at top edge (like leaves)
const W = 240, H = 320;
const rgba = new Uint8Array(W * H * 4);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (y < 28 && ((x * 7 + y * 13) % 19) < 8) {
      // Bright noisy leaf clutter at very top border
      rgba[i] = 175; rgba[i + 1] = 185; rgba[i + 2] = 140; rgba[i + 3] = 255;
    } else {
      // Dark wooden desk
      rgba[i] = 35; rgba[i + 1] = 32; rgba[i + 2] = 30; rgba[i + 3] = 255;
    }
  }
}
// Paint white A4 sheet skewed inside desk (from (48,46)-(192,46)-(204,262)-(36,262))
const topY = 46, botY = 262;
for (let y = topY; y <= botY; y++) {
  const t = (y - topY) / (botY - topY);
  const xL = Math.round(48 + (36 - 48) * t);
  const xR = Math.round(192 + (204 - 192) * t);
  for (let x = xL; x <= xR; x++) {
    const i = (y * W + x) * 4;
    // Slight text-line texture inside paper
    const isLine = (y > 70 && y < 230 && y % 14 === 0 && x > xL + 16 && x < xR - 16);
    const v = isLine ? 60 : 244;
    rgba[i] = v; rgba[i + 1] = v; rgba[i + 2] = v; rgba[i + 3] = 255;
  }
}
const det = detectDocumentCornersFromRgba(rgba, W, H);
assert.equal(det.detected, true, 'Should detect skewed A4 paper despite top clutter');
assert.ok(det.corners[0].y > 0.1, `TL should not jump into top clutter (y=${det.corners[0].y})`);
const endToEndPaper = classifyPaperSize(det.corners, W, H, 0);
assert.equal(endToEndPaper.sizeId, 'A4', `End-to-end detected sheet should be A4, got ${endToEndPaper.sizeId} (${endToEndPaper.measuredRatio.toFixed(3)})`);

// Test 8: orderCorners & Homography round-trip
const scrambled = [
  { x: 0.85, y: 0.9 },
  { x: 0.12, y: 0.15 },
  { x: 0.15, y: 0.88 },
  { x: 0.88, y: 0.14 },
];
const ordered = orderCorners(scrambled);
assert.ok(ordered[0].x < 0.2 && ordered[0].y < 0.2);
assert.ok(ordered[2].x > 0.8 && ordered[2].y > 0.8);
const Hmat = computeHomographyDstToSrc(210, 297, [
  { x: 100, y: 50 },
  { x: 310, y: 60 },
  { x: 330, y: 360 },
  { x: 90, y: 350 },
]);
const d = Hmat[6] * 210 + Hmat[7] * 297 + Hmat[8];
const brX = (Hmat[0] * 210 + Hmat[1] * 297 + Hmat[2]) / d;
const brY = (Hmat[3] * 210 + Hmat[4] * 297 + Hmat[5]) / d;
assert.ok(Math.abs(brX - 330) < 0.01 && Math.abs(brY - 360) < 0.01);

// Test 9: EXACT tough real-world case from user screenshot:
// A4 paper with dense table grid rotated -28° on brown wooden desk WITH heavy diagonal shadow
// (upper-left half of paper has lum ~102, almost equal to wood desk lum ~88!)
const W9 = 240, H9 = 320;
const rgba9 = new Uint8Array(W9 * H9 * 4);
const paperCX = 120, paperCY = 160;
const halfW = 68, halfH = Math.round(halfW * (297 / 210)); // 68 x 96 => exact A4
const ang = (-28 * Math.PI) / 180;
const cosA = Math.cos(ang), sinA = Math.sin(ang);

for (let y = 0; y < H9; y++) {
  for (let x = 0; x < W9; x++) {
    const i = (y * W9 + x) * 4;
    // Rotate pixel into paper-local frame
    const dx = x - paperCX;
    const dy = y - paperCY;
    const lx = dx * cosA + dy * sinA;
    const ly = -dx * sinA + dy * cosA;
    const inPaper = Math.abs(lx) <= halfW && Math.abs(ly) <= halfH;

    if (!inPaper) {
      // Brown wooden desk with slight grain
      const g = ((x * 3 + y) % 11) - 5;
      rgba9[i] = Math.min(255, Math.max(0, 112 + g));
      rgba9[i + 1] = Math.min(255, Math.max(0, 80 + g));
      rgba9[i + 2] = Math.min(255, Math.max(0, 56 + g));
      rgba9[i + 3] = 255;
    } else {
      // Diagonal shadow splits the paper in half (upper-left darkened to ~102!)
      const inShadow = (lx * 0.8 + ly * 0.6) < 0;
      const base = inShadow ? 104 : 212;
      // Dense table grid inside paper (tries to fool naive gradient edge scoring!)
      const isGrid =
        (Math.abs(Math.round(lx) % 16) === 0 || Math.abs(Math.round(ly) % 12) === 0) &&
        Math.abs(lx) < halfW - 6 && Math.abs(ly) < halfH - 8;
      const v = isGrid ? Math.round(base * 0.45) : base;
      // Neutral paper tint (slight cool/gray balance)
      rgba9[i] = v;
      rgba9[i + 1] = v;
      rgba9[i + 2] = Math.min(255, v + 2);
      rgba9[i + 3] = 255;
    }
  }
}

const det9 = detectDocumentCornersFromRgba(rgba9, W9, H9);
assert.equal(det9.detected, true, 'Should detect rotated shadowed A4 paper');
const q9px = det9.corners.map((c) => ({ x: c.x * W9, y: c.y * H9 }));
const sides9 = [0, 1, 2, 3].map((k) =>
  Math.hypot(q9px[(k + 1) % 4].x - q9px[k].x, q9px[(k + 1) % 4].y - q9px[k].y)
);
const oppW9 = Math.min(sides9[0], sides9[2]) / Math.max(sides9[0], sides9[2]);
const oppH9 = Math.min(sides9[1], sides9[3]) / Math.max(sides9[1], sides9[3]);
let area9 = 0;
for (let k = 0; k < 4; k++) {
  const p = q9px[k], q = q9px[(k + 1) % 4];
  area9 += p.x * q.y - q.x * p.y;
}
area9 = Math.abs(area9) * 0.5;
const trueArea9 = (halfW * 2) * (halfH * 2);
const areaRatio9 = area9 / trueArea9;
console.log('TEST 9 SHADOWED ROTATED A4:', {
  detected: det9.detected,
  conf: det9.confidence,
  areaRatio: areaRatio9.toFixed(3),
  oppW: oppW9.toFixed(3),
  oppH: oppH9.toFixed(3),
  paper: classifyPaperSize(det9.corners, W9, H9, 0).label,
  corners: det9.corners.map((c) => [c.x.toFixed(2), c.y.toFixed(2)]),
});
assert.ok(oppW9 > 0.72 && oppH9 > 0.72, `Quad must not collapse into triangle (oppW=${oppW9}, oppH=${oppH9})`);
assert.ok(areaRatio9 > 0.85 && areaRatio9 < 1.18, `Detected area must match full A4 paper (areaRatio=${areaRatio9})`);
const paper9 = classifyPaperSize(det9.corners, W9, H9, 0);
assert.equal(paper9.sizeId, 'A4', `Rotated shadowed sheet must classify as A4, got ${paper9.sizeId}`);

fs.unlinkSync(outFile);
fs.unlinkSync(outEngine);

console.log('ALL 3D PERSPECTIVE & CORNER DETECTION TESTS PASSED:', {
  flatA4: a4Res.label,
  pitched35A4: `${pitchedA4Res.label} (3D ratio=${pitchedA4Res.measuredRatio.toFixed(3)})`,
  dualTiltedA4: `${dualA4Res.label} (3D ratio=${dualA4Res.measuredRatio.toFixed(3)})`,
  tiltedIdCard: `${idCardRes.label} (3D ratio=${idCardRes.measuredRatio.toFixed(3)})`,
  tiltedLetter: `${letterRes.label} (3D ratio=${letterRes.measuredRatio.toFixed(3)})`,
  clutteredScene: `${endToEndPaper.label} (conf=${det.confidence}%)`,
  shadowedRotatedA4: `${paper9.label} (area=${(areaRatio9 * 100).toFixed(0)}%)`,
});
