import React from 'react';
import {
  Camera,
  FilePlus2,
  ScanLine,
  Search,
  Smartphone,
  Sparkles,
  Wifi,
} from 'lucide-react';

interface HeaderProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onOpenAndroidModal: () => void;
  onLoadDemo: () => void;
  onTriggerNativeCamera: () => void;
  onTriggerUpload: () => void;
  onOpenLiveCamera: () => void;
  serverOnline: boolean;
  showActions: boolean;
}

export const Header: React.FC<HeaderProps> = ({
  searchQuery,
  onSearchChange,
  onOpenAndroidModal,
  onLoadDemo,
  onTriggerNativeCamera,
  onTriggerUpload,
  onOpenLiveCamera,
  serverOnline,
  showActions,
}) => {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md safe-pt">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-white shadow-sm">
            <ScanLine className="h-5 w-5 text-emerald-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold tracking-tight text-slate-900 sm:text-lg">
                SmartScan Pro
              </h1>
              <span className="hidden rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 sm:inline-block">
                Tự nhận diện khổ giấy
              </span>
            </div>
            <p className="hidden text-xs text-slate-500 sm:block">
              Quét tài liệu đa trang • Căn chỉnh 4 góc • Xuất PDF chuẩn A4/CCCD & OCR
            </p>
          </div>
        </div>

        {showActions && (
          <div className="hidden flex-1 max-w-xs mx-4 md:block">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Tìm tài liệu, chữ OCR..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-800 outline-none transition focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenAndroidModal}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 active:scale-[0.98] sm:text-sm cursor-pointer"
            title="Mở trên iPhone (iOS) / Android"
          >
            <Smartphone className="h-4 w-4 text-blue-600" />
            <span className="hidden sm:inline">iOS / Android</span>
            <span className="sm:hidden">Điện thoại</span>
            <span
              className={`h-2 w-2 rounded-full ${
                serverOnline ? 'bg-emerald-500' : 'bg-slate-300'
              }`}
              title={serverOnline ? 'Đồng bộ LAN đang bật' : 'Chế độ độc lập trên thiết bị'}
            />
          </button>

          {showActions && (
            <>
              <button
                type="button"
                onClick={onLoadDemo}
                className="hidden min-h-11 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 sm:inline-flex cursor-pointer"
              >
                <Sparkles className="h-4 w-4" />
                <span>Thử ảnh mẫu A4</span>
              </button>

              <button
                type="button"
                onClick={onTriggerUpload}
                className="hidden min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 md:inline-flex cursor-pointer"
              >
                <FilePlus2 className="h-4 w-4 text-slate-600" />
                <span>Chọn ảnh</span>
              </button>

              <button
                type="button"
                onClick={onOpenLiveCamera}
                className="hidden min-h-11 items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 md:inline-flex cursor-pointer"
              >
                <Camera className="h-4 w-4" />
                <span>Quét Camera</span>
              </button>

              <button
                type="button"
                onClick={onTriggerNativeCamera}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700 md:hidden cursor-pointer"
              >
                <Camera className="h-4 w-4" />
                <span>Chụp</span>
              </button>
            </>
          )}
        </div>
      </div>

      {showActions && (
        <div className="border-t border-slate-100 px-4 py-2 md:hidden flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Tìm kiếm tài liệu..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
            />
          </div>
          <button
            type="button"
            onClick={onLoadDemo}
            className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-700 cursor-pointer"
          >
            <Wifi className="h-3.5 w-3.5 hidden" />
            <Sparkles className="h-3.5 w-3.5" />
            <span>Mẫu A4</span>
          </button>
        </div>
      )}
    </header>
  );
};
