import type {
  PaperDetectionResult,
  PaperSizeId,
  PaperSizeSpec,
  QuadCorners,
} from '../types/scanner';

export const PAPER_SPECS: Record<Exclude<PaperSizeId, 'auto' | 'RECEIPT'>, PaperSizeSpec> = {
  A4: {
    id: 'A4',
    label: 'A4 (210 × 297 mm)',
    shortLabel: 'A4',
    widthMm: 210,
    heightMm: 297,
    standardRatio: 297 / 210, // 1.41428
    description: 'Khổ văn bản chuẩn quốc tế phổ biến nhất',
  },
  A5: {
    id: 'A5',
    label: 'A5 (148 × 210 mm)',
    shortLabel: 'A5',
    widthMm: 148,
    heightMm: 210,
    standardRatio: 210 / 148, // 1.4189
    description: 'Sổ tay, hóa đơn bán lẻ, giấy nửa A4',
  },
  A3: {
    id: 'A3',
    label: 'A3 (297 × 420 mm)',
    shortLabel: 'A3',
    widthMm: 297,
    heightMm: 420,
    standardRatio: 420 / 297, // 1.4141
    description: 'Bản vẽ kỹ thuật, bảng biểu cỡ lớn',
  },
  B5: {
    id: 'B5',
    label: 'B5 (176 × 250 mm)',
    shortLabel: 'B5',
    widthMm: 176,
    heightMm: 250,
    standardRatio: 250 / 176, // 1.4204
    description: 'Sách, vở ghi chép khổ B5',
  },
  Letter: {
    id: 'Letter',
    label: 'Letter (215.9 × 279.4 mm)',
    shortLabel: 'Letter',
    widthMm: 215.9,
    heightMm: 279.4,
    standardRatio: 279.4 / 215.9, // 1.2941
    description: 'Khổ giấy văn phòng chuẩn Mỹ',
  },
  Legal: {
    id: 'Legal',
    label: 'Legal (215.9 × 355.6 mm)',
    shortLabel: 'Legal',
    widthMm: 215.9,
    heightMm: 355.6,
    standardRatio: 355.6 / 215.9, // 1.6471
    description: 'Giấy hợp đồng pháp lý khổ dài',
  },
  ID_CARD: {
    id: 'ID_CARD',
    label: 'CCCD / Thẻ ID (85.6 × 54 mm)',
    shortLabel: 'CCCD / Thẻ',
    widthMm: 53.98,
    heightMm: 85.6,
    standardRatio: 85.6 / 53.98, // 1.5858
    description: 'Căn cước công dân, bằng lái xe, thẻ ATM (ID-1)',
  },
  BUSINESS_CARD: {
    id: 'BUSINESS_CARD',
    label: 'Danh thiếp (90 × 54 mm)',
    shortLabel: 'Danh thiếp',
    widthMm: 54,
    heightMm: 90,
    standardRatio: 90 / 54, // 1.6667
    description: 'Card visit / Name card tiêu chuẩn',
  },
};

export const PAPER_QUICK_LIST: PaperSizeSpec[] = [
  {
    id: 'auto',
    label: 'Tự nhận diện',
    shortLabel: 'Tự động',
    widthMm: 210,
    heightMm: 297,
    standardRatio: 1.4142,
    description: 'Tự động xác định khổ giấy từ 4 góc',
  },
  PAPER_SPECS.A4,
  PAPER_SPECS.A5,
  PAPER_SPECS.A3,
  PAPER_SPECS.B5,
  PAPER_SPECS.Letter,
  PAPER_SPECS.Legal,
  PAPER_SPECS.ID_CARD,
  PAPER_SPECS.BUSINESS_CARD,
  {
    id: 'RECEIPT',
    label: 'Hóa đơn / Tự do',
    shortLabel: 'Khổ dài',
    widthMm: 80,
    heightMm: 200,
    standardRatio: 2.5,
    description: 'Giữ nguyên tỷ lệ thực tế sau khi nắn thẳng',
  },
];

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

