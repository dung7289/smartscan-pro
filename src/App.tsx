import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  FilePlus2,
  FileText,
  FolderOpen,
  ScanLine,
  Smartphone,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { AndroidConnectModal } from './components/AndroidConnectModal';
import { CameraScannerModal } from './components/CameraScannerModal';
import { CropAndSizeStep } from './components/CropAndSizeStep';
import { DocumentWorkspace } from './components/DocumentWorkspace';
import { EnhanceStep } from './components/EnhanceStep';
import { Header } from './components/Header';
import {
  buildPaperInfoForSelection,
  classifyPaperSize,
} from './lib/paperSizes';
import {
  capturePhotoNative,
  isNativeApp,
  pickMultipleImagesNative,
} from './lib/nativeBridge';
import {
  detectDocumentCorners,
  FULL_CORNERS,
  generateDemoSceneDataUrl,
  loadImageElement,
} from './lib/scannerEngine';
import {
  fetchNetworkInfo,
  getAllLocalDocuments,
  type NetworkInfoResponse,
  subscribeToSyncEvents,
  syncDeleteDocument,
  syncFetchDocuments,
  syncPushDocument,
} from './lib/storageSync';
import type {
  DraftPageInput,
  ScanDocument,
  ScannedPage,
} from './types/scanner';

