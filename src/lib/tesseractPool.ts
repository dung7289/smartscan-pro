import { createWorker, type Worker } from 'tesseract.js';

declare const __VIE_BUNDLED__: boolean | undefined;

export type OcrStatusListener = (status: string, pct: number) => void;

const STATUS_VI: Record<string, string> = {
  'loading tesseract core': 'Đang nạp lõi nhận diện chữ...',
  'initializing tesseract': 'Đang khởi tạo bộ đọc...',
  'loading language traineddata': 'Đang nạp từ điển nhận diện...',
  'initializing api': 'Đang chuẩn bị phân tích trang...',
  'recognizing text': 'Đang đọc chữ trên trang...',
};

const IDLE_MS = 90_000;
/** Không có tiến triển nào trong khoảng này thì coi như bị treo. */
const STALL_MS = 60_000;

let current: { langs: string; worker: Worker } | null = null;
let queue: Promise<unknown> = Promise.resolve();
let idleTimer = 0;
let listener: OcrStatusListener | undefined;
let touch: () => void = () => {};

async function dispose(): Promise<void> {
  const w = current?.worker;
  current = null;
  await w?.terminate();
}

/** Lõi OCR (và từ điển tiếng Việt nếu có lúc đóng gói) đi kèm ứng dụng, xem vite.config.ts. */
function assetBase(): string {
  return new URL('tesseract/', document.baseURI).href.replace(/\/$/, '');
}

function spawn(langs: string): Promise<Worker> {
  return new Promise((resolve, reject) => {
    // tesseract.js không báo lỗi khi tải từ điển thất bại: phải bắt qua errorHandler
    createWorker(langs, 1, {
      workerPath: `${assetBase()}/worker.min.js`,
      corePath: assetBase(),
      ...(langs === 'vie' && typeof __VIE_BUNDLED__ !== 'undefined' && __VIE_BUNDLED__
        ? { langPath: assetBase(), gzip: false }
        : {}),
      logger: (m) => {
        touch();
        listener?.(STATUS_VI[m.status] || m.status, Math.round((m.progress || 0) * 100));
      },
      errorHandler: (e: unknown) => reject(new Error(String(e))),
    }).then(resolve, (e) => reject(e instanceof Error ? e : new Error(String(e))));
  });
}

/**
 * Chạy một tác vụ OCR trên worker dùng chung: các trang nối tiếp nhau không phải nạp lại
 * từ điển, và lỗi mạng / treo luôn được trả về thay vì chờ mãi.
 */
export function withOcrWorker<T>(
  langs: string,
  onStatus: OcrStatusListener | undefined,
  job: (worker: Worker) => Promise<T>
): Promise<T> {
  const run = async (): Promise<T> => {
    window.clearTimeout(idleTimer);
    listener = onStatus;
    let stallTimer = 0;
    const stalled = new Promise<never>((_, reject) => {
      touch = () => {
        window.clearTimeout(stallTimer);
        stallTimer = window.setTimeout(
          () => reject(new Error('Bộ đọc chữ không phản hồi. Hãy kiểm tra mạng rồi thử lại.')),
          STALL_MS
        );
      };
      touch();
    });
    const work = async () => {
      if (current?.langs !== langs) {
        await dispose();
        current = { langs, worker: await spawn(langs) };
      }
      return job(current!.worker);
    };
    try {
      return await Promise.race([work(), stalled]);
    } catch (err) {
      await dispose();
      const msg = err instanceof Error ? err.message : String(err);
      throw /fetch|network|importScripts|load/i.test(msg)
        ? new Error('Chưa tải được từ điển nhận diện chữ. Lần đầu dùng cần có Internet.')
        : new Error(msg);
    } finally {
      window.clearTimeout(stallTimer);
      touch = () => {};
      listener = undefined;
      idleTimer = window.setTimeout(() => void dispose(), IDLE_MS);
    }
  };
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}
