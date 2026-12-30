import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  PackageCheck,
  ShieldAlert,
  Smartphone,
  Wifi,
  X,
} from 'lucide-react';
import { isNativeApp } from '../lib/nativeBridge';
import {
  getPcServerUrl,
  isStaticCloudHost,
  type NetworkInfoResponse,
  setPcServerUrl,
} from '../lib/storageSync';

const ONLINE_WEB_URL = 'https://dung7289.github.io/smartscan-pro/';
const RELEASE_APK_URL =
  'https://github.com/dung7289/smartscan-pro/releases/latest/download/SmartScan-Pro.apk';

interface AndroidConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
  networkInfo: NetworkInfoResponse | null;
  onPcSyncUpdated?: () => void;
}

export const AndroidConnectModal: React.FC<AndroidConnectModalProps> = ({
  isOpen,
  onClose,
  networkInfo,
  onPcSyncUpdated,
}) => {
  const native = isNativeApp();
  const isCloud = isStaticCloudHost();

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [protocolTab, setProtocolTab] = useState<'online' | 'apk' | 'http' | 'https'>(
    isCloud ? 'online' : 'apk'
  );
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [pcUrlInput, setPcUrlInput] = useState(() => getPcServerUrl());
  const [savedPcMsg, setSavedPcMsg] = useState(false);

  const lanUrls = networkInfo?.lanUrls ?? [];
  const activeEntry = lanUrls[selectedIdx] ?? lanUrls[0];
  const baseHttpUrl = activeEntry ? activeEntry.httpUrl : window.location.origin;

  const currentCloudUrl = isCloud
    ? window.location.origin + window.location.pathname
    : ONLINE_WEB_URL;

  const activeUrl =
    protocolTab === 'online'
      ? currentCloudUrl
      : protocolTab === 'apk'
        ? isCloud
          ? RELEASE_APK_URL
          : `${baseHttpUrl}/download/SmartScan-Pro.apk`
        : protocolTab === 'http'
          ? baseHttpUrl
          : activeEntry
            ? activeEntry.httpsUrl
            : window.location.origin;

  useEffect(() => {
    if (!isOpen || native) return;
    QRCode.toDataURL(activeUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [isOpen, activeUrl, native]);

  if (!isOpen) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleSavePcUrl = () => {
    setPcServerUrl(pcUrlInput);
    setSavedPcMsg(true);
    onPcSyncUpdated?.();
    setTimeout(() => setSavedPcMsg(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="relative max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <Smartphone className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                {native
                  ? 'Kết nối Đồng bộ Máy tính (Wi-Fi)'
                  : isCloud
                    ? 'Cài lên iPhone (iOS) & Android'
                    : 'Mở trên iPhone (iOS), Android & Web Online'}
              </h2>
              <p className="text-xs text-slate-500">
                {native
                  ? 'Ứng dụng hoạt động độc lập 100% offline. Tuỳ chọn nhập IP máy tính nếu muốn đồng bộ tài liệu.'
                  : 'Quét mã QR để dùng ngay trên iPhone / Android không cần bật máy tính'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {native ? (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
              <label className="block text-xs font-bold text-slate-700">
                Địa chỉ máy chủ SmartScan Pro trên PC (chung Wi-Fi):
              </label>
              <input
                type="url"
                value={pcUrlInput}
                onChange={(e) => setPcUrlInput(e.target.value)}
                placeholder="Ví dụ: http://192.168.1.194:5175"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-500"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSavePcUrl}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 cursor-pointer"
                >
                  {savedPcMsg ? <Check className="h-4 w-4" /> : <Wifi className="h-4 w-4" />}
                  <span>{savedPcMsg ? 'Đã lưu & Đồng bộ!' : 'Lưu & Đồng bộ với PC'}</span>
                </button>
                {pcUrlInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setPcUrlInput('');
                      setPcServerUrl('');
                      onPcSyncUpdated?.();
                    }}
                    className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Ngắt kết nối
                  </button>
                )}
              </div>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              Nếu để trống, toàn bộ ảnh quét, OCR và PDF vẫn được lưu an toàn ngay trên bộ nhớ điện thoại.
            </p>
          </div>
        ) : (
          <>
            <div className={`mt-4 grid gap-1.5 rounded-xl bg-slate-100 p-1 ${isCloud ? 'grid-cols-2' : 'grid-cols-4'}`}>
              <button
                type="button"
                onClick={() => setProtocolTab('online')}
                className={`min-h-10 rounded-lg px-2 py-2 text-xs font-semibold transition cursor-pointer ${
                  protocolTab === 'online'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {isCloud ? 'iOS & Web Online' : 'Web Online'}
              </button>
              <button
                type="button"
                onClick={() => setProtocolTab('apk')}
                className={`min-h-10 rounded-lg px-2 py-2 text-xs font-semibold transition cursor-pointer ${
                  protocolTab === 'apk'
                    ? 'bg-white text-emerald-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                APK Android
              </button>
              {!isCloud && (
                <>
                  <button
                    type="button"
                    onClick={() => setProtocolTab('http')}
                    className={`min-h-10 rounded-lg px-2 py-2 text-xs font-semibold transition cursor-pointer ${
                      protocolTab === 'http'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    LAN HTTP
                  </button>
                  <button
                    type="button"
                    onClick={() => setProtocolTab('https')}
                    className={`min-h-10 rounded-lg px-2 py-2 text-xs font-semibold transition cursor-pointer ${
                      protocolTab === 'https'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    LAN HTTPS
                  </button>
                </>
              )}
            </div>

            {!isCloud && (protocolTab === 'http' || protocolTab === 'https') && lanUrls.length > 1 && (
              <div className="mt-3">
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  Chọn card mạng Wi-Fi / LAN:
                </label>
                <select
                  value={selectedIdx}
                  onChange={(e) => setSelectedIdx(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 outline-none focus:border-blue-500"
                >
                  {lanUrls.map((u, idx) => (
                    <option key={u.ip} value={idx}>
                      {u.name} — {u.ip}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="mt-4 flex flex-col items-center rounded-2xl border border-slate-200 bg-slate-50 p-4">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="Mã QR mở SmartScan Pro"
                  className="h-52 w-52 rounded-xl border border-slate-200 bg-white p-2 shadow-sm"
                />
              ) : (
                <div className="flex h-52 w-52 items-center justify-center rounded-xl bg-white text-xs text-slate-400">
                  Đang tạo mã QR...
                </div>
              )}

              <div className="mt-3 flex w-full items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                {protocolTab === 'online' ? (
                  <Globe className="h-4 w-4 shrink-0 text-blue-600" />
                ) : (
                  <Wifi className="h-4 w-4 shrink-0 text-emerald-600" />
                )}
                <span className="flex-1 truncate font-mono text-xs font-semibold text-slate-800 sm:text-sm">
                  {activeUrl}
                </span>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-slate-100 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Đã chép</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Chép</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {protocolTab === 'online' ? (
              <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 text-xs text-slate-700 space-y-1.5">
                <p className="font-bold text-blue-900">
                  Dùng trực tiếp Online trên iPhone (iOS), Android & PC — có sẵn HTTPS & Offline:
                </p>
                <p>
                  • <strong>iPhone / iPad (Safari):</strong> Mở link trên bằng <strong>Safari</strong> → bấm nút <strong>Chia sẻ</strong> → chọn <strong>Thêm vào MH chính</strong> để có icon app dùng toàn màn hình (bật được cả Live Auto-Scan Camera!).
                </p>
                <p>
                  • <strong>Android (Chrome):</strong> Mở link → bấm dấu <strong>⋮</strong> → <strong>Cài đặt ứng dụng / Thêm vào MH chính</strong>.
                </p>
                <p className="text-slate-500">
                  * Toàn bộ ảnh quét được xử lý trực tiếp trên máy của bạn, không tải lên máy chủ ngoài.
                </p>
              </div>
            ) : protocolTab === 'apk' ? (
              <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-slate-700 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-emerald-900">
                    <PackageCheck className="h-4 w-4 text-emerald-600" />
                    <span>
                      App Android gốc: SmartScan-Pro.apk{' '}
                      {!isCloud && networkInfo?.apkSizeMb ? `(${networkInfo.apkSizeMb} MB)` : ''}
                    </span>
                  </div>
                  <a
                    href={isCloud ? RELEASE_APK_URL : '/download/SmartScan-Pro.apk'}
                    download="SmartScan-Pro.apk"
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Tải APK</span>
                  </a>
                </div>
                <p>
                  Quét mã QR trên bằng điện thoại Android để tải trực tiếp file{' '}
                  <code>SmartScan-Pro.apk</code>, mở file và chọn{' '}
                  <strong>Cài đặt (Cho phép cài từ nguồn này)</strong>. App chạy độc lập không cần mở máy tính!
                </p>
              </div>
            ) : protocolTab === 'http' ? (
              <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50/70 p-3.5 text-xs text-slate-700 space-y-1.5">
                <p className="font-semibold text-blue-900">
                  Mở nhanh qua Wi-Fi nội bộ (đồng bộ với PC):
                </p>
                <p>
                  Quét mã QR bằng Zalo / Camera Android, mở bằng <strong>Chrome</strong> và bấm <strong>Chụp Camera</strong> để tự đồng bộ về máy tính.
                </p>
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs text-slate-700 space-y-1.5">
                <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                  <ShieldAlert className="h-4 w-4 text-amber-600" />
                  <span>Bật Live Auto-Scan qua LAN HTTPS:</span>
                </div>
                <p>
                  Khi mở <code>https://...</code> nội bộ lần đầu trên Chrome Android, bấm <strong>Nâng cao</strong> → <strong>Tiếp tục truy cập</strong>.
                </p>
              </div>
            )}

            <div className="mt-4 flex items-center justify-between gap-2 text-xs text-slate-500">
              <span>
                {protocolTab === 'online'
                  ? 'Không cần chung Wi-Fi, hoạt động cả trên 4G/5G và Offline.'
                  : 'Đảm bảo PC và điện thoại dùng chung mạng Wi-Fi / LAN.'}
              </span>
              <a
                href={activeUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-1 font-semibold text-blue-600 hover:underline"
              >
                <span>Mở ngay</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
