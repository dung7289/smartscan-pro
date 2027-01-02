import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Languages,
  Loader2,
  ScanText,
  X,
} from 'lucide-react';
import { isNativeApp, saveTextNative } from '../lib/nativeBridge';
import { type OcrLanguage, recognizeTextFromImage } from '../lib/ocrService';
import type { ScannedPage } from '../types/scanner';

interface OcrModalProps {
  isOpen: boolean;
  onClose: () => void;
  pages: ScannedPage[];
  initialPageIndex: number;
  onSaveOcrText: (pageId: string, text: string) => void;
  onNotify: (msg: string) => void;
}

export const OcrModal: React.FC<OcrModalProps> = ({
  isOpen,
  onClose,
  pages,
  initialPageIndex,
  onSaveOcrText,
  onNotify,
}) => {
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const [lang, setLang] = useState<OcrLanguage>('vie+eng');
  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [progress, setProgress] = useState(0);
  const [resultText, setResultText] = useState<string>(
    pages[initialPageIndex]?.ocrText || ''
  );
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const targetPages =
    scope === 'current'
      ? [pages[initialPageIndex]].filter(Boolean)
      : pages;

  const handleRunOcr = async () => {
    if (targetPages.length === 0) return;
    setRunning(true);
    setProgress(5);
    setStatusText('Đang chuẩn bị nhận diện văn bản...');

    try {
      const combined: string[] = [];
      for (let i = 0; i < targetPages.length; i++) {
        const page = targetPages[i];
        const text = await recognizeTextFromImage(
          page.processedDataUrl,
          lang,
          (info) => {
            const overall = Math.round(
              ((i + info.progress / 100) / targetPages.length) * 100
            );
            setProgress(overall);
            setStatusText(
              targetPages.length > 1
                ? `Trang ${i + 1}/${targetPages.length}: ${info.status}`
                : info.status
            );
          }
        );
        onSaveOcrText(page.id, text);
        combined.push(
          targetPages.length > 1 ? `--- Trang ${i + 1} ---\n${text}` : text
        );
      }
      setResultText(combined.join('\n\n'));
      setStatusText('Nhận diện hoàn tất!');
      setProgress(100);
    } catch (err) {
      setStatusText(
        `Lỗi OCR: ${err instanceof Error ? err.message : 'Vui lòng kiểm tra kết nối mạng lần đầu để tải gói ngôn ngữ Tiếng Việt.'}`
      );
    } finally {
      setRunning(false);
    }
  };

  const handleCopy = async () => {
    if (!resultText) return;
    try {
      await navigator.clipboard.writeText(resultText);
    } catch {
      // Trang mở qua http://<ip> không có Clipboard API
      const ta = document.createElement('textarea');
      ta.value = resultText;
      ta.style.position = 'fixed';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) {
        onNotify('Trình duyệt không cho sao chép. Hãy chọn chữ rồi sao chép bằng tay.');
        return;
      }
    }
    setCopied(true);
    onNotify('Đã sao chép văn bản OCR');
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadTxt = async () => {
    if (isNativeApp()) {
      const msg = await saveTextNative('SmartScan_OCR.txt', resultText);
      onNotify(msg);
      return;
    }
    const blob = new Blob([resultText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SmartScan_OCR.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <ScanText className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Nhận diện Văn bản OCR (Tiếng Việt / Anh)
              </h2>
              <p className="text-xs text-slate-500">
                Trích xuất chữ từ ảnh đã làm nét để chỉnh sửa & sao chép
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5">
            <Languages className="h-4 w-4 text-slate-500" />
            <select
              value={lang}
              onChange={(e) => setLang(e.target.value as OcrLanguage)}
              disabled={running}
              className="bg-transparent text-xs font-semibold text-slate-800 outline-none sm:text-sm"
            >
              <option value="vie+eng">Tiếng Việt + Tiếng Anh</option>
              <option value="vie">Chỉ Tiếng Việt</option>
              <option value="eng">Chỉ Tiếng Anh</option>
            </select>
          </div>

          {pages.length > 1 && (
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'current' | 'all')}
              disabled={running}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none sm:text-sm"
            >
              <option value="current">
                Chỉ trang hiện tại (Trang {initialPageIndex + 1})
              </option>
              <option value="all">Tất cả {pages.length} trang</option>
            </select>
          )}

          <button
            type="button"
            disabled={running}
            onClick={handleRunOcr}
            className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60 cursor-pointer"
          >
            {running ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ScanText className="h-4 w-4" />
            )}
            <span>{running ? 'Đang đọc...' : 'Bắt đầu nhận diện'}</span>
          </button>
        </div>

        {(running || statusText) && (
          <div className="mt-3 rounded-xl bg-slate-50 p-3">
            <div className="flex items-center justify-between text-xs font-medium text-slate-600">
              <span>{statusText}</span>
              <span>{progress}%</span>
            </div>
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-200"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        )}

        <textarea
          value={resultText}
          onChange={(e) => setResultText(e.target.value)}
          placeholder="Bấm 'Bắt đầu nhận diện' để trích xuất văn bản từ ảnh quét..."
          className="mt-3 min-h-[220px] flex-1 resize-y rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm leading-relaxed text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
        />

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={!resultText}
            onClick={handleDownloadTxt}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 sm:text-sm cursor-pointer"
          >
            <Download className="h-4 w-4" />
            <span>Tải .TXT</span>
          </button>
          <button
            type="button"
            disabled={!resultText}
            onClick={handleCopy}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40 sm:text-sm cursor-pointer"
          >
            {copied ? (
              <Check className="h-4 w-4 text-emerald-400" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
            <span>{copied ? 'Đã sao chép' : 'Sao chép chữ'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
