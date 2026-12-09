// 가상 카메라로 A4 + 상자를 '촬영'한 좌표로 사진 측정 계산을 확인합니다. 실행: node tests/photo.test.js
import { measureBox, photoConfidence, REFERENCES } from '../web/photo/metrology.js';
import { focalPixelsFrom35 } from '../web/photo/exif.js';

const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function makeCamera({ C, target, f, size }) {
  const z = norm(sub(target, C));
  const x = norm(cross(z, [0, 0, 1]));
  const y = cross(z, x);
  return (P) => {
    const d = sub(P, C);
    const pc = [dot(x, d), dot(y, d), dot(z, d)];
    return [(f * pc[0]) / pc[2] + size[0] / 2, (f * pc[1]) / pc[2] + size[1] / 2];
  };
}

let seed = 7;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const jitter = (p, px) => [p[0] + (rand() - 0.5) * 2 * px, p[1] + (rand() - 0.5) * 2 * px];

let failures = 0;
function near(name, actual, expected, tol) {
  const ok = Math.abs(actual - expected) <= tol;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${actual.toFixed(2)} (expected ${expected} ± ${tol})`);
}
function check(name, cond, detail = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

const size = [1600, 1200];
const fTrue = focalPixelsFrom35(26, ...size);
const ref = REFERENCES.a4;
// 상자 30 x 20 x 10 cm, 20도 회전, A4 옆에 놓임
const angle = (20 * Math.PI) / 180;
const P0 = [0.38, 0.02, 0];
const e1 = [0.30 * Math.cos(angle), 0.30 * Math.sin(angle), 0];
const e2 = [-0.20 * Math.sin(angle), 0.20 * Math.cos(angle), 0];
const boxH = 0.10;

function scene({ C, target = [0.35, 0.15, 0.05], noisePx = 0, refOrder = [0, 1, 2, 3], focalExif = fTrue }) {
  const cam = makeCamera({ C, target, f: fTrue, size });
  const a4 = [[0, 0, 0], [ref.long, 0, 0], [ref.long, ref.short, 0], [0, ref.short, 0]].map(cam);
  const refPx = refOrder.map((i) => jitter(a4[i], noisePx));
  const objPx = {
    b0: jitter(cam(P0), noisePx),
    b1: jitter(cam(P0.map((v, i) => v + e1[i])), noisePx),
    b2: jitter(cam(P0.map((v, i) => v + e2[i])), noisePx),
    top: jitter(cam([P0[0], P0[1], boxH]), noisePx),
  };
  return measureBox({ size, refPx, ref, objPx, focalExif, focalPrior: focalPixelsFrom35(26, ...size) });
}

const views = {
  '45도 앞쪽': [0.3, -0.45, 0.45],
  '30도 옆쪽': [-0.25, -0.35, 0.3],
  '60도 위쪽': [0.35, -0.2, 0.6],
};

for (const [name, C] of Object.entries(views)) {
  const exact = scene({ C });
  console.log(name, exact.quality);
  check(`${name} ok`, exact.ok);
  near(`${name} 길이 cm`, exact.dims_m[0] * 100, 30, 0.3);
  near(`${name} 폭 cm`, exact.dims_m[1] * 100, 20, 0.3);
  near(`${name} 높이 cm`, exact.dims_m[2] * 100, 10, 0.3);

  const noExif = scene({ C, focalExif: null });
  near(`${name} EXIF 없음, 높이 cm`, noExif.dims_m[2] * 100, 10, 0.5);
  check(`${name} EXIF 없음 → 호모그래피 초점거리`, noExif.quality.focalSource === 'homography', noExif.quality.focalSource);

  const rotated = scene({ C, refOrder: [1, 2, 3, 0] }); // 짧은 변부터 표시한 경우
  near(`${name} 꼭짓점 순서 바뀜, 길이 cm`, rotated.dims_m[0] * 100, 30, 0.3);
  near(`${name} 꼭짓점 순서 바뀜, 높이 cm`, rotated.dims_m[2] * 100, 10, 0.3);

  const errs = [];
  for (let k = 0; k < 50; k++) {
    const m = scene({ C, noisePx: 3 });
    errs.push(Math.max(...m.dims_m.map((d, i) => Math.abs(d - [0.3, 0.2, 0.1][i]) / [0.3, 0.2, 0.1][i])));
  }
  errs.sort((a, b) => a - b);
  // 손가락으로 점을 찍는 오차(3px, 1600px 사진)가 치수에 주는 영향: 기록용, 15% 넘으면 실패
  near(`${name} 3px 오차, 세 치수 중 최대 상대오차 중앙값 %`, errs[25] * 100, 0, 15);
}

const flat = scene({ C: [0.3, -1.2, 0.12] });
console.log('낮은 각도', flat.quality, photoConfidence(flat.quality));
check('낮은 각도 경고', photoConfidence(flat.quality).reasons.some((r) => r.includes('낮은 각도')));

const twisted = measureBox({ size, ref, focalPrior: fTrue, refPx: [[100, 100], [500, 500], [500, 100], [100, 500]], objPx: {} });
check('꼬인 사각형 거부', !twisted.ok && twisted.reason === 'reference_not_convex');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
