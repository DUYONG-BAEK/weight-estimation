// 한 장 사진 측정: 바닥에 놓인 크기를 아는 기준물(A4·카드)로 카메라 자세를 구하고,
// 물체 바닥 모서리 3점 + 꼭대기 1점으로 가로·세로·높이를 계산합니다.
import { solveHomography, applyH, invert3, isConvexQuad } from './homography.js';

export const REFERENCES = {
  a4: { ko: 'A4 용지', long: 0.297, short: 0.210 },
  card: { ko: '신용카드', long: 0.0856, short: 0.05398 },
};

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** 호모그래피에서 초점거리 추정(주점=영상 중심, 정사각 픽셀 가정). 두 제약식의 값을 돌려줌 */
export function focalFromHomography(H) {
  const [a, b] = [H[0][0], H[0][1]];
  const [c, d] = [H[1][0], H[1][1]];
  const [e, g] = [H[2][0], H[2][1]];
  const ortho = -(a * b + c * d) / (e * g);
  const equal = (a * a + c * c - b * b - d * d) / (g * g - e * e);
  const valid = [ortho, equal].filter((v) => Number.isFinite(v) && v > 0).map(Math.sqrt);
  return { ortho: ortho > 0 ? Math.sqrt(ortho) : null, equal: equal > 0 ? Math.sqrt(equal) : null,
    f: valid.length ? valid.reduce((s, v) => s + v, 0) / valid.length : null };
}

/** 호모그래피(평면 m → 중심 기준 픽셀)와 초점거리로 카메라 자세를 구합니다. */
export function poseFromHomography(H, f) {
  const col = (j) => [H[0][j] / f, H[1][j] / f, H[2][j]];
  let r1 = col(0), r2 = col(1), t = col(2);
  const lambda = 2 / (len(r1) + len(r2));
  r1 = scale(r1, lambda); r2 = scale(r2, lambda); t = scale(t, lambda);
  if (t[2] < 0) { r1 = scale(r1, -1); r2 = scale(r2, -1); t = scale(t, -1); }
  let r3 = cross(r1, r2);
  r3 = scale(r3, 1 / len(r3));
  // 카메라 중심 C = -Rᵀt. 카메라가 평면 위(+Z)에 오도록 법선 방향을 맞춤
  let C = [-dot(r1, t), -dot(r2, t), -dot(r3, t)];
  if (C[2] < 0) { r3 = scale(r3, -1); C = [C[0], C[1], -C[2]]; }
  return { r1, r2, r3, t, C, f };
}

/**
 * @param input.size [width, height] 사진 픽셀 크기
 * @param input.refPx 기준물 꼭짓점 4개(픽셀). 0→1 변을 긴 변으로 표시했지만, 반대여도 자동으로 고름
 * @param input.ref REFERENCES 항목
 * @param input.objPx {b0, b1, b2, top}: 바닥 앞 모서리, 바닥 양옆 모서리, b0 바로 위 꼭대기(픽셀)
 * @param input.focalExif EXIF 기반 픽셀 초점거리(없으면 null), input.focalPrior 기본 추정값
 */
