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

function det3(
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number]
): number {
  return (
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) +
    a[2] * (b[0] * c[1] - b[1] * c[0])
  );
}

/**
 * Estimates the true 3D physical aspect ratio (width / height) of a planar rectangle
 * photographed under perspective distortion (Zhang & Whitehouse planar homography estimator
 * with smartphone focal-length prior for single-axis pitch/yaw tilt).
 */
export function estimateRectAspectRatio(
  corners: QuadCorners,
  imgWidth: number,
  imgHeight: number
): { widthPx: number; heightPx: number; ratioWH: number; perspectiveCorrected: boolean } {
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

  // Optical center approximation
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

  const v1: [number, number, number] = [m1x, m1y, 1];
  const v2: [number, number, number] = [m2x, m2y, 1];
  const v3: [number, number, number] = [m3x, m3y, 1];
  const v4: [number, number, number] = [m4x, m4y, 1];

  // Solve k2*v2 + k3*v3 - k4*v4 = v1 (correct Zhang & Whitehouse denominators!)
  const denom2 = det3(v2, v4, v3);
  const denom3 = det3(v3, v4, v2);

  if (Math.abs(denom2) > 1e-3 && Math.abs(denom3) > 1e-3) {
    const k2 = det3(v1, v4, v3) / denom2;
    const k3 = det3(v1, v4, v2) / denom3;

    // Positive finite depth ratios are required for a physically valid quadrilateral
    if (k2 > 0.45 && k2 < 2.2 && k3 > 0.45 && k3 < 2.2) {
      const tiltStrength = Math.max(Math.abs(k2 - 1), Math.abs(k3 - 1));
      if (tiltStrength > 0.025) {
        const diag = Math.hypot(imgWidth, imgHeight);
        // Smartphone main camera prior (~26-28mm full-frame equiv => f ≈ 0.85 * max(W, H))
        const fPrior = 0.85 * Math.max(imgWidth, imgHeight);
        const f2Prior = fPrior * fPrior;
        let f2 = f2Prior;

        // When both opposite edge pairs converge meaningfully, estimate focal length from orthogonality
        if (Math.abs(k2 - 1) > 0.06 && Math.abs(k3 - 1) > 0.06) {
          const num = -(
            (k2 * m2x - m1x) * (k3 * m3x - m1x) +
            (k2 * m2y - m1y) * (k3 * m3y - m1y)
          );
          const denom = (k2 - 1) * (k3 - 1);
          const f2Orth = num / denom;
          if (f2Orth > 0.2 * diag * diag && f2Orth < 6.0 * diag * diag) {
            // Smoothly blend orthogonality estimate with smartphone focal prior for stability
            const weightOrth = Math.min(0.75, (Math.min(Math.abs(k2 - 1), Math.abs(k3 - 1)) - 0.04) * 4);
            f2 = f2Orth * Math.max(0.2, weightOrth) + f2Prior * (1 - Math.max(0.2, weightOrth));
          }
        }

        const f = Math.sqrt(f2);
        const w3d = Math.hypot(k2 * m2x - m1x, k2 * m2y - m1y, (k2 - 1) * f);
        const h3d = Math.hypot(k3 * m3x - m1x, k3 * m3y - m1y, (k3 - 1) * f);

        if (w3d > 1e-2 && h3d > 1e-2) {
          const perspRatio = w3d / h3d;
          // Reject degenerate spikes while allowing strong pitch corrections (e.g. 40-50 deg tilt)
          if (perspRatio > rawRatio * 0.45 && perspRatio < rawRatio * 2.15) {
            // Scale output pixel estimate preserving max physical visual scale
            const outW = Math.max(avgW, Math.min(topW, bottomW) * 1.04);
            return {
              widthPx: outW,
              heightPx: outW / perspRatio,
              ratioWH: perspRatio,
              perspectiveCorrected: true,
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
    perspectiveCorrected: false,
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

  // Compute approximate normalized quad area (helps distinguish small ID cards from Legal sheets)
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const p = corners[i];
    const q = corners[(i + 1) % 4];
    area2 += p.x * q.y - q.x * p.y;
  }
  const areaFrac = Math.abs(area2) * 0.5;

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

  // ISO A-series (A4, A5, A3) and B5 all share ~1.414..1.420 ratio
  const a4Upper = orientation === 'portrait' ? 1.51 : 1.495;
  if (r >= 1.34 && r <= a4Upper) {
    const diff = Math.abs(r - PAPER_SPECS.A4.standardRatio);
    const conf = Math.round(Math.max(78, Math.min(99, 99 - diff * 210)));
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
  if (r >= 1.20 && r < 1.34) {
    const diff = Math.abs(r - PAPER_SPECS.Letter.standardRatio);
    const conf = Math.round(Math.max(72, Math.min(97, 97 - diff * 220)));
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

  // ID Card (1.5858) vs Business Card (1.6667) vs Legal (1.6471)
  if (r > a4Upper && r <= 1.82) {
    if (orientation === 'landscape') {
      const diffId = Math.abs(r - PAPER_SPECS.ID_CARD.standardRatio);
      const diffBiz = Math.abs(r - PAPER_SPECS.BUSINESS_CARD.standardRatio);
      if (diffId <= diffBiz + 0.015) {
        const conf = Math.round(Math.max(76, Math.min(98, 98 - diffId * 180)));
        return {
          sizeId: 'ID_CARD',
          label: 'CCCD / Thẻ ID (85.6 × 54 mm)',
          widthMm: 85.6,
          heightMm: 53.98,
          orientation: 'landscape',
          measuredRatio: r,
          standardRatio: PAPER_SPECS.ID_CARD.standardRatio,
          confidence: conf,
          alternatives: ['BUSINESS_CARD', 'A4'],
        };
      }
      const conf = Math.round(Math.max(74, Math.min(96, 96 - diffBiz * 160)));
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
    }

    // Portrait: recognize ID_CARD when close to 1.586 (especially smaller card captures)
    if (r <= 1.615 && areaFrac < 0.55) {
      const diffId = Math.abs(r - PAPER_SPECS.ID_CARD.standardRatio);
      const conf = Math.round(Math.max(74, Math.min(96, 96 - diffId * 180)));
      return {
        sizeId: 'ID_CARD',
        label: 'CCCD / Thẻ ID Dọc (54 × 85.6 mm)',
        widthMm: 53.98,
        heightMm: 85.6,
        orientation: 'portrait',
        measuredRatio: r,
        standardRatio: PAPER_SPECS.ID_CARD.standardRatio,
        confidence: conf,
        alternatives: ['Legal', 'A4'],
      };
    }

    const diffLegal = Math.abs(r - PAPER_SPECS.Legal.standardRatio);
    const conf = Math.round(Math.max(74, Math.min(96, 96 - diffLegal * 170)));
    return {
      sizeId: 'Legal',
      label: 'Legal Dọc (216 × 356 mm)',
      widthMm: 215.9,
      heightMm: 355.6,
      orientation: 'portrait',
      measuredRatio: r,
      standardRatio: PAPER_SPECS.Legal.standardRatio,
      confidence: conf,
      alternatives: ['ID_CARD', 'A4'],
    };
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
  detected: PaperDetectionResult,
  lockStandardRatio = true
): number | undefined {
  const effectiveId =
    paperSize === 'auto'
      ? lockStandardRatio && detected.sizeId !== 'auto' && detected.confidence >= 76
        ? detected.sizeId
        : 'auto'
      : paperSize;

  if (effectiveId === 'auto' || effectiveId === 'RECEIPT') {
    // Return 3D perspective-corrected natural ratio to prevent squashed/wide warps
    if (detected.measuredRatio >= 1.0) {
      return detected.orientation === 'portrait'
        ? 1 / detected.measuredRatio
        : detected.measuredRatio;
    }
    return undefined;
  }

  const spec = PAPER_SPECS[effectiveId];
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
