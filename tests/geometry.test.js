// 합성 점군으로 측정·무게·상식 검사 로직을 확인합니다. 실행: node tests/geometry.test.js
import { readFileSync } from 'node:fs';
import { planeBasis, analyzeObject } from '../web/measure/heightmap.js';
import { estimateWeight } from '../web/infer/weight.js';
import { checkCandidate, measurementConfidence } from '../web/infer/sanity.js';

// mulberry32: 재현 가능한 32비트 난수
let seed = 42;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const noise = (s) => (rand() - 0.5) * 2 * s;

// 평면: 원점 (0.1, 0.7, -0.4), 살짝 기울어진 법선 — 실제 local 좌표계처럼 축과 어긋나게 둠
const origin = [0.1, 0.7, -0.4];
const basis = planeBasis(origin, [0.05, 1, 0.03]);
const toWorld = (x, y, h) => [0, 1, 2].map((i) => origin[i] + basis.u[i] * x + basis.v[i] * y + basis.n[i] * h);

function boxCloud({ L, W, H, angle, cx, cy, n = 40000, depthNoise = 0.004 }) {
  const pts = [];
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let k = 0; k < n; k++) {
    let a, b, h;
    const face = rand();
    if (face < 0.6) { a = (rand() - 0.5) * L; b = (rand() - 0.5) * W; h = H; }           // 윗면
    else if (face < 0.8) { a = (rand() < 0.5 ? -0.5 : 0.5) * L; b = (rand() - 0.5) * W; h = rand() * H; } // 옆면
    else { a = (rand() - 0.5) * L; b = (rand() < 0.5 ? -0.5 : 0.5) * W; h = rand() * H; }
    const x = cx + a * c - b * s, y = cy + a * s + b * c;
    pts.push(...toWorld(x + noise(0.002), y + noise(0.002), h + noise(depthNoise)));
  }
  return pts;
}

function cylinderCloud({ r, H, cx, cy, n = 30000 }) {
  const pts = [];
  for (let k = 0; k < n; k++) {
    let x, y, h;
    if (rand() < 0.5) { const rr = r * Math.sqrt(rand()), t = rand() * 2 * Math.PI; x = rr * Math.cos(t); y = rr * Math.sin(t); h = H; }
    else { const t = rand() * 2 * Math.PI; x = r * Math.cos(t); y = r * Math.sin(t); h = rand() * H; }
    pts.push(...toWorld(cx + x, cy + y, h + noise(0.004)));
  }
  return pts;
}

function planeNoise(n = 20000, extent = 0.8) {
  const pts = [];
  for (let k = 0; k < n; k++) pts.push(...toWorld((rand() - 0.5) * extent, (rand() - 0.5) * extent, noise(0.008)));
  return pts;
}

