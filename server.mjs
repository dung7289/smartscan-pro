import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import selfsigned from 'selfsigned';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HTTP_PORT = Number(process.env.PORT || 5175);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 5176);

const DATA_DIR = process.env.SMARTSCAN_DATA_DIR || path.join(__dirname, 'scanned_docs');
const DOCS_DIR = path.join(DATA_DIR, 'documents');
const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
const CERTS_DIR = path.join(DATA_DIR, '.certs');
const DIST_DIR = path.join(__dirname, 'dist');
const DELETED_PATH = path.join(DATA_DIR, 'deleted.json');

for (const dir of [DATA_DIR, DOCS_DIR, EXPORTS_DIR, CERTS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

function getLanUrls() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(interfaces)) {
    if (!list) continue;
    const lower = name.toLowerCase();
    // Skip virtual & VPN adapters when prioritizing real Wi-Fi / LAN
    const isVirtual =
      lower.includes('wsl') ||
      lower.includes('hyper-v') ||
      lower.includes('vethernet') ||
      lower.includes('virtualbox') ||
      lower.includes('vmware') ||
      lower.includes('loopback') ||
      lower.includes('vpn') ||
      lower.includes('wireguard') ||
      lower.includes('tailscale') ||
      lower.includes('zerotier') ||
      lower.includes('tap-') ||
      lower.includes('tun');

    for (const iface of list) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      if (iface.address.startsWith('169.254.')) continue;

      const isWifi = lower.includes('wi-fi') || lower.includes('wlan') || lower.includes('wireless');
      const priority = isVirtual ? 3 : isWifi ? 0 : 1;

      candidates.push({
        name,
        ip: iface.address,
        priority,
        httpUrl: `http://${iface.address}:${HTTP_PORT}`,
        httpsUrl: `https://${iface.address}:${HTTPS_PORT}`,
      });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.map(({ name, ip, httpUrl, httpsUrl }) => ({
    name,
    ip,
    httpUrl,
    httpsUrl,
  }));
}

async function ensureCerts(lanIps) {
  const keyPath = path.join(CERTS_DIR, 'server.key');
  const certPath = path.join(CERTS_DIR, 'server.crt');
  const metaPath = path.join(CERTS_DIR, 'ips.json');

  const sortedIps = [...lanIps].sort().join(',');
  let existingIps = '';
  if (fs.existsSync(metaPath)) {
    try {
      existingIps = fs.readFileSync(metaPath, 'utf8');
    } catch {
      existingIps = '';
    }
  }

  if (
    fs.existsSync(keyPath) &&
    fs.existsSync(certPath) &&
    existingIps === sortedIps
  ) {
    return {
      key: fs.readFileSync(keyPath, 'utf8'),
      cert: fs.readFileSync(certPath, 'utf8'),
    };
  }

  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    ...lanIps.map((ip) => ({ type: 7, ip })),
  ];

  const attrs = [{ name: 'commonName', value: 'SmartScan Pro Local LAN' }];
  const pems = await selfsigned.generate(attrs, {
    days: 3650,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      {
        name: 'subjectAltName',
        altNames,
      },
    ],
  });

  fs.writeFileSync(keyPath, pems.private, 'utf8');
  fs.writeFileSync(certPath, pems.cert, 'utf8');
  fs.writeFileSync(metaPath, sortedIps, 'utf8');
  return { key: pems.private, cert: pems.cert };
}

const app = express();

