import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Verify CV & Paper Size recognition using esbuild (bundled inside Vite)
const { build } = await import('esbuild');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outFile = path.join(rootDir, 'scanned_docs', '.cv_test_bundle.mjs');

await build({
  entryPoints: [path.join(rootDir, 'src', 'lib', 'paperSizes.ts')],
  bundle: true,
  format: 'esm',
  outfile: outFile,
});

const { classifyPaperSize } = await import(
  `file://${outFile.replace(/\\/g, '/')}`
);

const outEngine = path.join(rootDir, 'scanned_docs', '.engine_test_bundle.mjs');
await build({
  entryPoints: [path.join(rootDir, 'src', 'lib', 'scannerEngine.ts')],
  bundle: true,
  format: 'esm',
  outfile: outEngine,
});

const { orderCorners, computeHomographyDstToSrc } = await import(
  `file://${outEngine.replace(/\\/g, '/')}`
);

// Test 1: A4 Portrait (210 x 297) inside 1000 x 1414 canvas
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
assert.equal(a4Res.orientation, 'portrait');
assert.ok(a4Res.confidence >= 90);

// Test 2: Perspective-skewed A4 sheet (top narrower than bottom)
const skewedA4 = classifyPaperSize(
  [
    { x: 0.22, y: 0.12 },
    { x: 0.78, y: 0.13 },
    { x: 0.88, y: 0.88 },
    { x: 0.12, y: 0.87 },
  ],
  1000,
  1320,
  0
);
assert.equal(skewedA4.sizeId, 'A4', `Expected skewed A4, got ${skewedA4.sizeId} (ratio ${skewedA4.measuredRatio})`);

// Test 3: CCCD / ID Card landscape (85.6 x 53.98)
const idCardRes = classifyPaperSize(
  [
    { x: 0.1, y: 0.2 },
    { x: 0.9, y: 0.2 },
    { x: 0.9, y: 0.704 },
    { x: 0.1, y: 0.704 },
  ],
  1000,
  1000,
  0
);
assert.equal(idCardRes.sizeId, 'ID_CARD', `Expected ID_CARD, got ${idCardRes.sizeId}`);
assert.equal(idCardRes.orientation, 'landscape');

// Test 4: US Letter (215.9 x 279.4)
const letterRes = classifyPaperSize(
  [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
    { x: 0.9, y: 0.9 },
    { x: 0.1, y: 0.9 },
  ],
  1000,
  1294,
  0
);
assert.equal(letterRes.sizeId, 'Letter', `Expected Letter, got ${letterRes.sizeId}`);

// Test 5: orderCorners & Homography round-trip
const scrambled = [
  { x: 0.85, y: 0.9 },
  { x: 0.12, y: 0.15 },
  { x: 0.15, y: 0.88 },
  { x: 0.88, y: 0.14 },
];
const ordered = orderCorners(scrambled);
assert.ok(ordered[0].x < 0.2 && ordered[0].y < 0.2, 'TL ordered');
assert.ok(ordered[1].x > 0.8 && ordered[1].y < 0.2, 'TR ordered');
assert.ok(ordered[2].x > 0.8 && ordered[2].y > 0.8, 'BR ordered');
assert.ok(ordered[3].x < 0.2 && ordered[3].y > 0.8, 'BL ordered');

const H = computeHomographyDstToSrc(210, 297, [
  { x: 100, y: 50 },
  { x: 310, y: 60 },
  { x: 330, y: 360 },
  { x: 90, y: 350 },
]);
const mapPt = (u, v) => {
  const d = H[6] * u + H[7] * v + H[8];
  return [(H[0] * u + H[1] * v + H[2]) / d, (H[3] * u + H[4] * v + H[5]) / d];
};
const [brX, brY] = mapPt(210, 297);
assert.ok(Math.abs(brX - 330) < 0.01 && Math.abs(brY - 360) < 0.01, 'Homography BR exact');

// Clean up temp test bundles
fs.unlinkSync(outFile);
fs.unlinkSync(outEngine);

console.log('ALL CV & PAPER SIZE TESTS PASSED:', {
  a4: a4Res.label,
  skewedA4: skewedA4.label,
  idCard: idCardRes.label,
  letter: letterRes.label,
});
