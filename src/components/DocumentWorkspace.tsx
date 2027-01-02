import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Camera,
  Crop,
  Edit3,
  EyeOff,
  FilePlus2,
  FileText,
  RotateCw,
  ScanText,
  Trash2,
} from 'lucide-react';
import { useBackHandler } from '../lib/backHandler';
import { rerenderPage } from '../lib/pageRenderer';
import { loadImageElement } from '../lib/scannerEngine';
import {
  buildPaperInfoForSelection,
  classifyPaperSize,
  PAPER_QUICK_LIST,
} from '../lib/paperSizes';
import type {
  IdMaskRule,
  MaskRule,
  MaskStyle,
  NameRedactionBox,
  PageRotation,
  PaperSizeId,
  ScanDocument,
  ScannedPage,
} from '../types/scanner';
import { ExportPdfModal } from './ExportPdfModal';
import { NameRedactionModal } from './NameRedactionModal';
import { OcrModal } from './OcrModal';

interface DocumentWorkspaceProps {
  doc: ScanDocument;
  onBack: () => void;
  /** Nhận hàm sửa, luôn chạy trên bản tài liệu mới nhất. */
  onUpdateDocument: (fn: (doc: ScanDocument) => ScanDocument) => void;
  onEditPage: (pageIndex: number) => void;
  onAddMoreFromCamera: () => void;
  onAddMoreFromUpload: () => void;
  onAddMoreFromLiveCam: () => void;
  onNotify: (msg: string) => void;
}

