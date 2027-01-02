import type { NameRedactionBox, NormalizedBox, PageRotation, Point2D, QuadCorners } from '../types/scanner';
import { applyHomography, computeHomographyDstToSrc, invert3x3 } from './imageCore';

export interface PageGeometry {
  corners: QuadCorners;
  rotation: PageRotation;
}

/** Điểm trên trang đã xoay → điểm trên trang chưa xoay (tọa độ 0..1). */
function unrotate(p: Point2D, r: PageRotation): Point2D {
  if (r === 90) return { x: p.y, y: 1 - p.x };
  if (r === 180) return { x: 1 - p.x, y: 1 - p.y };
  if (r === 270) return { x: 1 - p.y, y: p.x };
  return p;
}

function rotate(p: Point2D, r: PageRotation): Point2D {
  if (r === 90) return { x: 1 - p.y, y: p.x };
  if (r === 180) return { x: 1 - p.x, y: 1 - p.y };
  if (r === 270) return { x: p.y, y: 1 - p.x };
  return p;
}

function remapBox(box: NormalizedBox, from: PageGeometry, toOrig: number[], toNew: number[], rot: PageRotation): NormalizedBox {
  const pts = [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
    { x: box.x, y: box.y + box.h },
  ].map((p) => rotate(applyHomography(toNew, applyHomography(toOrig, unrotate(p, from.rotation))), rot));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * Chuyển các vùng che sang vị trí mới khi trang bị xoay hoặc cắt lại, để thông tin
 * đã che không bao giờ lộ ra. Vùng rơi ra ngoài trang vẫn được giữ (tọa độ ngoài 0..1),
 * phòng khi người dùng mở rộng khung cắt trở lại.
 */
export function remapRedactions(
  redactions: NameRedactionBox[],
  from: PageGeometry,
  to: PageGeometry
): NameRedactionBox[] {
  const same =
    from.rotation === to.rotation &&
    from.corners.every((c, i) => c.x === to.corners[i].x && c.y === to.corners[i].y);
  if (same) return redactions;
  const toOrig = computeHomographyDstToSrc(1, 1, from.corners);
  const toNew = invert3x3(computeHomographyDstToSrc(1, 1, to.corners));
  return redactions.map((r) => ({
    ...r,
    fullBox: remapBox(r.fullBox, from, toOrig, toNew, to.rotation),
    maskBox: remapBox(r.maskBox, from, toOrig, toNew, to.rotation),
  }));
}