export function measureBox({ size, refPx, ref, objPx, focalExif = null, focalPrior }) {
  const [W, H] = size;
  const cx = W / 2, cy = H / 2;
  const center = (p) => [p[0] - cx, p[1] - cy];
  if (!isConvexQuad(refPx)) return { ok: false, reason: 'reference_not_convex' };

  // 0→1 변이 긴 변인 경우와 짧은 변인 경우를 모두 계산해, 기준 초점거리에서
  // 평면 축(r1, r2)이 더 직교하고 길이가 같은 쪽(= 실제 비율에 맞는 쪽)을 고름
  const fRef = focalExif || focalPrior;
  const options = [[ref.long, ref.short], [ref.short, ref.long]].map(([a, b], k) => {
    const plane = [[0, 0], [a, 0], [a, b], [0, b]];
    const Hm = solveHomography(plane, refPx.map(center));
    if (!Hm) return { k, Hm, fh: { f: null }, score: Infinity };
    const r1 = [Hm[0][0] / fRef, Hm[1][0] / fRef, Hm[2][0]];
    const r2 = [Hm[0][1] / fRef, Hm[1][1] / fRef, Hm[2][1]];
    const score = Math.abs(dot(r1, r2)) / (len(r1) * len(r2)) + Math.abs(Math.log(len(r1) / len(r2)));
    return { k, Hm, fh: focalFromHomography(Hm), score };
  });
  const best = options[0].score <= options[1].score ? options[0] : options[1];
  if (!best.Hm) return { ok: false, reason: 'homography_failed' };

  let f, focalSource;
  if (focalExif) { f = focalExif; focalSource = 'exif'; }
  else if (best.fh.f && best.fh.f > 0.5 * focalPrior && best.fh.f < 2 * focalPrior) { f = best.fh.f; focalSource = 'homography'; }
  else { f = focalPrior; focalSource = 'prior'; }

  const pose = poseFromHomography(best.Hm, f);
  const Hinv = invert3(best.Hm);
  const toPlane = (p) => applyH(Hinv, center(p));
  const P0 = toPlane(objPx.b0), P1 = toPlane(objPx.b1), P2 = toPlane(objPx.b2);
  const L = dist2(P0, P1);
  const Wd = dist2(P0, P2);

  // 꼭대기 점: 카메라에서 나간 광선이 P0를 지나는 수직선에 가장 가까워지는 높이
  const [u, v] = center(objPx.top);
  const dc = [u / f, v / f, 1];
  const d = [dot(pose.r1, dc), dot(pose.r2, dc), dot(pose.r3, dc)];
  const { C } = pose;
  const s = -((C[0] - P0[0]) * d[0] + (C[1] - P0[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1]);
  const height = Math.abs(C[2] + s * d[2]);

  const project = ([X, Y, Z]) => {
    const pc = [0, 1, 2].map((i) => pose.r1[i] * X + pose.r2[i] * Y + pose.r3[i] * Z + pose.t[i]);
    if (pc[2] <= 1e-6) return null;
    return [(f * pc[0]) / pc[2] + cx, (f * pc[1]) / pc[2] + cy];
  };
  const P3 = [P1[0] + P2[0] - P0[0], P1[1] + P2[1] - P0[1]];
  const base = [P0, P1, P3, P2];
  const corners = [...base.map(([x, y]) => [x, y, 0]), ...base.map(([x, y]) => [x, y, height])];

  const e1 = [P1[0] - P0[0], P1[1] - P0[1]], e2 = [P2[0] - P0[0], P2[1] - P0[1]];
  const cornerAngleDeg = (Math.acos((e1[0] * e2[0] + e1[1] * e2[1]) / (L * Wd)) * 180) / Math.PI;
  const toCam = Math.hypot(C[0] - P0[0], C[1] - P0[1], C[2]);
  const quadArea = Math.abs(refPx.reduce((s, p, i) => {
    const q = refPx[(i + 1) % 4];
    return s + p[0] * q[1] - q[0] * p[1];
  }, 0)) / 2;

  const quality = {
    focalSource, focalUsed: Math.round(f), focalExif: focalExif && Math.round(focalExif),
    focalHomography: best.fh.f && Math.round(best.fh.f), focalPrior: Math.round(focalPrior),
    longEdgeFirst: best.k === 0, cameraHeightM: +C[2].toFixed(3),
    elevationDeg: +((Math.asin(C[2] / toCam) * 180) / Math.PI).toFixed(1),
    refAreaFrac: +(quadArea / (W * H)).toFixed(4), cornerAngleDeg: +cornerAngleDeg.toFixed(1),
  };
  const dims = [Math.max(L, Wd), Math.min(L, Wd), height];
  return { ok: true, dims_m: dims, boxVolume_m3: L * Wd * height, corners, project, quality };
}

/** 사진 측정의 신뢰도 */
export function photoConfidence(q) {
  const reasons = [];
  if (q.refAreaFrac < 0.02) reasons.push('기준물이 사진에서 너무 작음');
  if (q.elevationDeg < 20) reasons.push('너무 낮은 각도에서 찍음');
  if (q.elevationDeg > 65) reasons.push('너무 위에서 내려다봐 높이가 부정확할 수 있음');
  if (q.focalSource === 'prior') reasons.push('초점거리를 기본값으로 추정함');
  if (Math.abs(q.cornerAngleDeg - 90) > 25) reasons.push('바닥 모서리 표시가 직각과 많이 다름');
  if (q.focalExif && q.focalHomography && Math.abs(Math.log(q.focalHomography / q.focalExif)) > 0.2) {
    reasons.push('기준물 꼭짓점 위치를 다시 확인하세요');
  }
  const level = reasons.length === 0 ? 'high' : reasons.length === 1 ? 'medium' : 'low';
  return { level, reasons };
}
