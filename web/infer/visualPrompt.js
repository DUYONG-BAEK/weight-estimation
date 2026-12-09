// [L1] 시각 프롬프트: 측정한 3D 상자를 사진에 그리고, 대상 주변만 잘라 치수를 적어 VLM에 보냅니다.
import { mulVec4 } from '../measure/vec.js';

const EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];

function project(point, projMatrix, viewInv, width, height) {
  const clip = mulVec4(projMatrix, mulVec4(viewInv, [point[0], point[1], point[2], 1]));
  if (clip[3] <= 1e-6) return null; // 카메라 뒤쪽
  const x = clip[0] / clip[3];
  const y = clip[1] / clip[3];
  return [(x * 0.5 + 0.5) * width, (1 - (y * 0.5 + 0.5)) * height];
}

export function formatDims(dimsCm) {
  return dimsCm.map((d) => d.toFixed(1)).join(' × ') + ' cm';
}

/**
 * @param capture {imageData, projMatrix, viewInv} 또는 {imageData, project(point) → [x, y]} (상자를 못 그리면 행렬·함수 없음)
 * @param corners 측정 상자의 월드 좌표 꼭짓점 8개 (아래 4개, 위 4개)
 */
export function makeVisualPrompt(capture, corners, dimsCm, { maxSide = 768, quality = 0.85 } = {}) {
  const { imageData, projMatrix, viewInv } = capture;
  const W = imageData.width;
  const H = imageData.height;
  const full = document.createElement('canvas');
  full.width = W;
  full.height = H;
  const g = full.getContext('2d');
  g.putImageData(imageData, 0, 0);

  let pts = null;
  if (corners && capture.project) {
    pts = corners.map(capture.project); // 사진 모드: 기준물로 구한 카메라로 투영
  } else if (corners && projMatrix && viewInv) {
    pts = corners.map((c) => project(c, projMatrix, viewInv, W, H));
  }
  if (pts?.some((p) => !p)) pts = null;

  let crop = { x: 0, y: 0, w: W, h: H };
  if (pts) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const pad = 0.25 * Math.max(maxX - minX, maxY - minY, 120);
    const x0 = Math.max(0, Math.floor(minX - pad));
    const y0 = Math.max(0, Math.floor(minY - pad));
    const x1 = Math.min(W, Math.ceil(maxX + pad));
    const y1 = Math.min(H, Math.ceil(maxY + pad));
    if (x1 - x0 >= 32 && y1 - y0 >= 32) crop = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };

    g.strokeStyle = '#00e060';
    g.lineWidth = Math.max(2, Math.round(Math.max(crop.w, crop.h) / 200));
    g.beginPath();
    for (const [a, b] of EDGES) {
      g.moveTo(pts[a][0], pts[a][1]);
      g.lineTo(pts[b][0], pts[b][1]);
    }
    g.stroke();
  }

  const scale = Math.min(1, maxSide / Math.max(crop.w, crop.h));
  const out = document.createElement('canvas');
  out.width = Math.round(crop.w * scale);
  out.height = Math.round(crop.h * scale);
  const o = out.getContext('2d');
  o.drawImage(full, crop.x, crop.y, crop.w, crop.h, 0, 0, out.width, out.height);

  const label = formatDims(dimsCm);
  const fontSize = Math.max(14, Math.round(out.width / 22));
  o.font = `bold ${fontSize}px sans-serif`;
  const textWidth = o.measureText(label).width;
  o.fillStyle = 'rgba(0, 0, 0, 0.65)';
  o.fillRect(0, 0, textWidth + fontSize, fontSize * 1.6);
  o.fillStyle = '#00e060';
  o.fillText(label, fontSize / 2, fontSize * 1.15);

  return {
    dataUrl: out.toDataURL('image/jpeg', quality),
    boxDrawn: !!pts,
    crop,
    size: [out.width, out.height],
  };
}
