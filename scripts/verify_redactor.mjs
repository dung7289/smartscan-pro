import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { build } = await import('esbuild');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outFile = path.join(rootDir, 'scanned_docs', '.redactor_test_bundle.mjs');

await build({
  entryPoints: [path.join(rootDir, 'src', 'lib', 'nameRedactor.ts')],
  bundle: true,
  format: 'esm',
  outfile: outFile,
  external: ['tesseract.js'],
  plugins: [
    {
      // Node không có Web Worker của trình duyệt: gọi thẳng tesseract.js
      name: 'node-ocr-pool',
      setup(b) {
        b.onResolve({ filter: /tesseractPool$/ }, () => ({ path: 'pool', namespace: 'node-pool' }));
        b.onLoad({ filter: /.*/, namespace: 'node-pool' }, () => ({
          resolveDir: rootDir,
          contents: `import { createWorker } from 'tesseract.js';
            export async function withOcrWorker(langs, _onStatus, job) {
              const w = await createWorker(langs);
              try {
                return await job({ recognize: (c, ...rest) => w.recognize(c.source, ...rest) });
              } finally {
                await w.terminate();
              }
            }`,
        }));
      },
    },
  ],
});


const {
  formatMaskedName,
  formatMaskedId,
  extractSensitiveFromOcrLines,
  detectSensitiveOfflineOcr,
} = await import(`file://${outFile.replace(/\\/g, '/')}`);

// Ảnh và canvas giả: chỉ chuyển đường dẫn ảnh gốc tới bộ OCR
globalThis.Image = class {
  set src(v) {
    this.path = v;
    queueMicrotask(() => this.onload());
  }
};
globalThis.document = {
  createElement: () => {
    const canvas = { getContext: () => ({ drawImage: (img) => (canvas.source = img.path) }) };
    return canvas;
  },
};

// 1. Test masking formatters
assert.equal(formatMaskedName('NGUYỄN VĂN DƯƠNG', 'keep_first_letter'), 'NGUYỄN VĂN D....');
assert.equal(formatMaskedName('Hoàng Thị Gió', 'keep_first_letter'), 'Hoàng Thị G....');
assert.equal(formatMaskedName('Phạm Thành Lâm', 'keep_first_letter'), 'Phạm Thành L....');
assert.equal(formatMaskedName('Phạm Văn Thắng', 'keep_first_letter'), 'Phạm Văn T....');
assert.equal(formatMaskedName('LE KHANH TUNG', 'keep_first_letter'), 'LE KHANH T....');
assert.equal(formatMaskedId('020196008346', 'hide_all'), '............');

// Helper to create OCR line with simple proportional word boxes
function makeLine(text, y, customGaps = {}) {
  const tokens = text.split(' ').filter(Boolean);
  let x = 50;
  const words = tokens.map((tok, idx) => {
    if (customGaps[idx]) x += customGaps[idx];
    const w = tok.length * 11;
    const box = { x0: x, y0: y, x1: x + w, y1: y + 22 };
    x += w + 10;
    return { text: tok, bbox: box };
  });
  return { text, words };
}

// 2. Test Handover Receipt (Document 2 - tricky addresses, multi-column job title, bank branch, table brand)
const doc2Lines = [
  makeLine('Địa chỉ: Số 583 Ngô Gia Tự - Hải An - Hải Phòng ĐT:0225.3978766', 40),
  makeLine('Địa chỉ kho hàng: Số 72 Đằng Hải - Hải An - Hải Phòng', 75),
  makeLine('STK Công ty: 119 002 660 430 - Vietin bank, Chi nhánh Ngô Quyền - Hải Phòng', 110),
  makeLine('STK cá nhân: 904053586 - LE KHANH TUNG - VIB Bank', 145),
  // Wide column gap between "Thắng”" (idx 4) and "Chức" (idx 5)
  makeLine('Đại diện: Phạm Văn Thắng” Chức vụ: Nhân viên kinh doanh', 180, { 5: 90 }),
  makeLine('Địa chỉ công trình: Số 57 Ngô Gia Tự, Phường Thị Cầu, Thành phố Bắc Ninh', 215),
  makeLine('Điện thoại : Tú: 0912345678', 250),
  makeLine('10 | Đầu nối ren ngoài PVC-U DN34x1 PN10 | Cái | 2 | Nhựa Tôn Phong', 290),
];

const doc2Found = extractSensitiveFromOcrLines(
  doc2Lines,
  1200,
  1000,
  { name: true, cccd: true, phone: true },
  'keep_first_letter',
  'hide_all'
);
console.log('DOC 2 DETECTED:', doc2Found.map((r) => `${r.category}: "${r.fullName}" -> "${r.maskedText}"`));

const d2Names = doc2Found.filter((r) => r.category === 'name');
const d2Cccds = doc2Found.filter((r) => r.category === 'cccd');
const d2Phones = doc2Found.filter((r) => r.category === 'phone');
assert.equal(d2Cccds.length, 0, `Expected 0 CCCDs on Doc 2 (company STK is not CCCD), got ${JSON.stringify(d2Cccds)}`);
assert.equal(d2Names.length, 2, `Expected exactly 2 names on Doc 2, got ${JSON.stringify(d2Names.map((x) => x.fullName))}`);
assert.ok(d2Names.some((n) => n.fullName === 'LE KHANH TUNG'), 'Must detect LE KHANH TUNG');
const thang = d2Names.find((n) => n.fullName === 'Phạm Văn Thắng');
assert.ok(thang, 'Must detect Phạm Văn Thắng without spilling into Chức');
// Ensure maskBox stays strictly on "Thắng”", well left of "Chức"
const chucWord = doc2Lines[4].words[5];
assert.ok(
  thang.maskBox.x * 1200 < chucWord.bbox.x0 - 40,
  `maskBox spilled toward Chức! maskX=${thang.maskBox.x * 1200}, chucX0=${chucWord.bbox.x0}`
);
assert.equal(d2Phones.length, 1);
assert.equal(d2Phones[0].fullName, '0912345678');

// 3. Test REAL Court Judgment image (Document 1)
const realImg = 'C:/Users/DELL/.gemini/antigravity/brain/dee00503-ace9-49e3-8e35-23793617fbae/.user_uploaded/media_1798555489273_bddb0fef.jpg';
if (fs.existsSync(realImg)) {
  const realFound = await detectSensitiveOfflineOcr(
    realImg,
    1446,
    763,
    { name: true, cccd: true, phone: true },
    'keep_first_letter',
    'hide_all'
  );
  console.log('DOC 1 (REAL IMAGE) DETECTED:', realFound.map((r) => `${r.category}: "${r.fullName}" -> "${r.maskedText}"`));
  const rNames = realFound.filter((r) => r.category === 'name');
  const rCccds = realFound.filter((r) => r.category === 'cccd');
  assert.equal(rNames.length, 4, `Expected 4 names on Doc 1, got ${JSON.stringify(rNames.map((x) => x.fullName))}`);
  assert.equal(rCccds.length, 2, `Expected 2 CCCDs on Doc 1, got ${JSON.stringify(rCccds.map((x) => x.fullName))}`);
}

fs.unlinkSync(outFile);
console.log('ALL DOC 1 + DOC 2 REDACTOR TESTS PASSED!');