/**
 * Estimates the true aspect ratio (width / height) of a planar rectangle
 * photographed under perspective distortion (Zhang / Whitehouse planar homography estimator).
 */
export function estimateRectAspectRatio(
  corners: QuadCorners,
  imgWidth: number,
  imgHeight: number
): { widthPx: number; heightPx: number; ratioWH: number } {
  const pts = corners.map((c) => ({
    x: c.x * imgWidth,
    y: c.y * imgHeight,
  }));

  const [tl, tr, br, bl] = pts;
  const topW = dist(tl.x, tl.y, tr.x, tr.y);
  const bottomW = dist(bl.x, bl.y, br.x, br.y);
  const leftH = dist(tl.x, tl.y, bl.x, bl.y);
  const rightH = dist(tr.x, tr.y, br.x, br.y);

  const avgW = Math.max(1, (topW + bottomW) * 0.5);
  const avgH = Math.max(1, (leftH + rightH) * 0.5);
  const rawRatio = avgW / avgH;

  // Perspective 3D focal-plane correction when opposite edges converge strongly
  const cx = imgWidth * 0.5;
  const cy = imgHeight * 0.5;

  const m1x = tl.x - cx;
  const m1y = tl.y - cy;
  const m2x = tr.x - cx;
  const m2y = tr.y - cy;
  const m3x = bl.x - cx;
  const m3y = bl.y - cy;
  const m4x = br.x - cx;
  const m4y = br.y - cy;

  // Compute k2, k3 from m4 = k2*m2 + k3*m3 - m1 (in homogeneous plane up to scale)
  // Using 3x3 cross products:
  // [m1, m2, m3] in homogeneous coords (x, y, 1)
  const det = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) =>
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) +
    a[2] * (b[0] * c[1] - b[1] * c[0]);

  const v1: [number, number, number] = [m1x, m1y, 1];
  const v2: [number, number, number] = [m2x, m2y, 1];
  const v3: [number, number, number] = [m3x, m3y, 1];
  const v4: [number, number, number] = [m4x, m4y, 1];

  const d123 = det(v1, v2, v3);
  if (Math.abs(d123) > 1e-4) {
    const k2 = det(v1, v4, v3) / d123;
    const k3 = det(v1, v2, v4) / d123;

    // Focal length squared estimate from orthogonality of paper corners
    if (Math.abs(k2 - 1) > 0.03 && Math.abs(k3 - 1) > 0.03) {
      const num = -(
        (k2 * m2x - m1x) * (k3 * m3x - m1x) +
        (k2 * m2y - m1y) * (k3 * m3y - m1y)
      );
      const denom = (k2 - 1) * (k3 - 1);
      const f2 = num / denom;

      // Typical camera focal length squared in pixels lies in [0.4*D^2, 6*D^2]
      const diag = Math.hypot(imgWidth, imgHeight);
      if (f2 > 0.25 * diag * diag && f2 < 9 * diag * diag) {
        const wSq =
          Math.pow(k2 * m2x - m1x, 2) +
          Math.pow(k2 * m2y - m1y, 2) +
          Math.pow(k2 - 1, 2) * f2;
        const hSq =
          Math.pow(k3 * m3x - m1x, 2) +
          Math.pow(k3 * m3y - m1y, 2) +
          Math.pow(k3 - 1, 2) * f2;

        if (wSq > 0 && hSq > 0) {
          const perspRatio = Math.sqrt(wSq / hSq);
          // Only trust perspective estimate if within sensible range of rawRatio (avoids degenerate extremes)
          if (perspRatio > rawRatio * 0.65 && perspRatio < rawRatio * 1.45) {
            // Blend 65% perspective-corrected + 35% average edge ratio for stability
            const blended = perspRatio * 0.65 + rawRatio * 0.35;
            return {
              widthPx: avgW,
              heightPx: avgW / blended,
              ratioWH: blended,
            };
          }
        }
      }
    }
  }

  return {
    widthPx: avgW,
    heightPx: avgH,
    ratioWH: rawRatio,
  };
}

