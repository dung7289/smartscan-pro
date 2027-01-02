import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  EyeOff,
  Hand,
  KeyRound,
  Loader2,
  Phone,
  RotateCcw,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  computeMaskedText,
  computeMaskBoxForItem,
  detectSensitiveOfflineOcr,
  detectSensitiveWithGemini,
  getGeminiApiKey,
  renderRedactedCanvas,
  setGeminiApiKey,
} from '../lib/nameRedactor';
import { loadImageElement } from '../lib/scannerEngine';
import type {
  IdMaskRule,
  MaskRule,
  MaskStyle,
  NameRedactionBox,
  NormalizedBox,
  RedactionCategory,
  ScannedPage,
} from '../types/scanner';

interface NameRedactionModalProps {
  isOpen: boolean;
  onClose: () => void;
  page: ScannedPage;
  onApply: (payload: {
    processedDataUrl: string;
    unredactedDataUrl: string;
    redactions: NameRedactionBox[];
    redactionStyle: MaskStyle;
    redactionRule: MaskRule;
    idMaskRule: IdMaskRule;
  }) => void;
  onRestoreOriginal: () => void;
  onNotify: (msg: string) => void;
}

type DragAction =
  | { kind: 'draw'; startX: number; startY: number; currX: number; currY: number }
  | {
      kind: 'move' | 'resize-l' | 'resize-r' | 'resize-br';
      id: string;
      startX: number;
      startY: number;
      origBox: NormalizedBox;
    };

const CATEGORY_META: Record<
  RedactionCategory,
  { label: string; color: string; stroke: string; badgeClass: string }
> = {
  name: {
    label: 'Họ tên',
    color: '#D97706',
    stroke: '#F59E0B',
    badgeClass: 'bg-amber-100 text-amber-800',
  },
  cccd: {
    label: 'CCCD',
    color: '#7C3AED',
    stroke: '#8B5CF6',
    badgeClass: 'bg-purple-100 text-purple-800',
  },
  phone: {
    label: 'SĐT',
    color: '#0284C7',
    stroke: '#0EA5E9',
    badgeClass: 'bg-sky-100 text-sky-800',
  },
  manual: {
    label: 'Vẽ tay',
    color: '#059669',
    stroke: '#10B981',
    badgeClass: 'bg-emerald-100 text-emerald-800',
  },
};

