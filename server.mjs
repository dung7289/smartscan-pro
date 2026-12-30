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

const DATA_DIR = path.join(__dirname, 'scanned_docs');
const DOCS_DIR = path.join(DATA_DIR, 'documents');
const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
const CERTS_DIR = path.join(DATA_DIR, '.certs');
const DIST_DIR = path.join(__dirname, 'dist');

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
app.use(express.json({ limit: '120mb' }));

// Allow Android APK (https://localhost) to sync with PC LAN server over Wi-Fi
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

// SSE clients for instant PC <-> Android synchronization
const sseClients = new Set();
function broadcastSync() {
  for (const res of sseClients) {
    try {
      res.write('data: sync\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write('data: connected\n\n');
  sseClients.add(res);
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

app.get('/api/documents', (_req, res) => {
  try {
    const files = fs
      .readdirSync(DOCS_DIR)
      .filter((f) => f.endsWith('.json'));
    const docs = [];
    for (const f of files) {
      try {
        const raw = fs.readFileSync(path.join(DOCS_DIR, f), 'utf8');
        docs.push(JSON.parse(raw));
      } catch {
        // skip corrupted file
      }
    }
    docs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    res.json(docs);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.post('/api/documents', (req, res) => {
  try {
    const doc = req.body;
    if (!doc || typeof doc.id !== 'string' || !doc.id.trim()) {
      res.status(400).json({ error: 'Invalid document payload' });
      return;
    }
    const safeId = doc.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const filePath = path.join(DOCS_DIR, `${safeId}.json`);
    fs.writeFileSync(filePath, JSON.stringify(doc), 'utf8');
    broadcastSync();
    res.json({ ok: true, id: safeId });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.delete('/api/documents/:id', (req, res) => {
  try {
    const safeId = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const filePath = path.join(DOCS_DIR, `${safeId}.json`);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    broadcastSync();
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