/**
 * Classifies detected document corners into the most likely physical paper size.
 */
export function classifyPaperSize(
  corners: QuadCorners,
  imgWidth: number,
  imgHeight: number,
  rotation: 0 | 90 | 180 | 270 = 0
): PaperDetectionResult {
  const est = estimateRectAspectRatio(corners, imgWidth, imgHeight);
  const rotatedRatioWH = rotation === 90 || rotation === 270 ? 1 / est.ratioWH : est.ratioWH;

  const orientation: 'portrait' | 'landscape' = rotatedRatioWH <= 1.02 ? 'portrait' : 'landscape';
  const r = rotatedRatioWH >= 1 ? rotatedRatioWH : 1 / Math.max(0.05, rotatedRatioWH);

  // Receipt / Extra-long strip
  if (r > 1.82) {
    return {
      sizeId: 'RECEIPT',
      label: orientation === 'portrait' ? 'Hóa đơn / Khổ dài' : 'Biểu ngữ / Khổ ngang dài',
      widthMm: orientation === 'portrait' ? 80 : Math.round(80 * r),
      heightMm: orientation === 'portrait' ? Math.round(80 * r) : 80,
      orientation,
      measuredRatio: r,
      standardRatio: r,
      confidence: Math.round(Math.max(70, 92 - (r - 1.82) * 8)),
      alternatives: ['Legal', 'BUSINESS_CARD'],
    };
  }

  // Evaluate similarity against physical paper standards
  // ISO A-series (A4, A5, A3) and B5 all share ~1.414..1.42 ratio.
  // Portrait midpoint between A4 (1.414) and Legal (1.647) is 1.530;
  // Landscape midpoint between A4 (1.414) and ID_CARD (1.586) is 1.500.
  const a4Upper = orientation === 'portrait' ? 1.525 : 1.499;
  if (r > 1.335 && r <= a4Upper) {
    const diff = Math.abs(r - 1.4142);
    const conf = Math.round(Math.max(75, Math.min(99, 99 - diff * 220)));
    return {
      sizeId: 'A4',
      label: `A4 ${orientation === 'portrait' ? 'Dọc' : 'Ngang'} (210 × 297 mm)`,
      widthMm: orientation === 'portrait' ? 210 : 297,
      heightMm: orientation === 'portrait' ? 297 : 210,
      orientation,
      measuredRatio: r,
      standardRatio: PAPER_SPECS.A4.standardRatio,
      confidence: conf,
      alternatives: ['A5', 'A3', 'B5'],
    };
  }

  // US Letter (1.2941)
  if (r >= 1.18 && r <= 1.335) {
    const diff = Math.abs(r - PAPER_SPECS.Letter.standardRatio);
    const conf = Math.round(Math.max(70, Math.min(97, 97 - diff * 220)));
    return {
      sizeId: 'Letter',
      label: `Letter ${orientation === 'portrait' ? 'Dọc' : 'Ngang'} (216 × 279 mm)`,
      widthMm: orientation === 'portrait' ? 215.9 : 279.4,
      heightMm: orientation === 'portrait' ? 279.4 : 215.9,
      orientation,
      measuredRatio: r,
      standardRatio: PAPER_SPECS.Letter.standardRatio,
      confidence: conf,
      alternatives: ['A4', 'A5'],
    };
  }

  // ID Card (1.5858) vs Legal (1.6471) vs Business Card (1.6667)
  if (r > a4Upper && r <= 1.82) {
    if (orientation === 'landscape') {
      // Landscape cards are overwhelmingly CCCD / Bank card or Business card
      const diffId = Math.abs(r - PAPER_SPECS.ID_CARD.standardRatio);
      const diffBiz = Math.abs(r - PAPER_SPECS.BUSINESS_CARD.standardRatio);
      if (diffId <= diffBiz + 0.015) {
        const conf = Math.round(Math.max(74, Math.min(98, 98 - diffId * 180)));
        return {
          sizeId: 'ID_CARD',
          label: 'CCCD / Thẻ ID (85.6 × 54 mm)',
          widthMm: 85.6,
          heightMm: 53.98,
          orientation: 'landscape',
          measuredRatio: r,
          standardRatio: PAPER_SPECS.ID_CARD.standardRatio,
          confidence: conf,
          alternatives: ['BUSINESS_CARD', 'Legal'],
        };
      }
      const conf = Math.round(Math.max(72, Math.min(96, 96 - diffBiz * 160)));
      return {
        sizeId: 'BUSINESS_CARD',
        label: 'Danh thiếp (90 × 54 mm)',
        widthMm: 90,
        heightMm: 54,
        orientation: 'landscape',
        measuredRatio: r,
        standardRatio: PAPER_SPECS.BUSINESS_CARD.standardRatio,
        confidence: conf,
        alternatives: ['ID_CARD', 'Legal'],
      };
    } else {
      // Portrait tall document -> Legal or portrait ID/Card
      const diffLegal = Math.abs(r - PAPER_SPECS.Legal.standardRatio);
      const conf = Math.round(Math.max(72, Math.min(96, 96 - diffLegal * 170)));
      return {
        sizeId: 'Legal',
        label: 'Legal Dọc (216 × 356 mm)',
        widthMm: 215.9,
        heightMm: 355.6,
        orientation: 'portrait',
        measuredRatio: r,
        standardRatio: PAPER_SPECS.Legal.standardRatio,
        confidence: conf,
        alternatives: ['A4', 'ID_CARD'],
      };
    }
  }

  // Fallback near square or custom ratio
  return {
    sizeId: 'auto',
    label: `Khổ tự do (${orientation === 'portrait' ? 'Dọc' : 'Ngang'} 1:${r.toFixed(2)})`,
    widthMm: orientation === 'portrait' ? 210 : Math.round(210 * r),
    heightMm: orientation === 'portrait' ? Math.round(210 * r) : 210,
    orientation,
    measuredRatio: r,
    standardRatio: r,
    confidence: 70,
    alternatives: ['A4', 'Letter', 'ID_CARD'],
  };
}

