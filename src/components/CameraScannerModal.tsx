import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Flashlight,
  RefreshCw,
  Smartphone,
  Sparkles,
  SwitchCamera,
  Undo2,
  X,
  Zap,
} from 'lucide-react';
import { classifyPaperSize } from '../lib/paperSizes';
import { ensureCameraPermission } from '../lib/nativeBridge';
import { useBackHandler } from '../lib/backHandler';
import { pageSignature, signatureSimilarity } from '../lib/pageSignature';
import { detectDocumentCorners } from '../lib/scannerEngine';
import type { QuadCorners } from '../types/scanner';

export interface CapturedScanItem {
  dataUrl: string;
  corners?: QuadCorners;
  confidence?: number;
}

interface CameraScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onFinishBatch: (items: CapturedScanItem[]) => void;
  onFallbackNativeCamera: () => void;
}

const STEADY_MS = 900;
const STEADY_DELTA = 0.02;
/** Hai khung hình giống nhau dưới mức này mới coi là đã sang trang khác. */
const SAME_PAGE_SIMILARITY = 0.92;

/** Chụp ảnh tĩnh độ phân giải đầy đủ của cảm biến (nét hơn nhiều so với khung video). */
async function takeStillPhoto(track: MediaStreamTrack, videoPixels: number): Promise<HTMLCanvasElement | null> {
  const Ctor = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => {
    takePhoto(s?: object): Promise<Blob>;
    getPhotoCapabilities(): Promise<{ imageWidth?: { max: number }; imageHeight?: { max: number } }>;
  } }).ImageCapture;
  if (!Ctor || track.readyState !== 'live') return null;
  const shoot = async () => {
    const cap = new Ctor(track);
    const caps = await cap.getPhotoCapabilities();
    const mw = caps.imageWidth?.max ?? 0;
    const mh = caps.imageHeight?.max ?? 0;
    if (mw * mh < videoPixels * 1.25) return null;
    const blob = await cap.takePhoto({ imageWidth: mw, imageHeight: mh });
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    if (bmp.width * bmp.height < videoPixels * 1.25) {
      bmp.close();
      return null;
    }
    const k = Math.min(1, 4096 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return c;
  };
  try {
    return await Promise.race([
      shoot(),
      new Promise<null>((r) => setTimeout(() => r(null), 3500)),
    ]);
  } catch {
    return null;
  }
}

