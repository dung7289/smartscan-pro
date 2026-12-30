import { Capacitor } from '@capacitor/core';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function stripDataUrlPrefix(dataUrl: string): string {
  const idx = dataUrl.indexOf(',');
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

export async function ensureCameraPermission(): Promise<boolean> {
  if (!isNativeApp()) return true;
  try {
    const current = await Camera.checkPermissions();
    if (current.camera === 'granted') return true;
    const req = await Camera.requestPermissions({ permissions: ['camera'] });
    return req.camera === 'granted';
  } catch {
    return true;
  }
}

export async function capturePhotoNative(): Promise<string | null> {
  try {
    const photo = await Camera.getPhoto({
      quality: 93,
      allowEditing: false,
      resultType: CameraResultType.DataUrl,
      source: CameraSource.Camera,
      correctOrientation: true,
    });
    return photo.dataUrl || null;
  } catch {
    return null;
  }
}

export async function pickMultipleImagesNative(): Promise<string[]> {
  try {
    const res = await Camera.pickImages({
      quality: 93,
      limit: 20,
    });
    const urls: string[] = [];
    for (const p of res.photos) {
      if (!p.webPath) continue;
      const resp = await fetch(p.webPath);
      const blob = await resp.blob();
      urls.push(await blobToDataUrl(blob));
    }
    return urls;
  } catch {
    return [];
  }
}

export async function saveOrSharePdfNative(
  filename: string,
  blob: Blob,
  mode: 'save' | 'share'
): Promise<string> {
  const safeName = filename.toLowerCase().endsWith('.pdf')
    ? filename
    : `${filename}.pdf`;
  const base64 = await blobToBase64(blob);

  if (mode === 'save') {
    try {
      await Filesystem.writeFile({
        path: `SmartScanPro/${safeName}`,
        data: base64,
        directory: Directory.Documents,
        recursive: true,
      });
      return `Đã lưu vào Documents/SmartScanPro/${safeName}`;
    } catch {
      // Fallback to cache + native share dialog if scoped storage restricts Documents
    }
  }

  const written = await Filesystem.writeFile({
    path: safeName,
    data: base64,
    directory: Directory.Cache,
    recursive: true,
  });

  await Share.share({
    title: safeName,
    url: written.uri,
    dialogTitle: 'Lưu hoặc chia sẻ file PDF',
  });
  return `Đã mở chia sẻ ${safeName}`;
}

export async function saveImagesNative(
  baseName: string,
  dataUrls: string[]
): Promise<string> {
  const uris: string[] = [];
  let savedToDocs = 0;

  for (let i = 0; i < dataUrls.length; i++) {
    const name = `${baseName}_trang_${i + 1}.jpg`;
    const base64 = stripDataUrlPrefix(dataUrls[i]);
    try {
      await Filesystem.writeFile({
        path: `SmartScanPro/${name}`,
        data: base64,
        directory: Directory.Documents,
        recursive: true,
      });
      savedToDocs++;
    } catch {
      const written = await Filesystem.writeFile({
        path: name,
        data: base64,
        directory: Directory.Cache,
        recursive: true,
      });
      uris.push(written.uri);
    }
  }

  if (savedToDocs === dataUrls.length) {
    return `Đã lưu ${savedToDocs} ảnh vào Documents/SmartScanPro`;
  }

  if (uris.length > 0) {
    await Share.share({
      title: `${baseName} (${uris.length} ảnh)`,
      files: uris,
      dialogTitle: 'Lưu hoặc chia sẻ ảnh đã quét',
    });
    return `Đã mở chia sẻ ${uris.length} ảnh`;
  }

  return `Đã lưu ${savedToDocs} ảnh`;
}

export async function saveTextNative(
  filename: string,
  content: string
): Promise<string> {
  const safeName = filename.toLowerCase().endsWith('.txt')
    ? filename
    : `${filename}.txt`;

  try {
    await Filesystem.writeFile({
      path: `SmartScanPro/${safeName}`,
      data: content,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    return `Đã lưu vào Documents/SmartScanPro/${safeName}`;
  } catch {
    const written = await Filesystem.writeFile({
      path: safeName,
      data: content,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    await Share.share({
      title: safeName,
      url: written.uri,
      dialogTitle: 'Lưu hoặc chia sẻ file văn bản OCR',
    });
    return `Đã mở chia sẻ ${safeName}`;
  }
}
