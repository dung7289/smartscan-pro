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

const TOMBS_KEY = 'smartscan_deleted_docs';
/** Máy chủ dùng mã này để không báo ngược lại thay đổi do chính thiết bị này gửi lên. */
const CLIENT_ID = Math.random().toString(36).slice(2, 12);

type DeletedMap = Record<string, number>;

function readTombs(): DeletedMap {
  try {
    return JSON.parse(localStorage.getItem(TOMBS_KEY) || '{}') as DeletedMap;
  } catch {
    return {};
  }
}

function setTomb(id: string, at: number | null): void {
  const tombs = readTombs();
  if (at === null) delete tombs[id];
  else tombs[id] = at;
  localStorage.setItem(TOMBS_KEY, JSON.stringify(tombs));
}

/** Ghi bản tải về, trừ khi người dùng vừa sửa hoặc xóa tài liệu đó trong lúc tải. */
async function saveIfNewer(doc: ScanDocument): Promise<boolean> {
  if ((readTombs()[doc.id] ?? -1) >= doc.updatedAt) return false;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    let saved = false;
    const req = store.get(doc.id);
    req.onsuccess = () => {
      const mine = req.result as ScanDocument | undefined;
      if (!mine || mine.updatedAt < doc.updatedAt) {
        saved = true;
        store.put(doc);
      }
    };
    tx.oncomplete = () => resolve(saved);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function pushToServer(doc: ScanDocument): Promise<boolean> {
  const res = await fetch(apiPath(`/api/documents?client=${CLIENT_ID}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  });
  return res.ok;
}

async function deleteOnServer(id: string, at: number): Promise<boolean> {
  const res = await fetch(
    apiPath(`/api/documents/${encodeURIComponent(id)}?client=${CLIENT_ID}&at=${at}`),
    { method: 'DELETE' }
  );
  // 409: có bản mới hơn lệnh xóa, máy chủ giữ lại bản đó
  return res.ok || res.status === 409;
}

interface RemoteState {
  index: Map<string, number>;
  deleted: DeletedMap;
  load: (id: string) => Promise<ScanDocument | null>;
}

async function fetchRemoteState(): Promise<RemoteState | null> {
  const res = await fetch(apiPath('/api/documents/index'), { cache: 'no-store' });
  if (res.ok && (res.headers.get('content-type') || '').includes('json')) {
    const body = (await res.json()) as {
      docs: { id: string; updatedAt: number }[];
      deleted: DeletedMap;
    };
    return {
      index: new Map(body.docs.map((d) => [d.id, d.updatedAt])),
      deleted: body.deleted,
      load: async (id) => {
        const r = await fetch(apiPath(`/api/documents/${encodeURIComponent(id)}`), {
          cache: 'no-store',
        });
        return r.ok ? ((await r.json()) as ScanDocument) : null;
      },
    };
  }
  // Máy chủ bản cũ: chỉ có đường dẫn trả về toàn bộ tài liệu
  const full = await fetch(apiPath('/api/documents'), { cache: 'no-store' });
  if (!full.ok || !(full.headers.get('content-type') || '').includes('json')) return null;
  const docs = new Map(((await full.json()) as ScanDocument[]).map((d) => [d.id, d]));
  return {
    index: new Map([...docs].map(([id, d]) => [id, d.updatedAt])),
    deleted: {},
    load: async (id) => docs.get(id) ?? null,
  };
}

export interface SyncResult {
  changed: ScanDocument[];
  removed: { id: string; at: number }[];
}

async function runSync(): Promise<SyncResult | null> {
  const result: SyncResult = { changed: [], removed: [] };
  try {
    const remote = await fetchRemoteState();
    if (!remote) return null;

    for (const [id, at] of Object.entries(readTombs())) {
      const theirs = remote.index.get(id);
      if (theirs !== undefined && theirs <= at) {
        if (await deleteOnServer(id, at)) remote.index.delete(id);
        else continue;
      }
      setTomb(id, null);
    }

    const local = new Map((await getAllLocalDocuments()).map((d) => [d.id, d]));

    for (const [id, updatedAt] of remote.index) {
      const mine = local.get(id);
      if (mine && mine.updatedAt >= updatedAt) continue;
      const doc = await remote.load(id);
      if (doc && (await saveIfNewer(doc))) result.changed.push(doc);
    }

    for (const doc of local.values()) {
      const deletedAt = remote.deleted[doc.id] ?? -1;
      if (deletedAt >= doc.updatedAt) {
        await deleteLocalDocument(doc.id);
        result.removed.push({ id: doc.id, at: deletedAt });
      } else if (
        (remote.index.get(doc.id) ?? -1) < doc.updatedAt &&
        readTombs()[doc.id] === undefined
      ) {
        await pushToServer(doc);
      }
    }
    return result;
  } catch {
    // Mất mạng giữa chừng: phần đã tải về vẫn dùng được
    return result.changed.length + result.removed.length > 0 ? result : null;
  }
}

let running: Promise<SyncResult | null> | null = null;
let queued: Promise<SyncResult | null> | null = null;

/** Đồng bộ hai chiều: tải bản mới hơn, gửi bản chưa có trên máy chủ, áp dụng lệnh xóa. */
export function syncNow(): Promise<SyncResult | null> {
  if (!running) {
    running = runSync().finally(() => {
      running = null;
    });
    return running;
  }
  queued ??= running.then(() => {
    queued = null;
    return syncNow();
  });
  return queued;
}

/** Ném lỗi nếu không lưu được trên thiết bị; trả về false nếu chỉ chưa gửi được lên máy chủ. */
export async function syncPushDocument(doc: ScanDocument): Promise<boolean> {
  await saveLocalDocument(doc);
  try {
    return await pushToServer(doc);
  } catch {
    return false;
  }
}

export async function syncDeleteDocument(doc: ScanDocument): Promise<boolean> {
  const at = Math.max(Date.now(), doc.updatedAt);
  setTomb(doc.id, at);
  await deleteLocalDocument(doc.id);
  try {
    const ok = await deleteOnServer(doc.id, at);
    if (ok) setTomb(doc.id, null);
    return ok;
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
    es = new EventSource(apiPath(`/api/events?client=${CLIENT_ID}`));
    es.onmessage = (ev) => {
      // 'connected' cũng đến khi nối lại sau lúc mất mạng
      if (ev.data === 'sync' || ev.data === 'connected') {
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
