import { loadImageElement } from './scannerEngine';
import { withOcrWorker } from './tesseractPool';

export type OcrLanguage = 'vie+eng' | 'vie' | 'eng';

export interface OcrProgress {
  status: string;
  progress: number; // 0..100
}

/** Dưới mức này thường là trang nằm ngang / lộn ngược chứ không phải chữ mờ. */
const LOW_CONFIDENCE = 60;

function rotateImage(img: HTMLImageElement, deg: number): HTMLCanvasElement {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = deg % 180 ? h : w;
  c.height = deg % 180 ? w : h;
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(img, -w / 2, -h / 2);
  return c;
}

/**
 * Runs Vietnamese/English OCR on a processed document image using Tesseract.js.
 */
export async function recognizeTextFromImage(
  imageDataUrl: string,
  lang: OcrLanguage = 'vie+eng',
  onProgress?: (info: OcrProgress) => void
): Promise<string> {
  const read = (langs: OcrLanguage) =>
    withOcrWorker(
      langs,
      (status, progress) => onProgress?.({ status, progress }),
      async (worker) => {
        let best = (await worker.recognize(imageDataUrl)).data;
        if (best.confidence < LOW_CONFIDENCE) {
          const img = await loadImageElement(imageDataUrl);
          for (const deg of [270, 90, 180]) {
            const turned = (await worker.recognize(rotateImage(img, deg))).data;
            if (turned.confidence > best.confidence) best = turned;
            if (best.confidence >= LOW_CONFIDENCE) break;
          }
        }
        return best.text.trim();
      }
    );
  try {
    return await read(lang);
  } catch (err) {
    // Không có mạng để tải từ điển tiếng Anh: bộ tiếng Việt đi kèm vẫn đọc được chữ Latin
    if (lang !== 'vie+eng') throw err;
    return read('vie');
  }
}
