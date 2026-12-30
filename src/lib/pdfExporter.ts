import { jsPDF } from 'jspdf';
import type { PaperSizeId, ScannedPage } from '../types/scanner';
import { PAPER_SPECS } from './paperSizes';

export type PdfLayoutMode = 'per_page' | 'id_card_2in1_a4' | PaperSizeId;

export interface PdfExportOptions {
  title: string;
  layoutMode: PdfLayoutMode;
  marginMm: 0 | 8 | 15;
  quality: 'compact' | 'standard' | 'print';
}

function getPageDimensionsMm(
  page: ScannedPage,
  layoutMode: PdfLayoutMode
): { wMm: number; hMm: number } {
  const isPortrait = page.height >= page.width;
  if (layoutMode === 'per_page' || layoutMode === 'auto') {
    const id = page.paperSize !== 'auto' ? page.paperSize : page.paperInfo.sizeId;
    if (id !== 'auto' && id !== 'RECEIPT' && PAPER_SPECS[id]) {
      const spec = PAPER_SPECS[id];
      return isPortrait
        ? { wMm: spec.widthMm, hMm: spec.heightMm }
        : { wMm: spec.heightMm, hMm: spec.widthMm };
    }
    // Natural proportional size based on A4 width = 210mm
    const ratio = page.width / Math.max(1, page.height);
    if (isPortrait) {
      return { wMm: 210, hMm: Math.round((210 / ratio) * 10) / 10 };
    }
    return { wMm: 297, hMm: Math.round((297 / ratio) * 10) / 10 };
  }

  if (layoutMode === 'RECEIPT') {
    const ratio = page.width / Math.max(1, page.height);
    return { wMm: 80, hMm: Math.max(40, Math.round((80 / ratio) * 10) / 10) };
  }

  if (layoutMode !== 'id_card_2in1_a4' && PAPER_SPECS[layoutMode]) {
    const spec = PAPER_SPECS[layoutMode];
    return isPortrait
      ? { wMm: spec.widthMm, hMm: spec.heightMm }
      : { wMm: spec.heightMm, hMm: spec.widthMm };
  }

  return isPortrait ? { wMm: 210, hMm: 297 } : { wMm: 297, hMm: 210 };
}

function reencodeImage(dataUrl: string, jpegQuality: number): Promise<string> {
  return new Promise((resolve) => {
    if (jpegQuality >= 0.94) {
      resolve(dataUrl);
      return;
    }
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || img.width;
      c.height = img.naturalHeight || img.height;
      const ctx = c.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.drawImage(img, 0, 0);
      resolve(c.toDataURL('image/jpeg', jpegQuality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/**
 * Exports scanned pages to a print-ready PDF Blob (supports physical paper sizes & 2-sided ID card on 1 A4).
 */
export async function exportPagesToPdfBlob(
  pages: ScannedPage[],
  options: PdfExportOptions
): Promise<Blob> {
  if (pages.length === 0) {
    throw new Error('Không có trang nào để xuất PDF.');
  }

  const jpegQuality =
    options.quality === 'compact' ? 0.68 : options.quality === 'standard' ? 0.86 : 0.95;

  // Special mode: 2-sided ID Card (85.6 x 53.98 mm real-world 1:1 scale) on A4 Portrait
  if (options.layoutMode === 'id_card_2in1_a4') {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [210, 297] });
    const cardW = 85.6;
    const cardH = 53.98;
    const cardX = (210 - cardW) / 2;

    for (let i = 0; i < pages.length; i += 2) {
      if (i > 0) doc.addPage([210, 297], 'portrait');
      const front = await reencodeImage(pages[i].processedDataUrl, jpegQuality);
      doc.addImage(front, 'JPEG', cardX, 52, cardW, cardH);

      if (i + 1 < pages.length) {
        const back = await reencodeImage(pages[i + 1].processedDataUrl, jpegQuality);
        doc.addImage(back, 'JPEG', cardX, 138, cardW, cardH);
      }

      doc.setFontSize(9);
      doc.setTextColor(120, 130, 145);
      doc.text(
        `${options.title} — Ban sao CCCD / The ty le 1:1 (85.6 x 54 mm)`,
        105,
        282,
        { align: 'center' }
      );
    }
    return doc.output('blob');
  }

  const firstDims = getPageDimensionsMm(pages[0], options.layoutMode);
  const firstOrient = firstDims.hMm >= firstDims.wMm ? 'portrait' : 'landscape';
  const doc = new jsPDF({
    orientation: firstOrient,
    unit: 'mm',
    format: [firstDims.wMm, firstDims.hMm],
  });

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const dims = getPageDimensionsMm(page, options.layoutMode);
    const orient = dims.hMm >= dims.wMm ? 'portrait' : 'landscape';

    if (i > 0) {
      doc.addPage([dims.wMm, dims.hMm], orient);
    }

    const availW = Math.max(10, dims.wMm - options.marginMm * 2);
    const availH = Math.max(10, dims.hMm - options.marginMm * 2);

    const imgRatio = page.width / Math.max(1, page.height);
    const boxRatio = availW / availH;

    let drawW = availW;
    let drawH = availH;
    if (imgRatio > boxRatio) {
      drawH = availW / imgRatio;
    } else {
      drawW = availH * imgRatio;
    }

    const x = options.marginMm + (availW - drawW) * 0.5;
    const y = options.marginMm + (availH - drawH) * 0.5;

    const imgData = await reencodeImage(page.processedDataUrl, jpegQuality);
    doc.addImage(imgData, 'JPEG', x, y, drawW, drawH);
  }

  return doc.output('blob');
}

export function sanitizeFilename(name: string): string {
  return (
    name
      .trim()
      .replace(/[<>:"/\\|?*]+/g, '_')
      .replace(/\s+/g, '_') || 'SmartScan_Document'
  );
}
