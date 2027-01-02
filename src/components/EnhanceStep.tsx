import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CopyCheck,
  Eye,
  EyeOff,
  Loader2,
  SlidersHorizontal,
} from 'lucide-react';
import { useBackHandler } from '../lib/backHandler';
import { autoRedactImageDataUrl } from '../lib/nameRedactor';
import { finishPage, type PageSettings, type RenderedPage, warpPage } from '../lib/pageRenderer';
import {
  buildPaperInfoForSelection,
  PAPER_QUICK_LIST,
} from '../lib/paperSizes';
import {
  applyEnhancementFilter,
  loadImageElement,
} from '../lib/scannerEngine';
import type {
  DraftPageInput,
  FilterAdjustments,
  FilterMode,
} from '../types/scanner';

interface EnhanceStepProps {
  drafts: DraftPageInput[];
  activeIdx: number;
  onChangeActiveIdx: (idx: number) => void;
  onUpdateDraft: (idx: number, patch: Partial<DraftPageInput>) => void;
  onBackToCrop: () => void;
  onConfirmSave: (renderedPages: RenderedPage[]) => void;
}

const AUTO_REDACT_KEY = 'smartscan_auto_redact';

const settingsOf = (d: DraftPageInput): PageSettings => ({
  corners: d.corners,
  rotation: d.rotation,
  paperSize: d.selectedPaperSize,
  paper: d.detectedPaper,
  lockStandardRatio: d.lockStandardRatio,
  filter: d.filter,
  adjustments: d.adjustments,
});

/** Nhường một nhịp để giao diện kịp vẽ trạng thái trước khi xử lý ảnh nặng. */
const nextPaint = () => new Promise<void>((r) => setTimeout(r, 30));

const FILTER_OPTIONS: { id: FilterMode; label: string }[] = [
  { id: 'magic_color', label: 'Magic Color' },
  { id: 'bw_sharp', label: 'Đen trắng nét' },
  { id: 'lighten', label: 'Xóa bóng' },
  { id: 'grayscale', label: 'Xám văn bản' },
  { id: 'original', label: 'Ảnh gốc' },
];