export function getTargetAspectRatio(
  paperSize: PaperSizeId,
  detected: PaperDetectionResult
): number | undefined {
  if (paperSize === 'auto' || paperSize === 'RECEIPT') {
    return undefined; // Keep natural aspect ratio
  }
  const spec = PAPER_SPECS[paperSize];
  if (!spec) return undefined;
  return detected.orientation === 'portrait'
    ? 1 / spec.standardRatio
    : spec.standardRatio;
}

export function buildPaperInfoForSelection(
  paperSize: PaperSizeId,
  detected: PaperDetectionResult
): PaperDetectionResult {
  if (paperSize === 'auto') {
    return detected;
  }
  if (paperSize === 'RECEIPT') {
    return {
      ...detected,
      sizeId: 'RECEIPT',
      label: 'Khổ dài / Hóa đơn',
      confidence: 100,
    };
  }
  const spec = PAPER_SPECS[paperSize];
  const isPortrait = detected.orientation === 'portrait';
  return {
    sizeId: spec.id,
    label: `${spec.shortLabel} ${isPortrait ? 'Dọc' : 'Ngang'} (${isPortrait ? spec.widthMm : spec.heightMm} × ${isPortrait ? spec.heightMm : spec.widthMm} mm)`,
    widthMm: isPortrait ? spec.widthMm : spec.heightMm,
    heightMm: isPortrait ? spec.heightMm : spec.widthMm,
    orientation: detected.orientation,
    measuredRatio: detected.measuredRatio,
    standardRatio: spec.standardRatio,
    confidence: 100,
    alternatives: detected.alternatives,
  };
}
