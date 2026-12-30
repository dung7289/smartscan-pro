import type { ScanDocument } from '../types/scanner';
import { isNativeApp } from './nativeBridge';

const DB_NAME = 'smartscan_pro_db';
const STORE_NAME = 'documents';
const DB_VERSION = 1;
const PC_URL_KEY = 'smartscan_pc_server_url';

export function isStaticCloudHost(): boolean {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname.toLowerCase();
  return (
    h.endsWith('github.io') ||
    h.endsWith('pages.dev') ||
    h.endsWith('vercel.app') ||
    h.endsWith('netlify.app')
  );
}

export function getPcServerUrl(): string {
  if (!isNativeApp() && !isStaticCloudHost()) return '';
  return (localStorage.getItem(PC_URL_KEY) || '').trim().replace(/\/+$/, '');
}

export function setPcServerUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) {
    localStorage.removeItem(PC_URL_KEY);
  } else {
    localStorage.setItem(PC_URL_KEY, clean);
  }
}

function apiPath(path: string): string {
  const base = getPcServerUrl();
  if ((isNativeApp() || isStaticCloudHost()) && !base) {
    throw new Error('NO_PC_URL');
  }
  return `${base}${path}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllLocalDocuments(): Promise<ScanDocument[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      const docs = (req.result as ScanDocument[]).sort(
        (a, b) => b.updatedAt - a.updatedAt
      );
      resolve(docs);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocalDocument(doc: ScanDocument): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(doc);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteLocalDocument(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface NetworkInfoResponse {
  httpPort: number;
  httpsPort: number;
  lanUrls: {
    name: string;
    ip: string;
    httpUrl: string;
    httpsUrl: string;
  }[];
  exportDir: string;
  apkAvailable?: boolean;
  apkSizeMb?: string;
}

export async function fetchNetworkInfo(): Promise<NetworkInfoResponse | null> {
  try {
    const res = await fetch(apiPath('/api/network-info'));
    if (!res.ok) return null;
    return (await res.json()) as NetworkInfoResponse;
  } catch {
    return null;
  }
}

export async function syncFetchDocuments(): Promise<ScanDocument[] | null> {
  try {
    const res = await fetch(apiPath('/api/documents'));
    if (!res.ok) return null;
    const docs = (await res.json()) as ScanDocument[];
    for (const d of docs) {
      await saveLocalDocument(d);
    }
    return docs.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return null;
  }
}

export async function syncPushDocument(doc: ScanDocument): Promise<boolean> {
  await saveLocalDocument(doc);
  try {
    const res = await fetch(apiPath('/api/documents'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(doc),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function syncDeleteDocument(id: string): Promise<boolean> {
  await deleteLocalDocument(id);
  try {
    const res = await fetch(apiPath(`/api/documents/${encodeURIComponent(id)}`), {
      method: 'DELETE',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function savePdfToServerExports(
  filename: string,
  blob: Blob
): Promise<{ savedPath: string } | null> {
  try {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    const res = await fetch(apiPath('/api/export-pdf'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, base64 }),
    });
    if (!res.ok) return null;
    return (await res.json()) as { savedPath: string };
  } catch {
    return null;
  }
}

export function subscribeToSyncEvents(onUpdate: () => void): () => void {
  let es: EventSource | null = null;
  try {
    es = new EventSource(apiPath('/api/events'));
    es.onmessage = (ev) => {
      if (ev.data === 'sync') {
        onUpdate();
      }
    };
  } catch {
    // Ignore when running offline or on static cloud host without backend
  }
  return () => {
    if (es) es.close();
  };
}
