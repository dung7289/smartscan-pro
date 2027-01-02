import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Lock,
  Maximize2,
  RotateCw,
  Scan,
  Unlock,
} from 'lucide-react';
import {
  buildPaperInfoForSelection,
  classifyPaperSize,
  PAPER_QUICK_LIST,
} from '../lib/paperSizes';
import {
  detectDocumentCorners,
  FULL_CORNERS,
  loadImageElement,
  orderCorners,
} from '../lib/scannerEngine';
import type {
  DraftPageInput,
  PaperSizeId,
  Point2D,
  QuadCorners,
} from '../types/scanner';

interface CropAndSizeStepProps {
  drafts: DraftPageInput[];
  activeIdx: number;
  onChangeActiveIdx: (idx: number) => void;
  onUpdateDraft: (idx: number, patch: Partial<DraftPageInput>) => void;
  onCancel: () => void;
  onNext: () => void;
}

type DragTarget =
  | { kind: 'corner'; index: number }
  | { kind: 'edge'; edgeIndex: number; startPt: Point2D; startCorners: QuadCorners };

export const CropAndSizeStep: React.FC<CropAndSizeStepProps> = ({
  drafts,
  activeIdx,
  onChangeActiveIdx,
  onUpdateDraft,
  onCancel,
  onNext,
}) => {
  const draft = drafts[activeIdx];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [dragTarget, setDragTarget] = useState<DragTarget | null>(null);
  const [loupePos, setLoupePos] = useState<Point2D | null>(null);
  const [canvasBox, setCanvasBox] = useState<{
    w: number;
    h: number;
    drawX: number;
    drawY: number;
    drawW: number;
    drawH: number;
  }>({ w: 1, h: 1, drawX: 0, drawY: 0, drawW: 1, drawH: 1 });

  useEffect(() => {
    if (!draft) return;
    let alive = true;
    loadImageElement(draft.originalDataUrl).then((img) => {
      if (!alive) return;
      imgRef.current = img;
      drawCanvas();
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id, draft?.originalDataUrl]);

  const drawCanvas = () => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!container || !canvas || !img || !draft) return;

    const cw = Math.max(200, container.clientWidth);
    const ch = Math.max(200, container.clientHeight);
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const pw = Math.round(cw * dpr);
    const ph = Math.round(ch * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Vẽ theo điểm ảnh CSS, độ phân giải thật của màn hình do phép co giãn lo
    ctx.setTransform(pw / cw, 0, 0, ph / ch, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, cw, ch);

    const pad = 20;
    const availW = Math.max(80, cw - pad * 2);
    const availH = Math.max(80, ch - pad * 2);

    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const scale = Math.min(availW / iw, availH / ih);
    const drawW = iw * scale;
    const drawH = ih * scale;
    const drawX = (cw - drawW) * 0.5;
    const drawY = (ch - drawH) * 0.5;

    setCanvasBox({ w: cw, h: ch, drawX, drawY, drawW, drawH });

    ctx.drawImage(img, drawX, drawY, drawW, drawH);

    // Darken outside of selected quad
    const pts = draft.corners.map((c) => ({
      x: drawX + c.x * drawW,
      y: drawY + c.y * drawH,
    }));

    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.52)';
    ctx.beginPath();
    ctx.rect(drawX, drawY, drawW, drawH);
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();

    // Quad outline
    ctx.save();
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.closePath();
    ctx.stroke();

    // Edge midpoint handles
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % 4];
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(mx, my, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Corner handles
    for (let i = 0; i < 4; i++) {
      const pt = pts[i];
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#10B981';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Magnifier loupe when dragging a corner on touch/mouse
    if (loupePos && dragTarget?.kind === 'corner') {
      const loupeR = 54;
      const lx = loupePos.x < 0.5 ? cw - loupeR - 18 : loupeR + 18;
      const ly = loupeR + 18;

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(lx - loupeR, ly - loupeR, loupeR * 2, loupeR * 2);

      const zoom = 2.6;
      const srcCenterX = loupePos.x * iw;
      const srcCenterY = loupePos.y * ih;
      const viewSize = (loupeR * 2) / (scale * zoom);
      ctx.drawImage(
        img,
        srcCenterX - viewSize * 0.5,
        srcCenterY - viewSize * 0.5,
        viewSize,
        viewSize,
        lx - loupeR,
        ly - loupeR,
        loupeR * 2,
        loupeR * 2
      );

      // Crosshair
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(lx - 18, ly);
      ctx.lineTo(lx + 18, ly);
      ctx.moveTo(lx, ly - 18);
      ctx.lineTo(lx, ly + 18);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  };

  useEffect(() => {
    drawCanvas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.corners, loupePos, dragTarget]);

  useEffect(() => {
    const onResize = () => drawCanvas();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id]);

  if (!draft) return null;

  const clientToNormalized = (clientX: number, clientY: number): Point2D => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0.5, y: 0.5 };
    const rect = canvas.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    const nx = (cx - canvasBox.drawX) / Math.max(1, canvasBox.drawW);
    const ny = (cy - canvasBox.drawY) / Math.max(1, canvasBox.drawH);
    return {
      x: Math.max(0, Math.min(1, nx)),
      y: Math.max(0, Math.min(1, ny)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    const pts = draft.corners.map((c) => ({
      x: canvasBox.drawX + c.x * canvasBox.drawW,
      y: canvasBox.drawY + c.y * canvasBox.drawH,
    }));

    // Prioritize corners within 36px touch radius
    let bestCorner = -1;
    let bestDist = 36;
    for (let i = 0; i < 4; i++) {
      const d = Math.hypot(px - pts[i].x, py - pts[i].y);
      if (d < bestDist) {
        bestDist = d;
        bestCorner = i;
      }
    }

    if (bestCorner >= 0) {
      canvas.setPointerCapture(e.pointerId);
      setDragTarget({ kind: 'corner', index: bestCorner });
      setLoupePos(draft.corners[bestCorner]);
      return;
    }

    // Check edge midpoints within 30px
    let bestEdge = -1;
    let bestEdgeDist = 30;
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % 4];
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const d = Math.hypot(px - mx, py - my);
      if (d < bestEdgeDist) {
        bestEdgeDist = d;
        bestEdge = i;
      }
    }

    if (bestEdge >= 0) {
      canvas.setPointerCapture(e.pointerId);
      const startPt = clientToNormalized(e.clientX, e.clientY);
      setDragTarget({
        kind: 'edge',
        edgeIndex: bestEdge,
        startPt,
        startCorners: [...draft.corners] as QuadCorners,
      });
    }
  };

  const updateCornersWithClassification = (nextCorners: QuadCorners) => {
    const detected = classifyPaperSize(
      nextCorners,
      draft.imgWidth,
      draft.imgHeight,
      draft.rotation
    );
    onUpdateDraft(activeIdx, {
      corners: nextCorners,
      detectedPaper: detected,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragTarget) return;
    const norm = clientToNormalized(e.clientX, e.clientY);

    if (dragTarget.kind === 'corner') {
      const next = [...draft.corners] as QuadCorners;
      next[dragTarget.index] = norm;
      setLoupePos(norm);
      updateCornersWithClassification(next);
    } else if (dragTarget.kind === 'edge') {
      const dx = norm.x - dragTarget.startPt.x;
      const dy = norm.y - dragTarget.startPt.y;
      const i0 = dragTarget.edgeIndex;
      const i1 = (dragTarget.edgeIndex + 1) % 4;
      const next = [...dragTarget.startCorners] as QuadCorners;
      next[i0] = {
        x: Math.max(0, Math.min(1, dragTarget.startCorners[i0].x + dx)),
        y: Math.max(0, Math.min(1, dragTarget.startCorners[i0].y + dy)),
      };
      next[i1] = {
        x: Math.max(0, Math.min(1, dragTarget.startCorners[i1].x + dx)),
        y: Math.max(0, Math.min(1, dragTarget.startCorners[i1].y + dy)),
      };
      updateCornersWithClassification(next);
    }
  };

  const handlePointerUp = () => {
    setDragTarget(null);
    setLoupePos(null);
  };

  const handleAutoDetectAgain = () => {
    if (!imgRef.current) return;
    const res = detectDocumentCorners(imgRef.current, { refine: true });
    const detected = classifyPaperSize(
      res.corners,
      draft.imgWidth,
      draft.imgHeight,
      draft.rotation
    );
    onUpdateDraft(activeIdx, {
      corners: res.corners,
      detectedConfidence: res.confidence,
      detectedPaper: detected,
    });
  };

  const handleFullFrame = () => {
    updateCornersWithClassification(FULL_CORNERS);
  };

  const handleRotate = () => {
    const nextRot = ((draft.rotation + 90) % 360) as 0 | 90 | 180 | 270;
    const detected = classifyPaperSize(
      draft.corners,
      draft.imgWidth,
      draft.imgHeight,
      nextRot
    );
    onUpdateDraft(activeIdx, { rotation: nextRot, detectedPaper: detected });
  };

  const activePaperInfo = buildPaperInfoForSelection(
    draft.selectedPaperSize,
    draft.detectedPaper
  );

  const handleSelectPaper = (id: PaperSizeId) => {
    onUpdateDraft(activeIdx, {
      selectedPaperSize: id,
      lockStandardRatio: id !== 'RECEIPT',
    });
  };

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-slate-950 text-white">
      {/* Top Bar */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-3 py-2.5 sm:px-5 safe-pt">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Hủy</span>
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
              <span className={drafts.length > 1 ? 'hidden sm:inline' : ''}>Căn 4 góc & Khổ giấy</span>
              {drafts.length > 1 ? ` ${activeIdx + 1}/${drafts.length}` : ''}
            </div>
            <div className="hidden text-[11px] text-emerald-400 sm:block">
              {draft.detectedConfidence > 0
                ? `Tự nhận diện: ${draft.detectedPaper.label}`
                : 'Kéo 4 góc xanh ôm sát mép tài liệu'}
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
          onClick={() => {
            onUpdateDraft(activeIdx, { corners: orderCorners(draft.corners) });
            onNext();
          }}
          className="inline-flex min-h-11 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-sm font-bold text-white shadow-sm hover:bg-blue-500 cursor-pointer"
        >
          <span>Nắn thẳng</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>

      {/* Main Interactive Crop Canvas */}
      <div ref={containerRef} className="relative flex-1 overflow-hidden touch-none">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="h-full w-full cursor-crosshair touch-none"
        />

        {/* Floating quick tools on image */}
        <div className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 max-w-[96vw]">
          <div className="pointer-events-auto flex items-center gap-1 rounded-2xl border border-slate-700/80 bg-slate-900/90 p-1 shadow-xl backdrop-blur-md">
            <button
              type="button"
              onClick={handleAutoDetectAgain}
              className="inline-flex min-h-10 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold text-emerald-400 hover:bg-slate-800 cursor-pointer"
            >
              <Scan className="h-4 w-4 shrink-0" />
              <span>Tự bắt viền</span>
            </button>
            <button
              type="button"
              onClick={handleFullFrame}
              className="inline-flex min-h-10 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <Maximize2 className="h-4 w-4 shrink-0" />
              <span>Toàn khung</span>
            </button>
            <button
              type="button"
              onClick={handleRotate}
              className="inline-flex min-h-10 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <RotateCw className="h-4 w-4 shrink-0" />
              <span>Xoay {draft.rotation}°</span>
            </button>
          </div>
        </div>
      </div>

      {/* Paper Size Recognition & Selection Panel */}
      <div className="border-t border-slate-800 bg-slate-900 px-3 py-3 sm:px-5 safe-pb">
        <div className="mx-auto max-w-4xl space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-300">
                <Check className="h-3.5 w-3.5" />
                Khổ chuẩn: {activePaperInfo.label}
              </span>
              <span className="hidden text-slate-400 sm:inline">
                (Tỷ lệ đo: 1:{draft.detectedPaper.measuredRatio.toFixed(2)})
              </span>
            </div>

            <button
              type="button"
              onClick={() =>
                onUpdateDraft(activeIdx, {
                  lockStandardRatio: !draft.lockStandardRatio,
                })
              }
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition cursor-pointer ${
                draft.lockStandardRatio
                  ? 'border-blue-500/60 bg-blue-600/20 text-blue-300'
                  : 'border-slate-700 bg-slate-800 text-slate-300'
              }`}
            >
              {draft.lockStandardRatio ? (
                <Lock className="h-3.5 w-3.5" />
              ) : (
                <Unlock className="h-3.5 w-3.5" />
              )}
              <span>Ép tỷ lệ khổ giấy chuẩn</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {PAPER_QUICK_LIST.map((spec) => {
              const isSelected = draft.selectedPaperSize === spec.id;
              const isAutoHit =
                spec.id !== 'auto' && draft.detectedPaper.sizeId === spec.id;
              return (
                <button
                  key={spec.id}
                  type="button"
                  onClick={() => handleSelectPaper(spec.id)}
                  className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition cursor-pointer ${
                    isSelected
                      ? 'border-blue-500 bg-blue-600 text-white shadow-sm'
                      : isAutoHit
                        ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                        : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  <span>{spec.shortLabel}</span>
                  {isAutoHit && spec.id !== 'auto' && (
                    <span className="rounded bg-emerald-500/25 px-1 py-0.5 text-[10px] text-emerald-200">
                      Gợi ý
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
