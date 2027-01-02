import { useEffect, useRef } from 'react';

/**
 * Nút Back của Android / trình duyệt đóng lớp giao diện trên cùng thay vì thoát ứng dụng.
 * Chỉ giữ đúng một mục lịch sử phụ chừng nào còn lớp đang mở.
 */
type Layer = { close: () => void };
const layers: Layer[] = [];
let guarded = false;
let skipPops = 0;
let timer = 0;

function reconcile() {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (layers.length > 0 && !guarded) {
      guarded = true;
      window.history.pushState({ smartscanLayer: true }, '');
    } else if (layers.length === 0 && guarded) {
      guarded = false;
      skipPops++;
      window.history.back();
    }
  }, 30);
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    if (skipPops > 0) {
      skipPops--;
      return;
    }
    guarded = false;
    layers[layers.length - 1]?.close();
    reconcile();
  });
}

export function useBackHandler(active: boolean, onBack: () => void): void {
  const cb = useRef(onBack);
  cb.current = onBack;
  useEffect(() => {
    if (!active) return;
    const layer: Layer = { close: () => cb.current() };
    layers.push(layer);
    reconcile();
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      reconcile();
    };
  }, [active]);
}
