import type {
  FilterAdjustments,
  FilterMode,
  PageRotation,
  PaperDetectionResult,
  PaperSizeId,
  QuadCorners,
  ScannedPage,
} from '../types/scanner';
import { renderRedactedCanvas } from './nameRedactor';
import { type PageGeometry, remapRedactions } from './pageGeometry';
import { getTargetAspectRatio } from './paperSizes';
import { applyEnhancementFilter, loadImageElement, warpPerspective } from './scannerEngine';

/** Ảnh gốc lớn hơn mức này chỉ tốn bộ nhớ chứ không nét thêm (đầu ra tối đa 3200px). */
const MAX_SOURCE_DIM = 4096;

export interface PageSettings {
  corners: QuadCorners;
  rotation: PageRotation;
  paperSize: PaperSizeId;
  paper: PaperDetectionResult;
  lockStandardRatio: boolean;
  filter: FilterMode;
  adjustments: FilterAdjustments;
}

/**
 * Thu khung cắt vào trong một chút (~0,25%) để mép trang không dính vệt mặt bàn.
 * Cạnh nằm đúng mép ảnh (ảnh toàn khung) thì giữ nguyên.
 */
function insetCorners(c: QuadCorners, w: number, h: number): QuadCorners {
  const sides = c.map((p, i) => {
    const q = c[(i + 1) % 4];
    return Math.hypot((p.x - q.x) * w, (p.y - q.y) * h);
  });
  const t = Math.min(0.02, Math.max(0.005, 4 / Math.max(1, Math.min(...sides))));
  const cx = c.reduce((s, p) => s + p.x, 0) / 4;
  const cy = c.reduce((s, p) => s + p.y, 0) / 4;
  const pull = (v: number, m: number) => (v < 0.003 || v > 0.997 ? v : v + (m - v) * t);
  return c.map((p) => ({ x: pull(p.x, cx), y: pull(p.y, cy) })) as QuadCorners;
}

export function warpPage(
  img: HTMLImageElement | HTMLCanvasElement,
  s: PageSettings,
  maxDimension?: number
): HTMLCanvasElement {
  const size = s.paperSize === 'auto' ? s.paper.sizeId : s.paperSize;
  const w = ('naturalWidth' in img && img.naturalWidth) || img.width;
  const h = ('naturalHeight' in img && img.naturalHeight) || img.height;
  return warpPerspective(img, insetCorners(s.corners, w, h), {
    targetRatio: getTargetAspectRatio(size, s.paper, s.lockStandardRatio),
    maxDimension,
    rotation: s.rotation,
  });
}

export type RedactionFields = Pick<
  ScannedPage,
  'redactions' | 'redactionStyle' | 'redactionRule' | 'idMaskRule'
>;

export type RenderedPage = Pick<
  ScannedPage,
  'processedDataUrl' | 'unredactedDataUrl' | 'width' | 'height'
> &
  RedactionFields;

export const canvasToJpeg = (c: HTMLCanvasElement) => c.toDataURL('image/jpeg', 0.92);

/** Ghép ảnh đã xử lý với các vùng che cũ (được tính lại vị trí theo khung cắt / góc xoay mới). */
export function finishPage(
  enhanced: HTMLCanvasElement,
  prior: (RedactionFields & PageGeometry) | undefined,
  next: PageGeometry
): RenderedPage {
  const clean = canvasToJpeg(enhanced);
  const size = { width: enhanced.width, height: enhanced.height };
  if (!prior?.redactions?.length) {
    return { ...size, processedDataUrl: clean, unredactedDataUrl: undefined, redactions: undefined };
  }
  const redactions = remapRedactions(prior.redactions, prior, next);
  const style = prior.redactionStyle ?? 'dots_white';
  return {
    ...size,
    processedDataUrl: canvasToJpeg(renderRedactedCanvas(enhanced, redactions, style)),
    unredactedDataUrl: clean,
    redactions,
    redactionStyle: style,
    redactionRule: prior.redactionRule,
    idMaskRule: prior.idMaskRule,
  };
}

/** Dựng lại một trang đã lưu với cài đặt mới mà vẫn giữ nguyên các vùng đã che. */
export async function rerenderPage(
  page: ScannedPage,
  settings: PageSettings,
  img?: HTMLImageElement
): Promise<RenderedPage> {
  const source = img ?? (await loadImageElement(page.originalDataUrl));
  const enhanced = applyEnhancementFilter(
    warpPage(source, settings),
    settings.filter,
    settings.adjustments
  );
  return finishPage(enhanced, page, settings);
}

/** Thu nhỏ ảnh nhập quá lớn (camera 48–200MP) để không tràn bộ nhớ điện thoại. */
export async function normalizeImport(
  dataUrl: string
): Promise<{ dataUrl: string; img: HTMLImageElement; width: number; height: number }> {
  const img = await loadImageElement(dataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = MAX_SOURCE_DIM / Math.max(w, h);
  if (scale >= 1) return { dataUrl, img, width: w, height: h };
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const url = canvasToJpeg(c);
  return { dataUrl: url, img: await loadImageElement(url), width: c.width, height: c.height };
}