export const EnhanceStep: React.FC<EnhanceStepProps> = ({
  drafts,
  activeIdx,
  onChangeActiveIdx,
  onUpdateDraft,
  onBackToCrop,
  onConfirmSave,
}) => {
  const draft = drafts[activeIdx];
  const [warped, setWarped] = useState<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [warpedOriginalUrl, setWarpedOriginalUrl] = useState<string>('');
  const [thumbs, setThumbs] = useState<Partial<Record<FilterMode, string>>>({});
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [showSliders, setShowSliders] = useState(false);
  const [autoRedact, setAutoRedact] = useState(
    () => localStorage.getItem(AUTO_REDACT_KEY) !== 'off'
  );
  const [saving, setSaving] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [savingStatus, setSavingStatus] = useState('');
  useBackHandler(true, () => {
    if (!saving) onBackToCrop();
  });

  // Nắn phẳng lại khi đổi trang, khung cắt, góc xoay hoặc khổ giấy
  useEffect(() => {
    if (!draft) return;
    let alive = true;
    setCompareOriginal(false);
    setPreviewError(false);
    loadImageElement(draft.originalDataUrl)
      .then((img) => {
        if (!alive) return;
        const canvas = warpPage(img, settingsOf(draft), 1400);
        setWarpedOriginalUrl(canvas.toDataURL('image/jpeg', 0.88));
        setWarped({ key: draft.id, canvas });
      })
      .catch(() => alive && setPreviewError(true));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    draft?.id,
    draft?.corners,
    draft?.rotation,
    draft?.selectedPaperSize,
    draft?.lockStandardRatio,
  ]);

  // Xem trước bộ lọc; gộp các lần kéo thanh trượt liên tiếp
  useEffect(() => {
    if (!draft || warped?.key !== draft.id) return;
    const timer = window.setTimeout(() => {
      const filtered = applyEnhancementFilter(warped.canvas, draft.filter, draft.adjustments);
      setPreviewUrl(filtered.toDataURL('image/jpeg', 0.91));
    }, 40);
    return () => window.clearTimeout(timer);
  }, [warped, draft?.id, draft?.filter, draft?.adjustments]);

  // Ảnh nhỏ cho 5 bộ lọc
  useEffect(() => {
    if (!warped) return;
    const { canvas } = warped;
    const small = document.createElement('canvas');
    const k = Math.min(1, 280 / Math.max(canvas.width, canvas.height));
    small.width = Math.max(24, Math.round(canvas.width * k));
    small.height = Math.max(24, Math.round(canvas.height * k));
    small.getContext('2d')!.drawImage(canvas, 0, 0, small.width, small.height);
    const next: Partial<Record<FilterMode, string>> = {};
    for (const opt of FILTER_OPTIONS) {
      next[opt.id] = applyEnhancementFilter(small, opt.id, {
        brightness: 0,
        contrast: 8,
        sharpness: 30,
      }).toDataURL('image/jpeg', 0.75);
    }
    setThumbs(next);
  }, [warped]);

  if (!draft) return null;

  const activePaper = buildPaperInfoForSelection(
    draft.selectedPaperSize,
    draft.detectedPaper
  );

  const handleApplyAll = () => {
    for (let i = 0; i < drafts.length; i++) {
      onUpdateDraft(i, {
        filter: draft.filter,
        adjustments: { ...draft.adjustments },
      });
    }
  };

  const toggleAutoRedact = () => {
    const next = !autoRedact;
    setAutoRedact(next);
    localStorage.setItem(AUTO_REDACT_KEY, next ? 'on' : 'off');
  };

  const handleFinishAll = async () => {
    setSaving(true);
    try {
      const results: RenderedPage[] = [];
      const unchecked: number[] = [];
      let reason = '';

      for (let i = 0; i < drafts.length; i++) {
        const d = drafts[i];
        const label = `Trang ${i + 1}/${drafts.length}`;
        setSavingStatus(`${label}: đang nắn phẳng & làm nét...`);
        await nextPaint();

        const img = await loadImageElement(d.originalDataUrl);
        const enhanced = applyEnhancementFilter(
          warpPage(img, settingsOf(d)),
          d.filter,
          d.adjustments
        );
        const page = finishPage(enhanced, d.prior, d);

        // Trang đã có vùng che thì giữ nguyên lựa chọn của người dùng
        if (autoRedact && !page.redactions) {
          setSavingStatus(`${label}: đang tìm Họ tên, CCCD để che...`);
          try {
            const red = await autoRedactImageDataUrl(
              page.processedDataUrl,
              page.width,
              page.height,
              { onProgress: (st) => setSavingStatus(`${label}: ${st}`) }
            );
            if (red.redactions.length > 0) Object.assign(page, red);
          } catch (err) {
            unchecked.push(i + 1);
            reason = err instanceof Error ? err.message : String(err);
          }
        }
        results.push(page);
      }

      // Không bao giờ lặng lẽ lưu trang chưa che khi người dùng đã bật tự che
      if (
        unchecked.length > 0 &&
        !window.confirm(
          `CHƯA CHE được Họ tên/CCCD ở trang ${unchecked.join(', ')}.\n${reason}\n\n` +
            'Vẫn lưu với thông tin còn hiện rõ? (Bạn có thể che tay sau bằng nút "Che tên / CCCD".)'
        )
      ) {
        return;
      }
      onConfirmSave(results);
    } catch (err) {
      window.alert(
        `Không lưu được: ${err instanceof Error ? err.message : 'lỗi xử lý ảnh'}. Các trang vẫn còn ở đây, hãy thử lại.`
      );
    } finally {
      setSaving(false);
      setSavingStatus('');
    }
  };

  const updateAdjustment = (key: keyof FilterAdjustments, val: number) => {
    onUpdateDraft(activeIdx, {
      adjustments: {
        ...draft.adjustments,
        [key]: val,
      },
    });
  };

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-slate-950 text-white">
      {/* Top Bar */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-3 py-2.5 sm:px-5 safe-pt">
        <button
          type="button"
          disabled={saving}
          onClick={onBackToCrop}
          className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-sm font-semibold text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Cắt lại</span>
        </button>

        <div className="flex items-center gap-2 text-center">
          {drafts.length > 1 && (
            <button
              type="button"
              disabled={activeIdx === 0}
              onClick={() => onChangeActiveIdx(activeIdx - 1)}
              className="flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-slate-800 text-slate-300 disabled:opacity-30 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
          <div>
            <div className="whitespace-nowrap text-sm font-bold text-white">
              <span className={drafts.length > 1 ? 'hidden sm:inline' : ''}>Làm nét tài liệu</span>
              {drafts.length > 1 ? ` ${activeIdx + 1}/${drafts.length}` : ''}
            </div>
            <div className="hidden text-[11px] text-emerald-400 sm:block">
              {activePaper.label}
            </div>
          </div>
          {drafts.length > 1 && (
            <button
              type="button"
              disabled={activeIdx === drafts.length - 1}
              onClick={() => onChangeActiveIdx(activeIdx + 1)}
              className="flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-slate-800 text-slate-300 disabled:opacity-30 cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={handleFinishAll}
          className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-600 px-4 text-sm font-bold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-60 cursor-pointer"
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>{saving ? 'Đang lưu...' : 'Hoàn tất'}</span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap bg-slate-950 px-3 pt-3 sm:justify-end sm:px-5">
        <button
          type="button"
          onClick={toggleAutoRedact}
          className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold backdrop-blur-md transition cursor-pointer ${
            autoRedact
              ? 'border-amber-400 bg-amber-500/25 text-amber-200'
              : 'border-slate-700 bg-slate-900/80 text-slate-300 hover:bg-slate-800'
          }`}
        >
          <EyeOff className="h-4 w-4" />
          <span>{autoRedact ? 'Tự che Tên & CCCD: Bật' : 'Tự che Tên & CCCD: Tắt'}</span>
        </button>

        <button
          type="button"
          onClick={() => setCompareOriginal((v) => !v)}
          className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold backdrop-blur-md transition cursor-pointer ${
            compareOriginal
              ? 'border-amber-400 bg-amber-500/20 text-amber-200'
              : 'border-slate-700 bg-slate-900/80 text-slate-200 hover:bg-slate-800'
          }`}
        >
          <Eye className="h-4 w-4" />
          <span>{compareOriginal ? 'Đang xem gốc' : 'So sánh gốc'}</span>
        </button>

        <button
          type="button"
          onClick={() => setShowSliders((v) => !v)}
          className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold backdrop-blur-md transition cursor-pointer ${
            showSliders
              ? 'border-blue-500 bg-blue-600 text-white'
              : 'border-slate-700 bg-slate-900/80 text-slate-200 hover:bg-slate-800'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4" />
          <span>Tinh chỉnh</span>
        </button>
      </div>
      {/* Document Preview */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-slate-950 p-4 sm:p-6">
        {(compareOriginal ? warpedOriginalUrl : previewUrl) ? (
          <img
            src={compareOriginal ? warpedOriginalUrl : previewUrl}
            alt="Xem trước tài liệu đã xử lý"
            className="max-h-full max-w-full rounded-lg bg-white object-contain shadow-2xl"
          />
        ) : (
          <div className="text-sm text-slate-400">
            {previewError ? 'Không đọc được ảnh của trang này.' : 'Đang xử lý nắn phẳng...'}
          </div>
        )}
        {saving && savingStatus && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs">
            <div className="mx-4 flex max-w-sm items-center gap-3 rounded-2xl border border-amber-500/40 bg-slate-900 px-5 py-4 text-sm font-semibold text-white shadow-2xl">
              <Loader2 className="h-5 w-5 shrink-0 animate-spin text-amber-400" />
              <span>{savingStatus}</span>
            </div>
          </div>
        )}
      </div>

      {/* Sliders Drawer */}
      {showSliders && (
        <div className="border-t border-slate-800 bg-slate-900/95 px-4 py-3">
          <div className="mx-auto grid max-w-3xl grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-xs text-slate-300">
              <div className="flex justify-between">
                <span>Độ sáng</span>
                <span className="font-mono text-blue-400">
                  {draft.adjustments.brightness}
                </span>
              </div>
              <input
                type="range"
                min={-40}
                max={40}
                value={draft.adjustments.brightness}
                onChange={(e) =>
                  updateAdjustment('brightness', Number(e.target.value))
                }
                className="accent-blue-500"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-300">
              <div className="flex justify-between">
                <span>Độ tương phản</span>
                <span className="font-mono text-blue-400">
                  {draft.adjustments.contrast}
                </span>
              </div>
              <input
                type="range"
                min={-40}
                max={40}
                value={draft.adjustments.contrast}
                onChange={(e) =>
                  updateAdjustment('contrast', Number(e.target.value))
                }
                className="accent-blue-500"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-300">
              <div className="flex justify-between">
                <span>Độ sắc nét chữ</span>
                <span className="font-mono text-blue-400">
                  {draft.adjustments.sharpness}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={draft.adjustments.sharpness}
                onChange={(e) =>
                  updateAdjustment('sharpness', Number(e.target.value))
                }
                className="accent-blue-500"
              />
            </label>
          </div>
        </div>
      )}

      {/* Quick Paper Size Conversion Bar + Filter Thumbnail Strip */}
      <div className="border-t border-slate-800 bg-slate-900 px-3 py-2.5 sm:px-5 safe-pb">
        <div className="mx-auto max-w-4xl space-y-2">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <span className="shrink-0 pr-1 text-[11px] font-semibold text-slate-400">
              Khổ giấy:
            </span>
            {PAPER_QUICK_LIST.filter((s) => s.id !== 'auto').map((spec) => {
              const effectiveId =
                draft.selectedPaperSize === 'auto'
                  ? draft.detectedPaper.sizeId
                  : draft.selectedPaperSize;
              const isSelected = effectiveId === spec.id;
              return (
                <button
                  key={spec.id}
                  type="button"
                  onClick={() =>
                    onUpdateDraft(activeIdx, {
                      selectedPaperSize: spec.id,
                      lockStandardRatio: spec.id !== 'RECEIPT',
                    })
                  }
                  className={`inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition cursor-pointer ${
                    isSelected
                      ? 'border-emerald-400 bg-emerald-600/25 text-emerald-200'
                      : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  <span>{spec.shortLabel}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-3">
          <div className="flex flex-1 items-center gap-2.5 overflow-x-auto pb-1">
            {FILTER_OPTIONS.map((opt) => {
              const active = draft.filter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateDraft(activeIdx, { filter: opt.id })}
                  className={`flex shrink-0 flex-col items-center gap-1.5 rounded-xl border p-1.5 transition cursor-pointer ${
                    active
                      ? 'border-blue-500 bg-blue-600/20 text-white'
                      : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <div className="h-14 w-11 overflow-hidden rounded-lg bg-slate-700">
                    {thumbs[opt.id] && (
                      <img
                        src={thumbs[opt.id]}
                        alt={opt.label}
                        className="h-full w-full object-cover"
                      />
                    )}
                  </div>
                  <span className="text-[11px] font-semibold">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {drafts.length > 1 && (
            <button
              type="button"
              onClick={handleApplyAll}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              <CopyCheck className="h-4 w-4 text-emerald-400" />
              <span className="hidden sm:inline">Áp dụng tất cả trang</span>
              <span className="sm:hidden">Tất cả</span>
            </button>
          )}
          </div>
        </div>
      </div>
    </div>
  );
};
