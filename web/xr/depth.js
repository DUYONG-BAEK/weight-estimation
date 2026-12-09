// 깊이 픽셀 → 월드 좌표 점. 조준 사각형 안을 격자로 샘플링해 프레임마다 누적합니다.

const EMPTY = new Float32Array(0);

export class PointCloud {
  constructor() {
    this.chunks = [];
    this.count = 0;
  }
  add(points) {
    if (points.length) {
      this.chunks.push(points);
      this.count += points.length / 3;
    }
  }
  toArray() {
    const out = new Float32Array(this.count * 3);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

/**
 * @param rect 정규화된 화면 좌표의 조준 사각형 {x0, y0, x1, y1} (원점 왼쪽 위)
 * @returns {{points: Float32Array, valid: number, total: number, error?: string, size?: number[]}}
 */
export function sampleDepthPoints(frame, view, rect, { depthGrid = 32, maxDepthM = 3 } = {}) {
  let depth;
  try {
    depth = frame.getDepthInformation(view);
  } catch (e) {
    return { points: EMPTY, valid: 0, total: 0, error: e.message };
  }
  if (!depth) return { points: EMPTY, valid: 0, total: 0, error: 'no_depth' };

  const P = view.projectionMatrix;
  const M = view.transform.matrix; // 카메라 → 월드(local)
  const out = new Float32Array(depthGrid * depthGrid * 3);
  const jitterX = (Math.random() - 0.5) / depthGrid; // 프레임마다 격자를 조금씩 옮겨 빈틈을 채움
  const jitterY = (Math.random() - 0.5) / depthGrid;
  let n = 0;
  let valid = 0;

  for (let j = 0; j < depthGrid; j++) {
    for (let i = 0; i < depthGrid; i++) {
      const xn = rect.x0 + ((i + 0.5) / depthGrid + jitterX) * (rect.x1 - rect.x0);
      const yn = rect.y0 + ((j + 0.5) / depthGrid + jitterY) * (rect.y1 - rect.y0);
      if (xn <= 0 || xn >= 1 || yn <= 0 || yn >= 1) continue;
      let z;
      try {
        z = depth.getDepthInMeters(xn, yn); // 카메라 평면에서 표면까지의 거리(m), 없으면 0
      } catch {
        continue;
      }
      if (!(z > 0) || z > maxDepthM) continue;
      valid++;
      // 투영 행렬을 되돌려 카메라 좌표로 (카메라는 -Z 방향을 봄)
      const X = (z * (xn * 2 - 1 + P[8])) / P[0];
      const Y = (z * (1 - yn * 2 + P[9])) / P[5];
      const Z = -z;
      out[n++] = M[0] * X + M[4] * Y + M[8] * Z + M[12];
      out[n++] = M[1] * X + M[5] * Y + M[9] * Z + M[13];
      out[n++] = M[2] * X + M[6] * Y + M[10] * Z + M[14];
    }
  }
  return { points: out.slice(0, n), valid, total: depthGrid * depthGrid, size: [depth.width, depth.height] };
}
