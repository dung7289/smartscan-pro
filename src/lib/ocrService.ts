import { createWorker } from 'tesseract.js';

export type OcrLanguage = 'vie+eng' | 'vie' | 'eng';

export interface OcrProgress {
  status: string;
  progress: number; // 0..100
}

/**
 * Runs Vietnamese/English OCR on a processed document image using Tesseract.js.
 */
export async function recognizeTextFromImage(
  imageDataUrl: string,
  lang: OcrLanguage = 'vie+eng',
  onProgress?: (info: OcrProgress) => void
): Promise<string> {
  const statusMap: Record<string, string> = {
    'loading tesseract core': 'Đang nạp lõi nhận diện OCR...',
    'initializing tesseract': 'Đang khởi tạo bộ đọc...',
    'loading language traineddata': 'Đang tải bộ từ điển Tiếng Việt / Anh...',
    'initializing api': 'Đang chuẩn bị phân tích trang...',
    'recognizing text': 'Đang nhận diện ký tự trên trang...',
  };

  const worker = await createWorker(lang, 1, {
    logger: (m) => {
      if (onProgress) {
        onProgress({
          status: statusMap[m.status] || m.status,
          progress: Math.round((m.progress || 0) * 100),
        });
      }
    },
  });

  try {
    const result = await worker.recognize(imageDataUrl);
    return result.data.text.trim();
  } finally {
    await worker.terminate();
  }
}