function uid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function App() {
  const [documents, setDocuments] = useState<ScanDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Capture & Scan pipeline state
  const [drafts, setDrafts] = useState<DraftPageInput[]>([]);
  const [draftIdx, setDraftIdx] = useState(0);
  const [pipelineStep, setPipelineStep] = useState<'none' | 'crop' | 'enhance'>('none');
  const [editingTarget, setEditingTarget] = useState<{
    mode: 'new_doc' | 'append_doc' | 'edit_page';
    docId?: string;
    pageIndex?: number;
  }>({ mode: 'new_doc' });

  // Modals & network sync
  const [liveCamOpen, setLiveCamOpen] = useState(false);
  const [androidModalOpen, setAndroidModalOpen] = useState(false);
  const [networkInfo, setNetworkInfo] = useState<NetworkInfoResponse | null>(null);
  const [serverOnline, setServerOnline] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  };

  const refreshDocuments = async () => {
    const remote = await syncFetchDocuments();
    if (remote) {
      setServerOnline(true);
      setDocuments(remote);
    } else {
      const local = await getAllLocalDocuments();
      setDocuments(local);
    }
  };

  useEffect(() => {
    getAllLocalDocuments().then(setDocuments).catch(() => {});
    refreshDocuments();
    fetchNetworkInfo().then((info) => {
      if (info) {
        setNetworkInfo(info);
        setServerOnline(true);
      }
    });

    const unsub = subscribeToSyncEvents(() => {
      refreshDocuments();
      showToast('Đã đồng bộ tài liệu mới qua Wi-Fi!');
    });
    return unsub;
  }, []);

  const activeDoc = useMemo(
    () => documents.find((d) => d.id === activeDocId) || null,
    [documents, activeDocId]
  );

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.pages.some(
          (p) =>
            p.paperInfo.label.toLowerCase().includes(q) ||
            (p.ocrText && p.ocrText.toLowerCase().includes(q))
        )
    );
  }, [documents, searchQuery]);

  // Convert raw image DataURLs (or live-camera captures with pre-locked corners) into DraftPageInputs
  const startPipelineFromDataUrls = async (
    dataUrls: string[],
    target: { mode: 'new_doc' | 'append_doc'; docId?: string },
    preLocked?: { corners?: ScannedPage['corners']; confidence?: number }[]
  ) => {
    if (dataUrls.length === 0) return;

    const builtDrafts: DraftPageInput[] = [];
    for (let i = 0; i < dataUrls.length; i++) {
      const url = dataUrls[i];
      const img = await loadImageElement(url);
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;

      const pre = preLocked?.[i];
      const det =
        pre?.corners && (pre.confidence || 0) >= 65
          ? { detected: true, confidence: pre.confidence!, corners: pre.corners }
          : detectDocumentCorners(img);
      const effectiveCorners = det.detected ? det.corners : FULL_CORNERS;
      const paper = classifyPaperSize(effectiveCorners, iw, ih, 0);
      const autoSelectedSize =
        det.detected && paper.sizeId !== 'auto' && paper.confidence >= 76
          ? paper.sizeId
          : 'auto';

      builtDrafts.push({
        id: uid('page'),
        originalDataUrl: url,
        imgWidth: iw,
        imgHeight: ih,
        corners: effectiveCorners,
        detectedConfidence: det.confidence,
        rotation: 0,
        filter: 'magic_color',
        adjustments: { brightness: 0, contrast: 8, sharpness: 30 },
        selectedPaperSize: autoSelectedSize,
        lockStandardRatio: det.detected && autoSelectedSize !== 'RECEIPT',
        detectedPaper: paper,
      });
    }

    setEditingTarget(target);
    setDrafts(builtDrafts);
    setDraftIdx(0);
    setPipelineStep('crop');
  };

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const urls: string[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue;
      urls.push(await readFileAsDataUrl(file));
    }
    if (urls.length === 0) {
      showToast('Vui lòng chọn file ảnh (JPG, PNG, WebP).');
      return;
    }
    const target = activeDocId
      ? { mode: 'append_doc' as const, docId: activeDocId }
      : { mode: 'new_doc' as const };
    await startPipelineFromDataUrls(urls, target);
  };

  const triggerCameraCapture = async () => {
    if (isNativeApp()) {
      const dataUrl = await capturePhotoNative();
      if (dataUrl) {
        const target = activeDocId
          ? { mode: 'append_doc' as const, docId: activeDocId }
          : { mode: 'new_doc' as const };
        await startPipelineFromDataUrls([dataUrl], target);
      }
      return;
    }
    nativeCameraInputRef.current?.click();
  };

  const triggerPickImages = async () => {
    if (isNativeApp()) {
      const urls = await pickMultipleImagesNative();
      if (urls.length > 0) {
        const target = activeDocId
          ? { mode: 'append_doc' as const, docId: activeDocId }
          : { mode: 'new_doc' as const };
        await startPipelineFromDataUrls(urls, target);
      }
      return;
    }
    uploadInputRef.current?.click();
  };

  const handleLoadDemo = async () => {
    const demoUrl = generateDemoSceneDataUrl();
    await startPipelineFromDataUrls([demoUrl], { mode: 'new_doc' });
  };

  const handleUpdateDraft = (idx: number, patch: Partial<DraftPageInput>) => {
    setDrafts((prev) =>
      prev.map((d, i) => (i === idx ? { ...d, ...patch } : d))
    );
  };

  const handleEditExistingPage = (pageIndex: number) => {
    if (!activeDoc) return;
    const p = activeDoc.pages[pageIndex];
    const draft: DraftPageInput = {
      id: p.id,
      originalDataUrl: p.originalDataUrl,
      imgWidth: p.width,
      imgHeight: p.height,
      corners: p.corners,
      detectedConfidence: p.paperInfo.confidence,
      rotation: p.rotation,
      filter: p.filter,
      adjustments: p.adjustments,
      selectedPaperSize: p.paperSize,
      lockStandardRatio: p.lockStandardRatio,
      detectedPaper: p.paperInfo,
    };
    setEditingTarget({
      mode: 'edit_page',
      docId: activeDoc.id,
      pageIndex,
    });
    setDrafts([draft]);
    setDraftIdx(0);
    setPipelineStep('crop');
  };

  const handleConfirmSave = async (
    rendered: {
      processedDataUrl: string;
      unredactedDataUrl?: string;
      redactions?: ScannedPage['redactions'];
      redactionStyle?: ScannedPage['redactionStyle'];
      redactionRule?: ScannedPage['redactionRule'];
      idMaskRule?: ScannedPage['idMaskRule'];
      width: number;
      height: number;
    }[]
  ) => {
    const newPages: ScannedPage[] = drafts.map((d, idx) => {
      const r = rendered[idx];
      const paperInfo = buildPaperInfoForSelection(
        d.selectedPaperSize,
        d.detectedPaper
      );
      return {
        id: d.id,
        originalDataUrl: d.originalDataUrl,
        processedDataUrl: r.processedDataUrl,
        unredactedDataUrl: r.unredactedDataUrl,
        redactions: r.redactions,
        redactionStyle: r.redactionStyle,
        redactionRule: r.redactionRule,
        idMaskRule: r.idMaskRule,
        corners: d.corners,
        rotation: d.rotation,
        filter: d.filter,
        adjustments: d.adjustments,
        paperSize: d.selectedPaperSize,
        lockStandardRatio: d.lockStandardRatio,
        paperInfo,
        width: r.width,
        height: r.height,
      };
    });

    const totalRedacted = newPages.reduce(
      (sum, p) => sum + (p.redactions?.filter((x) => x.enabled).length || 0),
      0
    );

    const isAndroid = /Android/i.test(navigator.userAgent);
    let updatedDoc: ScanDocument;

    if (editingTarget.mode === 'new_doc') {
      const now = Date.now();
      const firstPaper = newPages[0]?.paperInfo.sizeId || 'A4';
      const dateStr = new Date(now).toLocaleDateString('vi-VN');
      const timeStr = new Date(now).toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
      });
      updatedDoc = {
        id: uid('doc'),
        title: `Tài liệu ${firstPaper === 'auto' ? '' : firstPaper + ' '}${dateStr} ${timeStr}`.trim(),
        createdAt: now,
        updatedAt: now,
        defaultPaperSize: firstPaper,
        lockStandardRatio: true,
        pages: newPages,
        sourceDevice: isAndroid ? 'Android' : 'PC',
      };
      setDocuments((prev) => [updatedDoc, ...prev]);
      setActiveDocId(updatedDoc.id);
    } else if (editingTarget.mode === 'append_doc' && editingTarget.docId) {
      const targetDoc = documents.find((d) => d.id === editingTarget.docId);
      if (!targetDoc) return;
      updatedDoc = {
        ...targetDoc,
        updatedAt: Date.now(),
        pages: [...targetDoc.pages, ...newPages],
      };
      setDocuments((prev) =>
        prev.map((d) => (d.id === updatedDoc.id ? updatedDoc : d))
      );
    } else if (
      editingTarget.mode === 'edit_page' &&
      editingTarget.docId &&
      editingTarget.pageIndex !== undefined
    ) {
      const targetDoc = documents.find((d) => d.id === editingTarget.docId);
      if (!targetDoc) return;
      const pages = targetDoc.pages.map((p, i) =>
        i === editingTarget.pageIndex ? { ...newPages[0], ocrText: p.ocrText } : p
      );
      updatedDoc = {
        ...targetDoc,
        updatedAt: Date.now(),
        pages,
      };
      setDocuments((prev) =>
        prev.map((d) => (d.id === updatedDoc.id ? updatedDoc : d))
      );
    } else {
      return;
    }

    setPipelineStep('none');
    setDrafts([]);

    const synced = await syncPushDocument(updatedDoc);
    if (totalRedacted > 0) {
      showToast(`Đã lưu & tự động che ${totalRedacted} mục Họ tên/CCCD!`);
    } else {
      showToast(
        synced
          ? 'Đã lưu & đồng bộ tài liệu!'
          : 'Đã lưu tài liệu trên thiết bị!'
      );
    }
  };

  const handleUpdateDocument = async (updated: ScanDocument) => {
    setDocuments((prev) =>
      prev.map((d) => (d.id === updated.id ? updated : d))
    );
    await syncPushDocument(updated);
  };

  const handleDeleteDocument = async (
    e: React.MouseEvent,
    docId: string
  ) => {
    e.stopPropagation();
    setDocuments((prev) => prev.filter((d) => d.id !== docId));
    if (activeDocId === docId) setActiveDocId(null);
    await syncDeleteDocument(docId);
    showToast('Đã xóa tài liệu.');
  };

  return (
    <div
      className="min-h-screen bg-[#F8FAFC] text-[#0F172A]"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        handleFilesSelected(e.dataTransfer.files);
      }}
    >
      {/* Hidden native inputs for file upload & Android native camera */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          handleFilesSelected(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={nativeCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          handleFilesSelected(e.target.files);
          e.target.value = '';
        }}
      />

      <Header
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onOpenAndroidModal={() => setAndroidModalOpen(true)}
        onLoadDemo={handleLoadDemo}
        onTriggerNativeCamera={triggerCameraCapture}
        onTriggerUpload={triggerPickImages}
        onOpenLiveCamera={() => setLiveCamOpen(true)}
        serverOnline={serverOnline}
        showActions={!activeDoc}
      />

      {activeDoc ? (
        <DocumentWorkspace
          doc={activeDoc}
          onBack={() => setActiveDocId(null)}
          onUpdateDocument={handleUpdateDocument}
          onEditPage={handleEditExistingPage}
          onAddMoreFromCamera={triggerCameraCapture}
          onAddMoreFromUpload={triggerPickImages}
          onAddMoreFromLiveCam={() => setLiveCamOpen(true)}
          onNotify={showToast}
        />
      ) : (
        <main className="mx-auto max-w-6xl px-4 py-6 pb-28 sm:pb-10">
          {/* Quick Hero Action Strip when empty or as quick dropzone */}
          {documents.length === 0 ? (
            <div className="mx-auto max-w-2xl rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-10">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
                <ScanLine className="h-8 w-8" />
              </div>
              <h2 className="mt-4 text-xl font-extrabold text-slate-900 sm:text-2xl">
                Quét Tài Liệu Thông Minh Như CamScanner
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Tự động bắt 4 góc giấy, nhận diện khổ{' '}
                <strong>A4, A5, A3, Letter, CCCD / Thẻ ID</strong>, nắn thẳng
                phối cảnh, làm trắng nền giữ con dấu đỏ, ghép PDF và trích xuất
                chữ Tiếng Việt.
              </p>

              <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={triggerCameraCapture}
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-blue-700 cursor-pointer"
                >
                  <Camera className="h-5 w-5" />
                  <span>Chụp Camera</span>
                </button>

                <button
                  type="button"
                  onClick={triggerPickImages}
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  <FilePlus2 className="h-5 w-5 text-blue-600" />
                  <span>Chọn ảnh từ máy</span>
                </button>

                <button
                  type="button"
                  onClick={handleLoadDemo}
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                >
                  <Sparkles className="h-5 w-5" />
                  <span>Thử ảnh mẫu A4</span>
                </button>
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-4 border-t border-slate-100 pt-5 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <UploadCloud className="h-4 w-4 text-slate-400" />
                  Kéo thả nhiều ảnh vào đây
                </span>
                <button
                  type="button"
                  onClick={() => setAndroidModalOpen(true)}
                  className="inline-flex items-center gap-1.5 font-semibold text-blue-600 hover:underline cursor-pointer"
                >
                  <Smartphone className="h-4 w-4" />
                  Mở trên iPhone (iOS) / Android (Quét mã QR)
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FolderOpen className="h-5 w-5 text-slate-600" />
                  <h2 className="text-base font-bold text-slate-900 sm:text-lg">
                    Tài liệu của tôi ({filteredDocs.length})
                  </h2>
                </div>
                <span className="hidden text-xs text-slate-500 sm:inline">
                  Mẹo: Kéo thả file ảnh bất kỳ vào màn hình để quét nhanh
                </span>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {filteredDocs.map((doc) => {
                  const cover = doc.pages[0];
                  return (
                    <div
                      key={doc.id}
                      onClick={() => setActiveDocId(doc.id)}
                      className="group flex cursor-pointer overflow-hidden rounded-2xl border border-slate-200 bg-white p-3 shadow-sm transition hover:border-blue-300 hover:shadow-md"
                    >
                      <div className="h-28 w-21 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                        {cover ? (
                          <img
                            src={cover.processedDataUrl}
                            alt={doc.title}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-slate-400">
                            <FileText className="h-6 w-6" />
                          </div>
                        )}
                      </div>

                      <div className="ml-3 flex min-w-0 flex-1 flex-col justify-between">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="line-clamp-2 text-sm font-bold text-slate-900 group-hover:text-blue-700">
                              {doc.title}
                            </h3>
                            <button
                              type="button"
                              onClick={(e) => handleDeleteDocument(e, doc.id)}
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                              aria-label="Xóa tài liệu"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                              {doc.pages.length} trang
                            </span>
                            {cover && (
                              <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                                {cover.paperInfo.sizeId === 'auto'
                                  ? 'Tự do'
                                  : cover.paperInfo.sizeId}
                              </span>
                            )}
                            {doc.sourceDevice === 'Android' && (
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                                Từ Android
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="text-[11px] text-slate-400">
                          {new Date(doc.updatedAt).toLocaleString('vi-VN')}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </main>
      )}

      {/* Mobile Bottom Floating Bar for Android */}
      {!activeDoc && pipelineStep === 'none' && (
        <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 px-4 py-2.5 backdrop-blur-md md:hidden safe-pb">
          <div className="mx-auto flex max-w-md items-center justify-around gap-2">
            <button
              type="button"
              onClick={triggerPickImages}
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 active:scale-95 cursor-pointer"
            >
              <FilePlus2 className="h-4 w-4 text-blue-600" />
              <span>Chọn ảnh</span>
            </button>

            <button
              type="button"
              onClick={triggerCameraCapture}
              className="flex min-h-12 flex-[1.4] items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-md active:scale-95 cursor-pointer"
            >
              <Camera className="h-5 w-5" />
              <span>Chụp Camera</span>
            </button>

            <button
              type="button"
              onClick={() => setLiveCamOpen(true)}
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-bold text-emerald-700 active:scale-95 cursor-pointer"
            >
              <ScanLine className="h-4 w-4" />
              <span>Auto-Scan</span>
            </button>
          </div>
        </div>
      )}

      {/* Drag & Drop Overlay */}
      {isDragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-blue-600/20 backdrop-blur-xs">
          <div className="rounded-3xl border-2 border-dashed border-blue-600 bg-white px-8 py-6 text-center shadow-2xl">
            <UploadCloud className="mx-auto h-10 w-10 text-blue-600" />
            <p className="mt-2 text-base font-bold text-slate-900">
              Thả ảnh tài liệu vào đây để quét ngay
            </p>
          </div>
        </div>
      )}

      {/* Step 1: Crop & Paper Size Recognition */}
      {pipelineStep === 'crop' && (
        <CropAndSizeStep
          drafts={drafts}
          activeIdx={draftIdx}
          onChangeActiveIdx={setDraftIdx}
          onUpdateDraft={handleUpdateDraft}
          onCancel={() => {
            setPipelineStep('none');
            setDrafts([]);
          }}
          onNext={() => setPipelineStep('enhance')}
        />
      )}

      {/* Step 2: Perspective Warp + Filters */}
      {pipelineStep === 'enhance' && (
        <EnhanceStep
          drafts={drafts}
          activeIdx={draftIdx}
          onChangeActiveIdx={setDraftIdx}
          onUpdateDraft={handleUpdateDraft}
          onBackToCrop={() => setPipelineStep('crop')}
          onConfirmSave={handleConfirmSave}
        />
      )}

      {/* Live Auto-Scan Camera */}
      <CameraScannerModal
        isOpen={liveCamOpen}
        onClose={() => setLiveCamOpen(false)}
        onFinishBatch={async (items) => {
          setLiveCamOpen(false);
          const target = activeDocId
            ? { mode: 'append_doc' as const, docId: activeDocId }
            : { mode: 'new_doc' as const };
          await startPipelineFromDataUrls(
            items.map((it) => it.dataUrl),
            target,
            items.map((it) => ({ corners: it.corners, confidence: it.confidence }))
          );
        }}
        onFallbackNativeCamera={triggerCameraCapture}
      />

      {/* Android QR Connect Modal */}
      <AndroidConnectModal
        isOpen={androidModalOpen}
        onClose={() => setAndroidModalOpen(false)}
        networkInfo={networkInfo}
        onPcSyncUpdated={() => {
          refreshDocuments();
          fetchNetworkInfo().then((info) => {
            if (info) {
              setNetworkInfo(info);
              setServerOnline(true);
            }
          });
        }}
      />

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-xl sm:bottom-6 sm:text-sm">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