export const CameraScannerModal: React.FC<CameraScannerModalProps> = ({
  isOpen,
  onClose,
  onFinishBatch,
  onFallbackNativeCamera,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [autoSnap, setAutoSnap] = useState(true);
  const [captured, setCaptured] = useState<CapturedScanItem[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [detectedLabel, setDetectedLabel] = useState<string>('Đang tìm khung giấy...');
  const [hasQuad, setHasQuad] = useState(false);
  const [flashBlink, setFlashBlink] = useState(false);
  const [steadyProgress, setSteadyProgress] = useState(0);

  const [retry, setRetry] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [waitingNewPage, setWaitingNewPage] = useState(false);
  const [torch, setTorch] = useState<'none' | 'off' | 'on'>('none');

  const lastQuadRef = useRef<QuadCorners | null>(null);
  const smoothedQuadRef = useRef<QuadCorners | null>(null);
  const lastConfidenceRef = useRef<number>(0);
  const steadyStartRef = useRef<number>(0);
  const capturingRef = useRef(false);
  const sessionRef = useRef(0);
  /** Dấu vân của trang vừa chụp: chỉ tự chụp tiếp khi trang trong khung đã khác. */
  const shotSignatureRef = useRef<Float32Array | null>(null);
  const changedFramesRef = useRef(0);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!isOpen) {
      stopStream();
      setCaptured([]);
      setSteadyProgress(0);
      setCapturing(false);
      setWaitingNewPage(false);
      capturingRef.current = false;
      shotSignatureRef.current = null;
      sessionRef.current++;
      return;
    }

    let cancelled = false;
    const startCamera = async () => {
      setErrorMsg(null);
      setTorch('none');
      stopStream();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setErrorMsg(
          'Trình duyệt đang chạy trên kết nối HTTP nên chặn Live Camera trực tiếp. Bạn hãy bấm "Dùng Camera gốc Android" bên dưới để chụp siêu nét ngay!'
        );
        return;
      }
      const allowed = await ensureCameraPermission();
      if (!allowed) {
        setErrorMsg('Chưa được cấp quyền Camera. Vui lòng bật quyền Camera cho SmartScan Pro trong Cài đặt Android.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 3840 },
            height: { ideal: 2160 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        const caps = track?.getCapabilities?.() as
          | { torch?: boolean; focusMode?: string[] }
          | undefined;
        if (caps?.torch) setTorch('off');
        if (caps?.focusMode?.includes('continuous')) {
          track
            .applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
            .catch(() => {});
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
      } catch (err) {
        if (cancelled) return;
        setErrorMsg(
          `Không truy cập được Camera (${err instanceof Error ? err.message : 'Bị từ chối quyền'}). Bạn có thể dùng Camera gốc hoặc tải ảnh từ máy.`
        );
      }
    };

    startCamera();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [isOpen, facingMode, retry]);

  /** Khung video hiện tại. Có viền giấy thì giữ toàn khung, không thì cắt đúng phần đang nhìn thấy. */
  const grabVideoFrame = (video: HTMLVideoElement, quad: QuadCorners | null) => {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let cropW = vw;
    let cropH = vh;
    if (!quad) {
      const cw = Math.max(1, video.clientWidth || vw);
      const ch = Math.max(1, video.clientHeight || vh);
      const scale = Math.max(cw / vw, ch / vh);
      cropW = Math.min(vw, cw / scale);
      cropH = Math.min(vh, ch / scale);
    }
    const c = document.createElement('canvas');
    c.width = Math.round(cropW);
    c.height = Math.round(cropH);
    c.getContext('2d')!.drawImage(
      video,
      (vw - cropW) / 2,
      (vh - cropH) / 2,
      cropW,
      cropH,
      0,
      0,
      c.width,
      c.height
    );
    return c;
  };

  const captureCurrentFrame = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight || capturingRef.current) return;
    capturingRef.current = true;
    setCapturing(true);
    const session = sessionRef.current;
    const quad = smoothedQuadRef.current;
    const quadConfidence = lastConfidenceRef.current;
    shotSignatureRef.current = quad ? pageSignature(video, quad) : null;
    changedFramesRef.current = 0;

    setFlashBlink(true);
    setTimeout(() => setFlashBlink(false), 180);
    navigator.vibrate?.(40);

    try {
      // Lấy khung video ngay lúc bấm làm phương án dự phòng cho ảnh tĩnh
      const frame = grabVideoFrame(video, quad);
      const track = streamRef.current?.getVideoTracks()[0];
      const still = track
        ? await takeStillPhoto(track, video.videoWidth * video.videoHeight)
        : null;
      let image = frame;
      let det = still ? detectDocumentCorners(still, { refine: true }) : null;
      // Ảnh tĩnh không thấy viền trong khi video có: tin khung video
      if (still && (det!.detected || !quad)) {
        image = still;
      } else {
        det = detectDocumentCorners(frame, { refine: true });
        if (!det.detected && quad) {
          det = { detected: true, corners: quad, confidence: quadConfidence };
        }
      }
      const item: CapturedScanItem = {
        dataUrl: image.toDataURL('image/jpeg', 0.93),
        corners: det!.detected ? det!.corners : undefined,
        confidence: det!.confidence,
      };
      if (session === sessionRef.current) setCaptured((prev) => [...prev, item]);
    } finally {
      if (session === sessionRef.current) {
        capturingRef.current = false;
        setCapturing(false);
      }
    }
  };

  const confirmDiscard = () =>
    captured.length === 0 ||
    window.confirm(`Bỏ ${captured.length} trang vừa chụp?`);

  const handleClose = () => {
    if (confirmDiscard()) onClose();
  };
  useBackHandler(isOpen, handleClose);

  const handleNativeCamera = () => {
    if (!confirmDiscard()) return;
    onClose();
    onFallbackNativeCamera();
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    const on = torch !== 'on';
    try {
      await track?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      setTorch(on ? 'on' : 'off');
    } catch {
      setTorch('none');
    }
  };

  // Real-time document border detection loop
  useEffect(() => {
    if (!isOpen || errorMsg) return;

    let timer = 0;
    const loop = () => {
      const t0 = performance.now();
      if (!document.hidden && !capturingRef.current) tick();
      // Máy yếu thì giãn nhịp dò để camera không bị giật
      timer = window.setTimeout(loop, Math.max(110, (performance.now() - t0) * 1.5));
    };

    const tick = () => {
      const video = videoRef.current;
      const overlay = overlayRef.current;
      if (!video || !overlay || video.readyState < 2 || !video.videoWidth) return;

      if (overlay.width !== video.clientWidth || overlay.height !== video.clientHeight) {
        overlay.width = Math.max(1, video.clientWidth);
        overlay.height = Math.max(1, video.clientHeight);
      }

      const ctx = overlay.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, overlay.width, overlay.height);

      const res = detectDocumentCorners(video);
      if (!res.detected) {
        setHasQuad(false);
        setDetectedLabel('Đưa tài liệu vào khung hình...');
        steadyStartRef.current = 0;
        setSteadyProgress(0);
        lastQuadRef.current = null;
        smoothedQuadRef.current = null;
        lastConfidenceRef.current = 0;
        return;
      }

      // Exponential moving average smoothing for rock-steady corner overlay
      const alpha = 0.55;
      const smooth: QuadCorners = smoothedQuadRef.current
        ? (res.corners.map((p, i) => ({
            x: smoothedQuadRef.current![i].x * (1 - alpha) + p.x * alpha,
            y: smoothedQuadRef.current![i].y * (1 - alpha) + p.y * alpha,
          })) as QuadCorners)
        : res.corners;
      smoothedQuadRef.current = smooth;
      lastConfidenceRef.current = res.confidence;

      setHasQuad(true);
      const paper = classifyPaperSize(smooth, video.videoWidth, video.videoHeight);
      setDetectedLabel(`${paper.label} • ${res.confidence}%`);

      // Map normalized corners to object-cover display box
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const cw = overlay.width;
      const ch = overlay.height;
      const scale = Math.max(cw / vw, ch / vh);
      const drawW = vw * scale;
      const drawH = vh * scale;
      const offX = (cw - drawW) * 0.5;
      const offY = (ch - drawH) * 0.5;

      const pts = smooth.map((p) => ({
        x: offX + p.x * drawW,
        y: offY + p.y * drawH,
      }));

      ctx.save();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[2].x, pts[2].y);
      ctx.lineTo(pts[3].x, pts[3].y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Draw crisp paper size badge right above the top edge of the detected sheet
      const midTopX = (pts[0].x + pts[1].x) * 0.5;
      const midTopY = Math.max(24, Math.min(pts[0].y, pts[1].y) - 12);
      const badgeText =
        paper.sizeId !== 'auto'
          ? `${paper.sizeId} (${paper.widthMm}×${paper.heightMm}mm)`
          : `1:${paper.measuredRatio.toFixed(2)}`;
      ctx.font = '700 12px "Plus Jakarta Sans", sans-serif';
      const tw = ctx.measureText(badgeText).width + 16;
      ctx.fillStyle = 'rgba(16, 185, 129, 0.92)';
      ctx.beginPath();
      ctx.roundRect(midTopX - tw / 2, midTopY - 22, tw, 22, 8);
      ctx.fill();
      ctx.fillStyle = '#052E16';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, midTopX, midTopY - 11);

      for (const pt of pts) {
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      ctx.restore();

      // Tự chụp: giữ yên đủ lâu VÀ không phải trang vừa chụp
      if (!autoSnap || res.confidence < 72) {
        steadyStartRef.current = 0;
        setSteadyProgress(0);
        setWaitingNewPage(false);
        lastQuadRef.current = res.corners;
        return;
      }

      if (shotSignatureRef.current) {
        const sig = pageSignature(video, smooth);
        const same =
          !sig || signatureSimilarity(sig, shotSignatureRef.current) >= SAME_PAGE_SIMILARITY;
        changedFramesRef.current = same ? 0 : changedFramesRef.current + 1;
        if (changedFramesRef.current < 3) {
          setWaitingNewPage(true);
          setSteadyProgress(0);
          steadyStartRef.current = 0;
          lastQuadRef.current = res.corners;
          return;
        }
      }
      setWaitingNewPage(false);

      const prevQuad = lastQuadRef.current;
      const moved = prevQuad
        ? Math.max(
            ...res.corners.map((c, i) => Math.hypot(c.x - prevQuad[i].x, c.y - prevQuad[i].y))
          )
        : 1;
      lastQuadRef.current = res.corners;
      if (moved > STEADY_DELTA) {
        steadyStartRef.current = Date.now();
        setSteadyProgress(0);
        return;
      }
      if (!steadyStartRef.current) steadyStartRef.current = Date.now();
      const elapsed = Date.now() - steadyStartRef.current;
      setSteadyProgress(Math.min(100, Math.round((elapsed / STEADY_MS) * 100)));
      if (elapsed >= STEADY_MS) {
        steadyStartRef.current = 0;
        setSteadyProgress(0);
        void captureCurrentFrame();
      }
    };

    loop();
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, errorMsg, autoSnap]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-2 bg-slate-900/90 px-4 py-3 safe-pt">
        <button
          type="button"
          onClick={handleClose}
          className="flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20 cursor-pointer"
          aria-label="Đóng camera"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-2 rounded-full bg-slate-800 px-3.5 py-1.5 text-xs font-semibold">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              hasQuad ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
            }`}
          />
          <span className="max-w-[110px] truncate sm:max-w-xs">{detectedLabel}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoSnap((v) => !v)}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition cursor-pointer ${
              autoSnap
                ? 'bg-emerald-600 text-white'
                : 'bg-white/10 text-slate-300 hover:bg-white/20'
            }`}
          >
            <Zap className="h-4 w-4" />
            <span className="whitespace-nowrap">{autoSnap ? 'Tự chụp' : 'Chụp tay'}</span>
          </button>
          {torch !== 'none' && (
            <button
              type="button"
              onClick={toggleTorch}
              className={`flex min-h-11 min-w-11 items-center justify-center rounded-xl cursor-pointer ${
                torch === 'on' ? 'bg-amber-400 text-slate-900' : 'bg-white/10 text-white hover:bg-white/20'
              }`}
              title="Bật / tắt đèn flash"
            >
              <Flashlight className="h-5 w-5" />
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))
            }
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20 cursor-pointer"
            title="Đổi Camera Trước / Sau"
          >
            <SwitchCamera className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Camera Viewfinder */}
      <div className="relative flex-1 overflow-hidden bg-black">
        {errorMsg ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center">
            <div className="max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6">
              <Smartphone className="mx-auto h-10 w-10 text-blue-400" />
              <h3 className="mt-3 text-base font-bold text-white">
                Dùng Camera gốc độ nét cao
              </h3>
              <p className="mt-2 text-sm text-slate-300">{errorMsg}</p>
              <div className="mt-5 flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={handleNativeCamera}
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
                >
                  <Camera className="h-5 w-5" />
                  <span>Mở Camera gốc điện thoại / Chọn ảnh</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRetry((n) => n + 1)}
                  className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-700 cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4" />
                  <span>Thử kết nối lại Live Camera</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              className="h-full w-full object-cover"
            />
            <canvas
              ref={overlayRef}
              className="pointer-events-none absolute inset-0 h-full w-full"
            />
            {steadyProgress > 0 && (
              <div className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-emerald-600/90 px-4 py-1.5 text-xs font-bold text-white shadow-lg">
                Giữ yên để tự chụp... {steadyProgress}%
              </div>
            )}
            {(capturing || waitingNewPage) && (
              <div className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-slate-900/85 px-4 py-1.5 text-xs font-bold text-white shadow-lg">
                {capturing ? 'Đang chụp nét cao, giữ yên...' : 'Đã chụp xong. Lật sang trang tiếp theo'}
              </div>
            )}
            {captured.length > 0 && (
              <div className="absolute bottom-16 right-3 flex flex-col items-center gap-1.5">
                <img
                  src={captured[captured.length - 1].dataUrl}
                  alt="Trang vừa chụp"
                  className="h-20 w-16 rounded-lg border-2 border-white object-cover shadow-lg"
                />
                <button
                  type="button"
                  onClick={() => {
                    setCaptured((prev) => prev.slice(0, -1));
                    shotSignatureRef.current = null;
                  }}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-slate-900/85 px-2 text-[11px] font-semibold text-white cursor-pointer"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  <span>Chụp lại</span>
                </button>
              </div>
            )}
            {flashBlink && (
              <div className="pointer-events-none absolute inset-0 bg-white/80 transition-opacity" />
            )}
          </>
        )}
      </div>

      {/* Bottom Shutter Bar */}
      <div className="flex items-center justify-between gap-4 bg-slate-900/95 px-5 py-4 safe-pb">
        <button
          type="button"
          onClick={handleNativeCamera}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/20 cursor-pointer"
        >
          <Sparkles className="h-4 w-4 text-blue-400" />
          <span>Camera gốc</span>
        </button>

        <button
          type="button"
          onClick={captureCurrentFrame}
          disabled={Boolean(errorMsg) || capturing}
          className="flex h-16 w-16 items-center justify-center rounded-full border-4 border-white bg-blue-600 shadow-lg transition hover:bg-blue-500 active:scale-95 disabled:opacity-40 cursor-pointer"
          aria-label="Chụp trang"
        >
          <Camera className="h-7 w-7 text-white" />
        </button>

        <button
          type="button"
          disabled={captured.length === 0 || capturing}
          onClick={() => onFinishBatch([...captured])}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 sm:text-sm cursor-pointer"
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>Xong ({captured.length})</span>
        </button>
      </div>
    </div>
  );
};