export const NameRedactionModal: React.FC<NameRedactionModalProps> = ({
  isOpen,
  onClose,
  page,
  onApply,
  onRestoreOriginal,
  onNotify,
}) => {
  const baseImageUrl = page.unredactedDataUrl || page.processedDataUrl;

  const [redactions, setRedactions] = useState<NameRedactionBox[]>(
    page.redactions ? [...page.redactions] : []
  );
  const [maskStyle, setMaskStyle] = useState<MaskStyle>(
    page.redactionStyle || 'dots_white'
  );
  const [nameRule, setNameRule] = useState<MaskRule>(
    page.redactionRule || 'keep_first_letter'
  );
  const [idRule, setIdRule] = useState<IdMaskRule>(
    page.idMaskRule || 'hide_all'
  );
  const [targets, setTargets] = useState({ name: true, cccd: true, phone: true });

  const [drawMode, setDrawMode] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showKeyBox, setShowKeyBox] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState(() => getGeminiApiKey());

  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [progress, setProgress] = useState(0);

  const imgRef = useRef<HTMLImageElement | null>(null);
  /** Bản thu nhỏ để kéo khung che mượt; ảnh đầy đủ chỉ dùng khi bấm Áp dụng. */
  const previewBaseRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [drawRect, setDrawRect] = useState<{
    dx: number;
    dy: number;
    dw: number;
    dh: number;
    cw: number;
    ch: number;
  }>({ dx: 0, dy: 0, dw: 1, dh: 1, cw: 1, ch: 1 });
  const [drag, setDrag] = useState<DragAction | null>(null);

  const autoScanTriggeredRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      autoScanTriggeredRef.current = false;
      return;
    }
    let alive = true;
    loadImageElement(baseImageUrl).then((img) => {
      if (!alive) return;
      imgRef.current = img;
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const base = document.createElement('canvas');
      base.width = Math.round(img.naturalWidth * k);
      base.height = Math.round(img.naturalHeight * k);
      const bctx = base.getContext('2d')!;
      bctx.imageSmoothingQuality = 'high';
      bctx.drawImage(img, 0, 0, base.width, base.height);
      previewBaseRef.current = base;
      paintPreview();

      // Auto-detect names, CCCD & phone immediately when opening a page with no redactions yet
      if (!autoScanTriggeredRef.current && (!page.redactions || page.redactions.length === 0)) {
        autoScanTriggeredRef.current = true;
        const key = getGeminiApiKey();
        if (key) {
          handleRunAiScan();
        } else {
          handleRunOfflineScan();
        }
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, baseImageUrl]);

  const paintPreview = () => {
    const img = imgRef.current;
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!img || !container || !canvas) return;

    const cw = Math.max(200, container.clientWidth);
    const ch = Math.max(220, container.clientHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(cw * dpr);
    const ph = Math.round(ch * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(pw / cw, 0, 0, ph / ch, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, cw, ch);

    const pad = 12;
    const availW = Math.max(60, cw - pad * 2);
    const availH = Math.max(60, ch - pad * 2);
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const scale = Math.min(availW / iw, availH / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    const dx = (cw - dw) * 0.5;
    const dy = (ch - dh) * 0.5;

    setDrawRect({ dx, dy, dw, dh, cw, ch });

    const rendered = renderRedactedCanvas(previewBaseRef.current ?? img, redactions, maskStyle);
    ctx.drawImage(rendered, dx, dy, dw, dh);

    // Draw editable guide outlines over each redaction box
    for (const item of redactions) {
      if (!item.enabled) continue;
      const meta = CATEGORY_META[item.category];
      const bx = dx + item.maskBox.x * dw;
      const by = dy + item.maskBox.y * dh;
      const bw = item.maskBox.w * dw;
      const bh = item.maskBox.h * dh;

      const isSel = item.id === selectedId;
      ctx.save();
      ctx.strokeStyle = meta.stroke;
      ctx.lineWidth = isSel ? 2.5 : 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.setLineDash([]);

      // Drag handles on selected box (left edge, right edge, bottom-right)
      if (isSel && !drawMode) {
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = meta.stroke;
        ctx.lineWidth = 2;
        const handles = [
          [bx, by + bh / 2],
          [bx + bw, by + bh / 2],
          [bx + bw, by + bh],
        ];
        for (const [hx, hy] of handles) {
          ctx.beginPath();
          ctx.arc(hx, hy, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Active manual drawing box
    if (drag?.kind === 'draw') {
      const x = dx + Math.min(drag.startX, drag.currX) * dw;
      const y = dy + Math.min(drag.startY, drag.currY) * dh;
      const w = Math.abs(drag.currX - drag.startX) * dw;
      const h = Math.abs(drag.currY - drag.startY) * dh;
      ctx.save();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.25)';
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 2;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  };

  useEffect(() => {
    paintPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redactions, maskStyle, selectedId, drag, drawMode]);

  useEffect(() => {
    const onResize = () => paintPreview();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redactions, maskStyle, selectedId]);

  if (!isOpen) return null;

  const clientToNorm = (clientX: number, clientY: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    return {
      x: Math.max(0, Math.min(1, (px - drawRect.dx) / Math.max(1, drawRect.dw))),
      y: Math.max(0, Math.min(1, (py - drawRect.dy) / Math.max(1, drawRect.dh))),
      px,
      py,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pt = clientToNorm(e.clientX, e.clientY);

    if (drawMode) {
      canvas.setPointerCapture(e.pointerId);
      setDrag({
        kind: 'draw',
        startX: pt.x,
        startY: pt.y,
        currX: pt.x,
        currY: pt.y,
      });
      return;
    }

    // Check handles on selected box first
    for (const item of [...redactions].reverse()) {
      if (!item.enabled) continue;
      const bx = drawRect.dx + item.maskBox.x * drawRect.dw;
      const by = drawRect.dy + item.maskBox.y * drawRect.dh;
      const bw = item.maskBox.w * drawRect.dw;
      const bh = item.maskBox.h * drawRect.dh;

      if (item.id === selectedId) {
        if (Math.hypot(pt.px - bx, pt.py - (by + bh / 2)) < 18) {
          canvas.setPointerCapture(e.pointerId);
          setDrag({
            kind: 'resize-l',
            id: item.id,
            startX: pt.x,
            startY: pt.y,
            origBox: { ...item.maskBox },
          });
          return;
        }
        if (Math.hypot(pt.px - (bx + bw), pt.py - (by + bh / 2)) < 18) {
          canvas.setPointerCapture(e.pointerId);
          setDrag({
            kind: 'resize-r',
            id: item.id,
            startX: pt.x,
            startY: pt.y,
            origBox: { ...item.maskBox },
          });
          return;
        }
        if (Math.hypot(pt.px - (bx + bw), pt.py - (by + bh)) < 18) {
          canvas.setPointerCapture(e.pointerId);
          setDrag({
            kind: 'resize-br',
            id: item.id,
            startX: pt.x,
            startY: pt.y,
            origBox: { ...item.maskBox },
          });
          return;
        }
      }

      if (pt.px >= bx - 6 && pt.px <= bx + bw + 6 && pt.py >= by - 6 && pt.py <= by + bh + 6) {
        canvas.setPointerCapture(e.pointerId);
        setSelectedId(item.id);
        setDrag({
          kind: 'move',
          id: item.id,
          startX: pt.x,
          startY: pt.y,
          origBox: { ...item.maskBox },
        });
        return;
      }
    }

    setSelectedId(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag) return;
    const pt = clientToNorm(e.clientX, e.clientY);

    if (drag.kind === 'draw') {
      setDrag({ ...drag, currX: pt.x, currY: pt.y });
      return;
    }

    const dx = pt.x - drag.startX;
    const dy = pt.y - drag.startY;
    const ob = drag.origBox;

    setRedactions((prev) =>
      prev.map((item) => {
        if (item.id !== drag.id) return item;
        if (drag.kind === 'move') {
          return {
            ...item,
            maskBox: {
              ...ob,
              x: Math.max(0, Math.min(1 - ob.w, ob.x + dx)),
              y: Math.max(0, Math.min(1 - ob.h, ob.y + dy)),
            },
          };
        }
        if (drag.kind === 'resize-l') {
          const right = ob.x + ob.w;
          const nextX = Math.max(0, Math.min(right - 0.015, ob.x + dx));
          return { ...item, maskBox: { ...ob, x: nextX, w: right - nextX } };
        }
        if (drag.kind === 'resize-r') {
          const nextW = Math.max(0.015, Math.min(1 - ob.x, ob.w + dx));
          return { ...item, maskBox: { ...ob, w: nextW } };
        }
        // resize-br
        return {
          ...item,
          maskBox: {
            ...ob,
            w: Math.max(0.015, Math.min(1 - ob.x, ob.w + dx)),
            h: Math.max(0.01, Math.min(1 - ob.y, ob.h + dy)),
          },
        };
      })
    );
  };

  const handlePointerUp = () => {
    if (drag?.kind === 'draw') {
      const w = Math.abs(drag.currX - drag.startX);
      const h = Math.abs(drag.currY - drag.startY);
      if (w > 0.015 && h > 0.01) {
        const box: NormalizedBox = {
          x: Math.min(drag.startX, drag.currX),
          y: Math.min(drag.startY, drag.currY),
          w,
          h,
        };
        const newItem: NameRedactionBox = {
          id: `manual_${Date.now()}`,
          category: 'manual',
          fullName: 'Vùng che thủ công',
          maskedText: '........',
          source: 'manual',
          fullBox: box,
          maskBox: box,
          enabled: true,
        };
        setRedactions((prev) => [...prev, newItem]);
        setSelectedId(newItem.id);
        setDrawMode(false);
      }
    }
    setDrag(null);
  };

  const applyRuleChange = (nextNameRule: MaskRule, nextIdRule: IdMaskRule) => {
    setNameRule(nextNameRule);
    setIdRule(nextIdRule);
    setRedactions((prev) =>
      prev.map((item) => {
        if (item.category === 'manual') return item;
        return {
          ...item,
          maskedText: computeMaskedText(
            item.category,
            item.fullName,
            nextNameRule,
            nextIdRule
          ),
          maskBox: computeMaskBoxForItem(
            item.category,
            item.fullName,
            item.fullBox,
            nextNameRule,
            nextIdRule
          ),
        };
      })
    );
  };

  const handleSaveKey = () => {
    setGeminiApiKey(apiKeyInput);
    setShowKeyBox(false);
    onNotify('Đã lưu Gemini API Key trên thiết bị.');
  };

  const handleRunAiScan = async () => {
    const key = getGeminiApiKey();
    if (!key) {
      setShowKeyBox(true);
      setStatusText('Vui lòng nhập Gemini API Key miễn phí để AI đọc cả chữ viết tay & đánh máy.');
      return;
    }
    setBusy(true);
    setProgress(35);
    setStatusText('Gemini AI đang quét họ tên & số CCCD (cả chữ viết tay)...');
    try {
      const found = await detectSensitiveWithGemini(
        baseImageUrl,
        key,
        targets,
        nameRule,
        idRule
      );
      setRedactions((prev) => [...found, ...prev.filter((r) => r.source === 'manual')]);
      setProgress(100);
      setStatusText(
        found.length > 0
          ? `Đã phát hiện ${found.length} mục thông tin cá nhân!`
          : 'Không tìm thấy họ tên/CCCD nào. Bạn có thể kéo tay để che thêm.'
      );
    } catch (err) {
      setStatusText(err instanceof Error ? err.message : 'Lỗi quét AI.');
      setProgress(0);
    } finally {
      setBusy(false);
    }
  };

  const handleRunOfflineScan = async () => {
    if (!imgRef.current) return;
    setBusy(true);
    setProgress(5);
    setStatusText('Đang chuẩn bị quét Offline (chữ đánh máy)...');
    try {
      const iw = imgRef.current.naturalWidth || imgRef.current.width;
      const ih = imgRef.current.naturalHeight || imgRef.current.height;
      const found = await detectSensitiveOfflineOcr(
        baseImageUrl,
        iw,
        ih,
        targets,
        nameRule,
        idRule,
        (st, pct) => {
          setStatusText(st);
          setProgress(pct);
        }
      );
      setRedactions((prev) => [...found, ...prev.filter((r) => r.source === 'manual')]);
      setProgress(100);
      setStatusText(
        found.length > 0
          ? `Đã phát hiện ${found.length} mục (chữ đánh máy). Kéo khung nếu cần chỉnh sát hơn.`
          : 'Không tìm thấy mục nào bằng OCR Offline. Nếu là chữ viết tay, hãy dùng "Quét AI" hoặc "Kéo tay che thêm".'
      );
    } catch (err) {
      setStatusText(
        `Lỗi OCR Offline: ${err instanceof Error ? err.message : 'Không thể đọc ảnh.'}`
      );
      setProgress(0);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyToPage = () => {
    if (!imgRef.current) return;
    const finalCanvas = renderRedactedCanvas(imgRef.current, redactions, maskStyle);
    const outUrl = finalCanvas.toDataURL('image/jpeg', 0.92);
    onApply({
      processedDataUrl: outUrl,
      unredactedDataUrl: baseImageUrl,
      redactions,
      redactionStyle: maskStyle,
      redactionRule: nameRule,
      idMaskRule: idRule,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-3 py-2.5 sm:px-5 safe-pt">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <X className="h-4 w-4" />
          <span>Hủy</span>
        </button>

        <div className="text-center">
          <div className="flex items-center justify-center gap-1.5 text-sm font-bold text-white sm:text-base">
            <EyeOff className="h-4 w-4 text-amber-400" />
            <span>Che Họ Tên & Số CCCD</span>
          </div>
          <div className="text-[11px] text-slate-400">
            Ví dụ: NGUYỄN VĂN DƯƠNG → NGUYỄN VĂN D.... • CCCD → ............
          </div>
        </div>

        <button
          type="button"
          onClick={handleApplyToPage}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-amber-500 px-4 text-sm font-bold text-slate-950 shadow-sm hover:bg-amber-400 cursor-pointer"
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>Áp dụng</span>
        </button>
      </div>

      {/* Main Content Split (stacked on mobile, side-by-side on desktop) */}
      <div className="flex flex-1 flex-col overflow-hidden lg:flex-row">
        {/* Interactive Canvas Preview */}
        <div
          ref={containerRef}
          className="relative min-h-[42vh] flex-1 overflow-hidden bg-slate-950 touch-none"
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={`h-full w-full touch-none ${
              drawMode ? 'cursor-crosshair' : 'cursor-pointer'
            }`}
          />
          <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-slate-900/85 px-2.5 py-1 text-[11px] font-medium text-slate-200 backdrop-blur-sm">
            {drawMode
              ? 'Đang bật chế độ vẽ tay: Kéo ngón tay/chuột lên vùng cần che'
              : 'Chạm khung màu để kéo di chuyển hoặc co giãn 2 bên'}
          </div>
        </div>

        {/* Right / Bottom Controls Panel */}
        <div className="flex max-h-[48vh] w-full flex-col gap-3 overflow-y-auto border-t border-slate-800 bg-slate-900 p-3.5 lg:max-h-none lg:w-[390px] lg:border-l lg:border-t-0 safe-pb">
          {/* Targets to detect */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTargets((t) => ({ ...t, name: !t.name }))}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition cursor-pointer ${
                targets.name
                  ? 'border-amber-500/70 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700 bg-slate-800 text-slate-400'
              }`}
            >
              <User className="h-3.5 w-3.5" />
              <span>Họ tên</span>
            </button>
            <button
              type="button"
              onClick={() => setTargets((t) => ({ ...t, cccd: !t.cccd }))}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition cursor-pointer ${
                targets.cccd
                  ? 'border-purple-500/70 bg-purple-500/20 text-purple-200'
                  : 'border-slate-700 bg-slate-800 text-slate-400'
              }`}
            >
              <CreditCard className="h-3.5 w-3.5" />
              <span>CCCD / CMND</span>
            </button>
            <button
              type="button"
              onClick={() => setTargets((t) => ({ ...t, phone: !t.phone }))}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition cursor-pointer ${
                targets.phone
                  ? 'border-sky-500/70 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-800 text-slate-400'
              }`}
            >
              <Phone className="h-3.5 w-3.5" />
              <span>Số ĐT</span>
            </button>
            <button
              type="button"
              onClick={() => setShowKeyBox((v) => !v)}
              className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-700 cursor-pointer"
              title="Cài đặt Gemini API Key"
            >
              <KeyRound className="h-3.5 w-3.5 text-amber-400" />
              <span>API Key</span>
            </button>
          </div>

          {showKeyBox && (
            <div className="rounded-xl border border-amber-500/40 bg-slate-800 p-3 text-xs space-y-2">
              <p className="text-slate-200">
                Nhập <strong>Gemini API Key</strong> (miễn phí tại{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-amber-300 underline"
                >
                  aistudio.google.com/apikey
                </a>
                ) để AI nhận diện chính xác cả <strong>chữ viết tay</strong>:
              </p>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="AIza..."
                  className="flex-1 rounded-lg border border-slate-600 bg-slate-900 px-2.5 py-2 text-xs text-white outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={handleSaveKey}
                  className="rounded-lg bg-amber-500 px-3 py-2 font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
                >
                  Lưu
                </button>
              </div>
            </div>
          )}

          {/* Action Scan Buttons */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleRunAiScan}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 text-xs font-bold text-white hover:bg-blue-500 disabled:opacity-50 cursor-pointer"
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>Quét AI (Viết tay)</span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={handleRunOfflineScan}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-600/20 px-3 text-xs font-bold text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-50 cursor-pointer"
            >
              <span>Quét Offline (In)</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setDrawMode((v) => !v)}
            className={`inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border text-xs font-bold transition cursor-pointer ${
              drawMode
                ? 'border-emerald-400 bg-emerald-500 text-slate-950'
                : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            <Hand className="h-4 w-4" />
            <span>
              {drawMode
                ? 'Đang bật kéo tay — chạm để thoát'
                : 'Kéo tay thêm vùng che (ảnh thẻ, QR, địa chỉ...)'}
            </span>
          </button>

          {statusText && (
            <div className="rounded-xl bg-slate-800/90 px-3 py-2 text-xs text-slate-200">
              <div className="flex items-center justify-between gap-2">
                <span>{statusText}</span>
                {busy && <span className="font-mono text-emerald-400">{progress}%</span>}
              </div>
              {busy && (
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-700">
                  <div
                    className="h-full rounded-full bg-emerald-400 transition-all"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Rules & Style */}
          <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-800 bg-slate-950/50 p-2.5 text-xs">
            <label className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Quy tắc che Tên:</span>
              <select
                value={nameRule}
                onChange={(e) => applyRuleChange(e.target.value as MaskRule, idRule)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs font-semibold text-white outline-none"
              >
                <option value="keep_first_letter">Nguyễn Văn D....</option>
                <option value="hide_given_name">Nguyễn Văn ....</option>
                <option value="hide_full_name">Che hết họ tên</option>
              </select>
            </label>

            <label className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Quy tắc che CCCD/SĐT:</span>
              <select
                value={idRule}
                onChange={(e) => applyRuleChange(nameRule, e.target.value as IdMaskRule)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs font-semibold text-white outline-none"
              >
                <option value="hide_all">Che toàn bộ (............)</option>
                <option value="keep_first_3">Giữ 3 số đầu (027.........)</option>
              </select>
            </label>

            <label className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Kiểu che trên ảnh:</span>
              <select
                value={maskStyle}
                onChange={(e) => setMaskStyle(e.target.value as MaskStyle)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs font-semibold text-white outline-none"
              >
                <option value="dots_white">Nền giấy + dấu ....</option>
                <option value="whiteout">Xóa trắng nền giấy</option>
                <option value="blur">Làm mờ (Pixelate)</option>
                <option value="blackout">Bôi đen bảo mật</option>
              </select>
            </label>
          </div>

          {/* Detected List */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-bold text-slate-400">
              <span>Danh sách vùng che ({redactions.length})</span>
              {page.unredactedDataUrl && (
                <button
                  type="button"
                  onClick={() => {
                    onRestoreOriginal();
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-400 hover:underline cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Khôi phục gốc chưa che</span>
                </button>
              )}
            </div>

            {redactions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-700 p-3 text-center text-xs text-slate-500">
                Chưa có vùng che nào. Bấm <strong>Quét AI</strong> (viết tay + in),{' '}
                <strong>Quét Offline</strong> hoặc <strong>Kéo tay</strong>.
              </div>
            ) : (
              redactions.map((item) => {
                const meta = CATEGORY_META[item.category];
                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    className={`flex items-center gap-2 rounded-xl border p-2.5 text-xs transition cursor-pointer ${
                      item.id === selectedId
                        ? 'border-amber-400 bg-slate-800'
                        : 'border-slate-800 bg-slate-950/60 hover:bg-slate-800/70'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={item.enabled}
                      onChange={(e) => {
                        e.stopPropagation();
                        setRedactions((prev) =>
                          prev.map((r) =>
                            r.id === item.id ? { ...r, enabled: e.target.checked } : r
                          )
                        );
                      }}
                      className="h-4 w-4 accent-amber-500"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                        {item.isHandwritten && (
                          <span className="rounded bg-blue-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300">
                            Viết tay
                          </span>
                        )}
                      </div>
                      <div className="mt-1 truncate font-semibold text-slate-200">
                        {item.fullName}
                      </div>
                      <div className="truncate font-mono text-[11px] text-amber-300">
                        → {item.maskedText}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRedactions((prev) => prev.filter((r) => r.id !== item.id));
                      }}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-red-500/20 hover:text-red-400 cursor-pointer"
                      aria-label="Xóa vùng che"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
