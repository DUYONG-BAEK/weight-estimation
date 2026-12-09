// 바닥 윤곽 → 볼록 껍질 → 넓이가 가장 작은 회전 사각형(가로·세로).

export function convexHull(points) {
  const pts = points.map((p) => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * 볼록 껍질의 각 변 방향으로 돌려 보며 넓이가 최소인 사각형을 찾습니다.
 * @param pad 사각형을 바깥으로 넓힐 거리(격자 칸 크기의 절반 등)
 * @returns {{length:number, width:number, angle:number, corners:number[][]}}
 */
export function minAreaRect(hull, pad = 0) {
  if (hull.length === 0) return null;
  const edges = hull.length >= 2 ? hull.length : 1;
  let best = null;
  for (let i = 0; i < edges; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const angle = hull.length >= 2 ? Math.atan2(b[1] - a[1], b[0] - a[0]) : 0;
    const c = Math.cos(-angle);
    const s = Math.sin(-angle);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of hull) {
      const x = p[0] * c - p[1] * s;
      const y = p[0] * s + p[1] * c;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    minX -= pad; maxX += pad; minY -= pad; maxY += pad;
    const area = (maxX - minX) * (maxY - minY);
    if (!best || area < best.area) best = { area, angle, minX, maxX, minY, maxY };
  }
  const { angle, minX, maxX, minY, maxY } = best;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const back = (x, y) => [x * c - y * s, x * s + y * c];
  const sideA = maxX - minX;
  const sideB = maxY - minY;
  return {
    length: Math.max(sideA, sideB),
    width: Math.min(sideA, sideB),
    angle,
    corners: [back(minX, minY), back(maxX, minY), back(maxX, maxY), back(minX, maxY)],
  };
}
