import React, { useState } from 'react';
import {
  Download,
  FileText,
  FolderCheck,
  ImageDown,
  Share2,
  X,
} from 'lucide-react';
import {
  isNativeApp,
  saveImagesNative,
  saveOrSharePdfNative,
} from '../lib/nativeBridge';
import {
  exportPagesToPdfBlob,
  type PdfLayoutMode,
  sanitizeFilename,
} from '../lib/pdfExporter';
import { savePdfToServerExports } from '../lib/storageSync';
import type { ScanDocument } from '../types/scanner';

interface ExportPdfModalProps {
  isOpen: boolean;
  onClose: () => void;
  doc: ScanDocument;
  onNotify: (msg: string) => void;
}

export const ExportPdfModal: React.FC<ExportPdfModalProps> = ({
  isOpen,
  onClose,
  doc,
  onNotify,
}) => {
  const hasMultipleIdCards =
    doc.pages.length >= 2 &&
    doc.pages.some(
      (p) =>
        p.paperSize === 'ID_CARD' ||
        p.paperInfo.sizeId === 'ID_CARD' ||
        p.paperSize === 'BUSINESS_CARD'
    );

  const [layoutMode, setLayoutMode] = useState<PdfLayoutMode>(
    hasMultipleIdCards ? 'id_card_2in1_a4' : 'per_page'
  );
  const [marginMm, setMarginMm] = useState<0 | 8 | 15>(8);
  const [quality, setQuality] = useState<'compact' | 'standard' | 'print'>('standard');
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  const baseName = sanitizeFilename(doc.title);
  const native = isNativeApp();

  const generateBlob = () =>
    exportPagesToPdfBlob(doc.pages, {
      title: doc.title,
      layoutMode,
      marginMm,
      quality,
    });

  const handleDownloadPdf = async () => {
    setBusy(true);
    try {
      const blob = await generateBlob();
      if (native) {
        const msg = await saveOrSharePdfNative(`${baseName}.pdf`, blob, 'save');
        onNotify(msg);
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseName}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`Đã tải xuống ${baseName}.pdf`);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveToPcFolder = async () => {
    setBusy(true);
    try {
      const blob = await generateBlob();
      const res = await savePdfToServerExports(`${baseName}.pdf`, blob);
      if (res) {
        onNotify(`Đã lưu PDF vào máy tính: ${res.savedPath}`);
      } else {
        onNotify(
          native
            ? 'Chưa kết nối server PC (vào mục Kết nối PC để nhập IP). Đang lưu vào điện thoại...'
            : 'Không kết nối được server PC. Đang tải PDF trực tiếp về máy...'
        );
        await handleDownloadPdf();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleShareAndroid = async () => {
    setBusy(true);
    try {
      const blob = await generateBlob();
      if (native) {
        const msg = await saveOrSharePdfNative(`${baseName}.pdf`, blob, 'share');
        onNotify(msg);
        return;
      }
      const file = new File([blob], `${baseName}.pdf`, {
        type: 'application/pdf',
      });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          title: doc.title,
          text: `Tài liệu quét từ SmartScan Pro (${doc.pages.length} trang)`,
          files: [file],
        });
        onNotify('Đã mở bảng chia sẻ PDF!');
      } else {
        await handleDownloadPdf();
      }
    } catch {
      // User cancelled share dialog
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadJpgs = async () => {
    if (native) {
      setBusy(true);
      try {
        const msg = await saveImagesNative(
          baseName,
          doc.pages.map((p) => p.processedDataUrl)
        );
        onNotify(msg);
      } finally {
        setBusy(false);
      }
      return;
    }
    doc.pages.forEach((p, idx) => {
      const a = document.createElement('a');
      a.href = p.processedDataUrl;
      a.download = `${baseName}_trang_${idx + 1}.jpg`;
      a.click();
    });
    onNotify(`Đã tải ${doc.pages.length} ảnh JPG.`);
  };

  const layoutOptions: { id: PdfLayoutMode; label: string; desc: string }[] = [
    {
      id: 'per_page',
      label: 'Theo khổ giấy đã nhận diện',
      desc: 'Mỗi trang tự động dùng đúng kích thước (A4, A5, Letter, CCCD...)',
    },
    {
      id: 'id_card_2in1_a4',
      label: 'Ghép 2 mặt CCCD / Thẻ lên 1 trang A4',
      desc: 'In chuẩn tỷ lệ thật 1:1 (85.6 × 54 mm) mặt trước & sau trên 1 tờ A4',
    },
    { id: 'A4', label: 'Ép toàn bộ ra khổ A4', desc: '210 × 297 mm' },
    { id: 'A5', label: 'Ép toàn bộ ra khổ A5', desc: '148 × 210 mm' },
    { id: 'Letter', label: 'Ép toàn bộ ra khổ Letter', desc: '215.9 × 279.4 mm' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl sm:p-6 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <FileText className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Xuất PDF & Chia sẻ Tài liệu
              </h2>
              <p className="text-xs text-slate-500">
                {doc.title} • {doc.pages.length} trang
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

        <div className="mt-4 space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
              Khổ giấy & Bố cục PDF
            </label>
            <div className="space-y-1.5">
              {layoutOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLayoutMode(opt.id)}
                  className={`flex w-full flex-col rounded-xl border p-3 text-left transition cursor-pointer ${
                    layoutMode === opt.id
                      ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <span className="text-sm font-semibold text-slate-900">
                    {opt.label}
                  </span>
                  <span className="text-xs text-slate-500">{opt.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">
                Lề trang in
              </label>
              <select
                value={marginMm}
                onChange={(e) => setMarginMm(Number(e.target.value) as 0 | 8 | 15)}
                disabled={layoutMode === 'id_card_2in1_a4'}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-blue-500"
              >
                <option value={0}>Tràn lề (0 mm)</option>
                <option value={8}>Lề chuẩn (8 mm)</option>
                <option value={15}>Lề rộng (15 mm)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">
                Chất lượng ảnh
              </label>
              <select
                value={quality}
                onChange={(e) =>
                  setQuality(e.target.value as 'compact' | 'standard' | 'print')
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-blue-500"
              >
                <option value="compact">Nhẹ (Gửi Zalo/Mail)</option>
                <option value="standard">Tiêu chuẩn (Cân bằng)</option>
                <option value="print">Siêu nét (In ấn)</option>
              </select>
            </div>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleDownloadPdf}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-4 w-4" />
            <span>{busy ? 'Đang tạo PDF...' : native ? 'Lưu PDF vào máy' : 'Tải file PDF'}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={handleShareAndroid}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
          >
            <Share2 className="h-4 w-4" />
            <span>Chia sẻ Zalo / Gmail</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={handleSaveToPcFolder}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <FolderCheck className="h-4 w-4 text-blue-600" />
            <span>Lưu vào thư mục PC</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={handleDownloadJpgs}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <ImageDown className="h-4 w-4 text-slate-600" />
            <span>{native ? 'Lưu ảnh JPG vào máy' : 'Tải ảnh JPG từng trang'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
