import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Lõi OCR lấy từ node_modules thay vì CDN, để ứng dụng nhận diện chữ được khi không có mạng
const TESSERACT_FILES = [
  'node_modules/tesseract.js/dist/worker.min.js',
  'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
];
// Từ điển tiếng Việt: có sẵn trong thư mục dự án thì đóng gói luôn, không thì tải khi dùng lần đầu
if (fs.existsSync('vie.traineddata')) TESSERACT_FILES.push('vie.traineddata');

function tesseractAssets(): Plugin {
  return {
    name: 'tesseract-assets',
    configureServer(server) {
      server.middlewares.use('/tesseract', (req, res, next) => {
        const name = path.basename((req.url || '').split('?')[0]);
        const file = TESSERACT_FILES.find((f) => path.basename(f) === name);
        if (!file) return next();
        res.setHeader(
          'Content-Type',
          name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream'
        );
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const f of TESSERACT_FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `tesseract/${path.basename(f)}`,
          source: fs.readFileSync(f),
        });
      }
    },
  };
}

export default defineConfig({
  base: './',
  define: { __VIE_BUNDLED__: JSON.stringify(fs.existsSync('vie.traineddata')) },
  plugins: [react(), tesseractAssets()],
  server: {
    host: '0.0.0.0',
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://localhost:5175',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://localhost:5175',
        changeOrigin: true,
      },
    },
  },
});