// Trang web được phép gọi máy chủ này ngoài chính nó: ứng dụng Android và bản web trên GitHub Pages.
// Thêm trang khác bằng biến môi trường SMARTSCAN_ALLOWED_ORIGINS (ngăn cách bằng dấu phẩy).
const ALLOWED_ORIGINS = new Set([
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
  'https://dung7289.github.io',
  ...(process.env.SMARTSCAN_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
]);
const EXTRA_HOSTS = new Set(
  (process.env.SMARTSCAN_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
);

function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Chỉ nhận tên máy nội bộ, để một tên miền lạ trỏ về máy này không đọc được tài liệu. */
function isLocalHost(hostname) {
  return (
    hostname === 'localhost' ||
    /^\d+\.\d+\.\d+\.\d+$/.test(hostname) ||
    hostname.startsWith('[') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.ts.net') ||
    hostname === os.hostname().toLowerCase() ||
    EXTRA_HOSTS.has(hostname)
  );
}

function isAllowedOrigin(origin, hostHeader) {
  if (ALLOWED_ORIGINS.has(origin)) return true;
  const name = hostnameOf(origin);
  if (!name) return false;
  // Cùng máy, kể cả cổng khác (chạy thử bằng Vite)
  return (
    name === 'localhost' ||
    name === hostnameOf(`http://${hostHeader}`) ||
    Object.values(os.networkInterfaces()).some((l) => l?.some((i) => i.address === name))
  );
}

app.use((req, res, next) => {
  if (!isLocalHost(hostnameOf(`http://${req.headers.host}`))) {
    res.status(403).json({ error: 'Host not allowed' });
    return;
  }
  const origin = req.headers.origin;
  if (origin) {
    if (isAllowedOrigin(origin, req.headers.host)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.headers['access-control-request-private-network']) {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
    } else if (req.path.startsWith('/api')) {
      res.status(403).json({ error: 'Origin not allowed' });
      return;
    }
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});
app.use(express.json({ limit: '400mb' }));

// SSE clients for instant PC <-> Android synchronization
const sseClients = new Map(); // res -> mã thiết bị
function broadcastSync(sender) {
  for (const [res, client] of sseClients) {
    if (sender && client === sender) continue;
    try {
      res.write('data: sync\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}
// Giữ kết nối sống và phát hiện thiết bị đã ngắt
setInterval(() => {
  for (const res of sseClients.keys()) res.write(': ping\n\n');
}, 25_000).unref();

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write('data: connected\n\n');
  sseClients.set(res, String(req.query.client || ''));
  req.on('close', () => {
    sseClients.delete(res);
  });
});

const APK_PATH = path.join(__dirname, 'SmartScan-Pro.apk');

app.get('/api/apk-status', (_req, res) => {
  if (!fs.existsSync(APK_PATH)) {
    res.json({ available: false });
    return;
  }
  const stat = fs.statSync(APK_PATH);
  res.json({
    available: true,
    sizeBytes: stat.size,
    sizeMb: (stat.size / (1024 * 1024)).toFixed(2),
    downloadPath: '/download/SmartScan-Pro.apk',
  });
});

app.get('/download/SmartScan-Pro.apk', (_req, res) => {
  if (!fs.existsSync(APK_PATH)) {
    res.status(404).send('Chưa tạo file SmartScan-Pro.apk.');
    return;
  }
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', 'attachment; filename="SmartScan-Pro.apk"');
  res.sendFile(APK_PATH);
});

app.get('/api/network-info', (_req, res) => {
  const apkAvailable = fs.existsSync(APK_PATH);
  const apkSizeMb = apkAvailable
    ? (fs.statSync(APK_PATH).size / (1024 * 1024)).toFixed(2)
    : undefined;
  res.json({
    httpPort: HTTP_PORT,
    httpsPort: HTTPS_PORT,
    lanUrls: getLanUrls(),
    exportDir: EXPORTS_DIR,
    apkAvailable,
    apkSizeMb,
  });
});

const safeDocId = (id) => String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
const docPath = (safeId) => path.join(DOCS_DIR, `${safeId}.json`);

/** Ghi ra tệp tạm rồi đổi tên: mất điện giữa chừng không làm hỏng tài liệu cũ. */
function writeAtomic(filePath, text) {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, filePath);
}

/** id -> thời điểm xóa, để thiết bị khác không vô tình gửi lại tài liệu đã xóa. */
let deletedDocs = {};
try {
  deletedDocs = JSON.parse(fs.readFileSync(DELETED_PATH, 'utf8'));
} catch {
  deletedDocs = {};
}
function saveDeleted() {
  writeAtomic(DELETED_PATH, JSON.stringify(deletedDocs));
}

function readDoc(safeId) {
  try {
    return JSON.parse(fs.readFileSync(docPath(safeId), 'utf8'));
  } catch {
    return null;
  }
}

const metaCache = new Map(); // tên tệp -> { key, id, updatedAt }
function docMeta(file) {
  let stat;
  try {
    stat = fs.statSync(path.join(DOCS_DIR, file));
  } catch {
    return null;
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  const hit = metaCache.get(file);
  if (hit?.key === key) return hit;
  const doc = readDoc(file.slice(0, -5));
  if (!doc?.id) return null; // tệp hỏng
  const meta = { key, id: doc.id, updatedAt: doc.updatedAt || 0 };
  metaCache.set(file, meta);
  return meta;
}

const listDocFiles = () => fs.readdirSync(DOCS_DIR).filter((f) => f.endsWith('.json'));

app.get('/api/documents', (_req, res) => {
  try {
    const docs = listDocFiles()
      .map((f) => readDoc(f.slice(0, -5)))
      .filter(Boolean);
    docs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    res.json(docs);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.get('/api/documents/index', (_req, res) => {
  try {
    const docs = listDocFiles()
      .map(docMeta)
      .filter(Boolean)
      .map(({ id, updatedAt }) => ({ id, updatedAt }));
    res.json({ docs, deleted: deletedDocs });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.get('/api/documents/:id', (req, res) => {
  const filePath = docPath(safeDocId(req.params.id));
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.type('json').send(fs.readFileSync(filePath));
});

app.post('/api/documents', (req, res) => {
  try {
    const doc = req.body;
    const safeId = safeDocId(doc?.id);
    if (!safeId || typeof doc.id !== 'string' || !Array.isArray(doc.pages)) {
      res.status(400).json({ error: 'Invalid document payload' });
      return;
    }
    const updatedAt = doc.updatedAt || 0;
    if (deletedDocs[doc.id] >= updatedAt) {
      res.status(410).json({ error: 'Document was deleted' });
      return;
    }
    const existing = fs.existsSync(docPath(safeId)) ? docMeta(`${safeId}.json`) : null;
    if (existing && existing.updatedAt > updatedAt) {
      res.status(409).json({ error: 'A newer version exists' });
      return;
    }
    writeAtomic(docPath(safeId), JSON.stringify(doc));
    if (deletedDocs[doc.id] !== undefined) {
      delete deletedDocs[doc.id];
      saveDeleted();
    }
    broadcastSync(req.query.client);
    res.json({ ok: true, id: safeId });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.delete('/api/documents/:id', (req, res) => {
  try {
    const id = String(req.params.id || '');
    const safeId = safeDocId(id);
    const filePath = docPath(safeId);
    const at = Number(req.query.at) || Date.now();
    if (fs.existsSync(filePath)) {
      const meta = docMeta(`${safeId}.json`);
      if (meta && meta.updatedAt > at) {
        res.status(409).json({ error: 'A newer version exists' });
        return;
      }
      fs.unlinkSync(filePath);
      metaCache.delete(`${safeId}.json`);
    }
    deletedDocs[id] = Math.max(at, deletedDocs[id] || 0);
    saveDeleted();
    broadcastSync(req.query.client);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.post('/api/export-pdf', (req, res) => {
  try {
    const { filename, base64 } = req.body || {};
    if (!filename || !base64) {
      res.status(400).json({ error: 'Missing filename or base64 data' });
      return;
    }
    const safeName = path
      .basename(String(filename))
      .replace(/[<>:"/\\|?*]+/g, '_');
    const finalName = safeName.toLowerCase().endsWith('.pdf')
      ? safeName
      : `${safeName}.pdf`;
    const outPath = path.join(EXPORTS_DIR, finalName);
    fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
    res.json({ ok: true, savedPath: outPath });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// Serve built production frontend
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.send(
      '<h2>SmartScan Pro API Server đang chạy</h2><p>Chạy <code>npm.cmd run build</code> để tạo giao diện web.</p>'
    );
  });
}

async function startServers() {
  const lanUrls = getLanUrls();
  const lanIps = lanUrls.map((u) => u.ip);

  const httpServer = http.createServer(app);
  httpServer.listen(HTTP_PORT, '0.0.0.0', () => {
    console.log('\n======================================================');
    console.log('  SMARTSCAN PRO - MAY QUET TAI LIEU & DONG BO ANDROID');
    console.log('======================================================');
    console.log(`  [PC]      http://localhost:${HTTP_PORT}`);
    if (lanUrls.length > 0) {
      for (const u of lanUrls) {
        console.log(`  [Android] ${u.httpUrl}  (${u.name} - Khuyen dung)`);
      }
    } else {
      console.log('  [Android] Chua phat hien mang Wi-Fi/LAN');
    }
  });

  try {
    const creds = await ensureCerts(lanIps);
    const httpsServer = https.createServer(creds, app);
    httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
      if (lanUrls.length > 0) {
        console.log(`  [HTTPS]   ${lanUrls[0].httpsUrl}  (Live Auto-Scan & PWA)`);
      }
      console.log(`  [Thu muc PDF] ${EXPORTS_DIR}`);
      console.log('======================================================\n');
    });
  } catch (err) {
    console.warn('[HTTPS] Khong the khoi tao HTTPS tu ky:', err);
  }
}

startServers();