export const DocumentWorkspace: React.FC<DocumentWorkspaceProps> = ({
  doc,
  onBack,
  onUpdateDocument,
  onEditPage,
  onAddMoreFromCamera,
  onAddMoreFromUpload,
  onAddMoreFromLiveCam,
  onNotify,
}) => {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState(doc.title);
  const [exportOpen, setExportOpen] = useState(false);
  const [ocrPageIdx, setOcrPageIdx] = useState<number | null>(null);
  const [redactPageIdx, setRedactPageIdx] = useState<number | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);

  const commitTitle = () => {
    const clean = titleInput.trim() || doc.title;
    setTitleInput(clean);
    setEditingTitle(false);
    if (clean !== doc.title) {
      onUpdateDocument((d) => ({ ...d, title: clean }));
    }
  };

  useBackHandler(exportOpen, () => setExportOpen(false));
  useBackHandler(ocrPageIdx !== null, () => setOcrPageIdx(null));
  useBackHandler(redactPageIdx !== null, () => setRedactPageIdx(null));

  const patchPage = (pageId: string, fn: (p: ScannedPage) => ScannedPage) =>
    onUpdateDocument((d) => ({
      ...d,
      pages: d.pages.map((p) => (p.id === pageId ? fn(p) : p)),
    }));

  const handleMovePage = (idx: number, dir: -1 | 1) => {
    const pageId = doc.pages[idx].id;
    onUpdateDocument((d) => {
      const from = d.pages.findIndex((p) => p.id === pageId);
      const to = from + dir;
      if (from < 0 || to < 0 || to >= d.pages.length) return d;
      const pages = [...d.pages];
      [pages[from], pages[to]] = [pages[to], pages[from]];
      return { ...d, pages };
    });
  };

  const handleDeletePage = (idx: number) => {
    if (doc.pages.length <= 1) {
      onNotify('Tài liệu cần ít nhất 1 trang.');
      return;
    }
    if (!window.confirm(`Xóa trang ${idx + 1}? Không khôi phục được.`)) return;
    const pageId = doc.pages[idx].id;
    onUpdateDocument((d) => ({ ...d, pages: d.pages.filter((p) => p.id !== pageId) }));
  };

  /** Dựng lại trang từ ảnh gốc với góc xoay / khổ giấy mới, giữ nguyên các vùng đã che. */
  const rebuildPage = async (
    page: ScannedPage,
    change: { rotation?: PageRotation; paperSize?: PaperSizeId }
  ): Promise<ScannedPage | null> => {
    setRotatingId(page.id);
    try {
      const img = await loadImageElement(page.originalDataUrl);
      const rotation = change.rotation ?? page.rotation;
      const paperSize = change.paperSize ?? page.paperSize;
      const lockStandardRatio = change.paperSize
        ? change.paperSize !== 'RECEIPT'
        : page.lockStandardRatio;
      const detected = classifyPaperSize(
        page.corners,
        img.naturalWidth || img.width,
        img.naturalHeight || img.height,
        rotation
      );
      const rendered = await rerenderPage(
        page,
        {
          corners: page.corners,
          rotation,
          paperSize,
          paper: detected,
          lockStandardRatio,
          filter: page.filter,
          adjustments: page.adjustments,
        },
        img
      );
      const fields = {
        ...rendered,
        rotation,
        paperSize,
        lockStandardRatio,
        paperInfo: buildPaperInfoForSelection(paperSize, detected),
      };
      patchPage(page.id, (p) => ({ ...p, ...fields }));
      return { ...page, ...fields };
    } catch {
      onNotify('Không xử lý được trang này. Trang được giữ nguyên.');
      return null;
    } finally {
      setRotatingId(null);
    }
  };

  const handleRotatePage = (idx: number) => {
    const page = doc.pages[idx];
    void rebuildPage(page, { rotation: ((page.rotation + 90) % 360) as PageRotation });
  };

  const handleChangePagePaperSize = async (idx: number, nextSize: PaperSizeId) => {
    const updated = await rebuildPage(doc.pages[idx], { paperSize: nextSize });
    if (updated) onNotify(`Đã chuyển trang ${idx + 1} sang khổ ${updated.paperInfo.label}`);
  };

  const handleApplyRedaction = (
    idx: number,
    payload: {
      processedDataUrl: string;
      unredactedDataUrl: string;
      redactions: NameRedactionBox[];
      redactionStyle: MaskStyle;
      redactionRule: MaskRule;
      idMaskRule: IdMaskRule;
    }
  ) => {
    patchPage(doc.pages[idx].id, (p) => ({ ...p, ...payload }));
    setRedactPageIdx(null);
    const activeCount = payload.redactions.filter((r) => r.enabled).length;
    onNotify(`Đã áp dụng che ${activeCount} vùng thông tin trên trang ${idx + 1}.`);
  };

  const handleRestoreUnredacted = (idx: number) => {
    patchPage(doc.pages[idx].id, (p) =>
      p.unredactedDataUrl
        ? {
            ...p,
            processedDataUrl: p.unredactedDataUrl,
            unredactedDataUrl: undefined,
            redactions: undefined,
          }
        : p
    );
    onNotify(`Đã khôi phục ảnh gốc chưa che cho trang ${idx + 1}.`);
  };

  const handleSaveOcr = (pageId: string, text: string) =>
    patchPage(pageId, (p) => ({ ...p, ocrText: text }));

  return (
    <div className="mx-auto max-w-6xl px-4 py-5 pb-28 sm:pb-10">
      {/* Workspace Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 cursor-pointer"
            aria-label="Quay lại danh sách"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>

          <div className="min-w-0">
            {editingTitle ? (
              <input
                autoFocus
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                onBlur={commitTitle}
                onKeyDown={(e) => e.key === 'Enter' && commitTitle()}
                className="w-full max-w-xs rounded-lg border border-blue-500 px-2.5 py-1 text-base font-bold text-slate-900 outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setTitleInput(doc.title);
                  setEditingTitle(true);
                }}
                className="group flex items-center gap-1.5 text-left cursor-pointer"
              >
                <h2 className="truncate text-base font-bold text-slate-900 sm:text-lg">
                  {doc.title}
                </h2>
                <Edit3 className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-blue-600" />
              </button>
            )}
            <p className="text-xs text-slate-500">
              {doc.pages.length} trang • Cập nhật{' '}
              {new Date(doc.updatedAt).toLocaleString('vi-VN')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setRedactPageIdx(0)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 text-xs font-bold text-amber-800 hover:bg-amber-100 sm:text-sm cursor-pointer"
          >
            <EyeOff className="h-4 w-4" />
            <span>Che tên / CCCD</span>
          </button>

          <button
            type="button"
            onClick={() => setOcrPageIdx(0)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100 sm:text-sm cursor-pointer"
          >
            <ScanText className="h-4 w-4" />
            <span>OCR Chữ</span>
          </button>

          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-bold text-white shadow-sm hover:bg-blue-700 sm:text-sm cursor-pointer"
          >
            <FileText className="h-4 w-4" />
            <span>Xuất PDF / Chia sẻ</span>
          </button>
        </div>
      </div>

      {/* Add More Pages Bar */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-dashed border-slate-300 bg-slate-50/80 px-4 py-3">
        <span className="text-xs font-semibold text-slate-600 sm:text-sm">
          Thêm trang mới vào tài liệu này:
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onAddMoreFromCamera}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
          >
            <Camera className="h-4 w-4" />
            <span>Chụp Camera gốc</span>
          </button>
          <button
            type="button"
            onClick={onAddMoreFromLiveCam}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <Camera className="h-4 w-4 text-emerald-600" />
            <span>Live Auto-Scan</span>
          </button>
          <button
            type="button"
            onClick={onAddMoreFromUpload}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <FilePlus2 className="h-4 w-4 text-blue-600" />
            <span>Thêm ảnh từ máy</span>
          </button>
        </div>
      </div>

      {/* Page Grid */}
      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {doc.pages.map((page, idx) => (
          <div
            key={page.id}
            className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:shadow-md"
          >
            <div className="relative flex aspect-[3/4] items-center justify-center bg-slate-100 p-3">
              <img
                src={page.processedDataUrl}
                alt={`Trang ${idx + 1}`}
                className="max-h-full max-w-full rounded-md object-contain shadow-sm"
              />
              <span className="absolute left-3 top-3 rounded-lg bg-slate-900/80 px-2.5 py-1 text-xs font-bold text-white backdrop-blur-sm">
                Trang {idx + 1}
              </span>
              <span className="absolute right-3 top-3 rounded-lg bg-emerald-600/90 px-2 py-1 text-[11px] font-semibold text-white backdrop-blur-sm">
                {page.paperInfo.sizeId === 'auto'
                  ? 'Tự do'
                  : page.paperInfo.sizeId}
              </span>
              {page.redactions && page.redactions.some((r) => r.enabled) && (
                <span className="absolute bottom-3 left-3 inline-flex items-center gap-1 rounded-lg bg-amber-500/95 px-2 py-1 text-[11px] font-bold text-slate-950 shadow-sm">
                  <EyeOff className="h-3 w-3" />
                  Đã che {page.redactions.filter((r) => r.enabled).length} mục
                </span>
              )}
            </div>

            <div className="flex flex-col gap-2 border-t border-slate-100 p-3">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                <select
                  value={page.paperSize}
                  disabled={rotatingId === page.id}
                  onChange={(e) =>
                    handleChangePagePaperSize(idx, e.target.value as PaperSizeId)
                  }
                  className="max-w-[70%] rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-800 outline-none focus:border-emerald-500 cursor-pointer"
                  title="Chuyển đổi khổ giấy chuẩn"
                >
                  {PAPER_QUICK_LIST.map((spec) => (
                    <option key={spec.id} value={spec.id}>
                      {spec.id === 'auto'
                        ? `Tự động (${page.paperInfo.sizeId === 'auto' ? 'Tự do' : page.paperInfo.sizeId})`
                        : spec.label}
                    </option>
                  ))}
                </select>
                <span className="shrink-0 font-mono">
                  {page.width}×{page.height}
                </span>
              </div>

              <div className="flex items-center justify-between gap-1 pt-1">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onEditPage(idx)}
                    className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-slate-100 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer"
                  >
                    <Crop className="h-3.5 w-3.5" />
                    <span>Sửa / Lọc</span>
                  </button>
                  <button
                    type="button"
                    disabled={rotatingId === page.id}
                    onClick={() => handleRotatePage(idx)}
                    className="flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
                    title="Xoay 90°"
                  >
                    <RotateCw
                      className={`h-4 w-4 ${
                        rotatingId === page.id ? 'animate-spin' : ''
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setRedactPageIdx(idx)}
                    className="flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 cursor-pointer"
                    title="Che Họ tên / CCCD trên trang này"
                  >
                    <EyeOff className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setOcrPageIdx(idx)}
                    className="flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                    title="Đọc chữ OCR trang này"
                  >
                    <ScanText className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => handleMovePage(idx, -1)}
                    className="flex min-h-10 min-w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                    title="Đưa lên trước"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === doc.pages.length - 1}
                    onClick={() => handleMovePage(idx, 1)}
                    className="flex min-h-10 min-w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                    title="Đưa ra sau"
                  >
                    <ArrowDown className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeletePage(idx)}
                    className="flex min-h-10 min-w-9 items-center justify-center rounded-lg text-red-500 hover:bg-red-50 cursor-pointer"
                    title="Xóa trang"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <ExportPdfModal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        doc={doc}
        onNotify={onNotify}
      />

      {ocrPageIdx !== null && (
        <OcrModal
          isOpen
          onClose={() => setOcrPageIdx(null)}
          pages={doc.pages}
          initialPageIndex={ocrPageIdx}
          onSaveOcrText={handleSaveOcr}
          onNotify={onNotify}
        />
      )}

      {redactPageIdx !== null && doc.pages[redactPageIdx] && (
        <NameRedactionModal
          isOpen
          onClose={() => setRedactPageIdx(null)}
          page={doc.pages[redactPageIdx]}
          onApply={(payload) => handleApplyRedaction(redactPageIdx, payload)}
          onRestoreOriginal={() => handleRestoreUnredacted(redactPageIdx)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};