let failures = 0;
function expectNear(name, actual, expected, tol) {
  const ok = Math.abs(actual - expected) <= tol;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${actual.toFixed(3)} (expected ${expected} ± ${tol})`);
}
function expect(name, cond, detail = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

// 1) 회전된 상자 30 x 20 x 10 cm + 바닥 노이즈 + 떨어진 작은 물체
{
  const pts = [
    ...boxCloud({ L: 0.30, W: 0.20, H: 0.10, angle: 0.5, cx: 0.25, cy: 0.1 }),
    ...planeNoise(),
    ...boxCloud({ L: 0.04, W: 0.04, H: 0.03, angle: 0, cx: -0.3, cy: -0.3, n: 2000 }),
  ];
  const m = analyzeObject(Float32Array.from(pts), basis);
  console.log('box stats', m.stats);
  expect('box ok', m.ok);
  expectNear('box length cm', m.dims_m[0] * 100, 30, 1.5);
  expectNear('box width cm', m.dims_m[1] * 100, 20, 1.5);
  expectNear('box height cm', m.dims_m[2] * 100, 10, 1.0);
  expectNear('box volume L', m.volume_m3 * 1000, 6.0, 0.6);
  expect('box picks largest component', m.stats.components >= 2, `components=${m.stats.components}`);
  expect('box has 8 corners', m.corners.length === 8);
}

// 2) 세워 둔 500 mL 생수병 크기의 원기둥 (r 3.25 cm, h 21 cm): 높이맵 부피 ≈ π r² h = 0.697 L
{
  const m = analyzeObject(Float32Array.from([...cylinderCloud({ r: 0.0325, H: 0.21, cx: 0.2, cy: 0.0 }), ...planeNoise()]), basis);
  console.log('cylinder stats', m.stats);
  expectNear('cylinder height cm', m.dims_m[2] * 100, 21, 1.0);
  expectNear('cylinder diameter cm', m.dims_m[0] * 100, 6.5, 1.5);
  expectNear('cylinder volume L', m.volume_m3 * 1000, 0.697, 0.15);
}

// 2b) 성긴 데이터: 점 수 1/10 + 윗면 한가운데 4 x 4 cm가 비어 있음(반사 등으로 깊이 누락)
{
  const sparse = [];
  const all = boxCloud({ L: 0.30, W: 0.20, H: 0.10, angle: 0.2, cx: 0.2, cy: 0.0, n: 4000 });
  for (let i = 0; i < all.length; i += 3) {
    const d = [all[i] - origin[0], all[i + 1] - origin[1], all[i + 2] - origin[2]];
    const x = d[0] * basis.u[0] + d[1] * basis.u[1] + d[2] * basis.u[2];
    const y = d[0] * basis.v[0] + d[1] * basis.v[1] + d[2] * basis.v[2];
    if (Math.abs(x - 0.2) < 0.02 && Math.abs(y) < 0.02) continue;
    sparse.push(all[i], all[i + 1], all[i + 2]);
  }
  const m = analyzeObject(Float32Array.from([...sparse, ...planeNoise(4000)]), basis);
  console.log('sparse stats', m.stats);
  expect('sparse ok', m.ok);
  expectNear('sparse length cm', m.dims_m[0] * 100, 30, 2.0);
  expectNear('sparse volume L', m.volume_m3 * 1000, 6.0, 0.9);
}

// 3) 평면 노이즈만 있을 때는 물체 없음
{
  const m = analyzeObject(Float32Array.from(planeNoise()), basis);
  expect('empty scene -> not ok', !m.ok, `reason=${m.reason}`);
}

// 4) 무게·상식 검사: 상자 부피 6 L를 A4 용지 묶음이라고 하면 크기·무게 경고, 빈 택배 상자면 경고 없음
{
  const cats = JSON.parse(readFileSync(new URL('../data/categories.json', import.meta.url))).categories;
  const mats = JSON.parse(readFileSync(new URL('../data/materials.json', import.meta.url))).materials;
  const C = Object.fromEntries(cats.map((c) => [c.id, c]));
  const M = Object.fromEntries(mats.map((m) => [m.id, m]));
  const dims = [30, 20, 10];

  const w1 = estimateWeight(6.0, C.cardboard_box_empty, M.corrugated_board);
  const r1 = checkCandidate({ dimsCm: dims, weight: w1, category: C.cardboard_box_empty, materialId: 'corrugated_board', vlmSizePlausible: true, isTop: true });
  console.log('empty box weight', w1, r1);
  expect('empty box no warnings', r1.warnCount === 0);

  const w2 = estimateWeight(6.0, C.a4_ream, M.paper);
  const r2 = checkCandidate({ dimsCm: dims, weight: w2, category: C.a4_ream, materialId: 'paper', vlmSizePlausible: false, isTop: true });
  console.log('a4 ream on wrong size', r2.flags.map((f) => f.code));
  expect('a4 ream flags size + vlm', r2.flags.some((f) => f.code === 'size_mismatch') && r2.flags.some((f) => f.code === 'vlm_size_implausible'));

  const w3 = estimateWeight(0.7, C.water_bottle, M.liquid);
  const r3 = checkCandidate({ dimsCm: [21, 6.5, 6.5], weight: w3, category: C.water_bottle, materialId: 'liquid', vlmSizePlausible: true, isTop: true });
  console.log('bottle', w3, r3.final);
  expect('bottle weight contains 0.5 kg', r3.final.lo <= 0.55 && r3.final.hi >= 0.5);

  const conf = measurementConfidence({ cell: 0.005, components: 2 }, { valid: 800, total: 1000, framesWithDepth: 150 });
  expect('confidence high for good scan', conf.level === 'high', JSON.stringify(conf));
  const poor = measurementConfidence({ cell: 0.02, components: 2 }, { valid: 200, total: 1000, framesWithDepth: 150 });
  expect('confidence low for sparse scan', poor.level === 'low', JSON.stringify(poor));
}

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
