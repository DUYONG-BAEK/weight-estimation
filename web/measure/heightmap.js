// 평면 기준 높이맵: 평면 위로 떠 있는 점을 격자에 모아 치수와 부피를 계산합니다.
import { cross, norm } from './vec.js';
import { convexHull, minAreaRect } from './footprint.js';

export const DEFAULTS = {
  cell: 0.005,            // 격자 칸 크기(m)
  minHeight: 0.012,       // 평면 노이즈로 보고 버릴 높이(m)
  maxHeight: 1.5,         // 이보다 높은 점은 버림(m)
  maxRadius: 1.0,         // 탭한 평면 지점에서 이보다 먼 점은 버림(m)
  minHits: 3,             // 칸이 유효하려면 필요한 최소 점 수
  fringeRatio: 0.1,       // 점 수가 칸 중앙값의 10% 미만인 칸은 가장자리 노이즈로 버림
  heightPercentile: 0.9,  // 칸 높이 = 그 칸 점 높이의 90번째 백분위수 (튀는 값 억제)
  linkRadius: 3,          // 연결 요소를 찾을 때 이 칸 수까지 떨어져도 같은 물체로 봄
  holeReach: 6,           // 빈 칸을 채울 때 상하좌우로 찾아볼 칸 수
  boundaryWeight: 0.5,    // 가장자리 칸은 물체가 칸의 절반쯤 덮는다고 보고 부피에 반만 반영
  maxPerCell: 64,
};

export function planeBasis(origin, normal) {
  const n = norm(normal);
  const helper = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = norm(cross(helper, n));
  const v = cross(n, u);
  return { o: origin, n, u, v };
}

const OFFSET = 32768;
const keyOf = (ix, iy) => (ix + OFFSET) * 65536 + (iy + OFFSET);
const unkey = (k) => [Math.floor(k / 65536) - OFFSET, (k % 65536) - OFFSET];

function percentile(values, q) {
  const s = Float32Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
}

/** 점들을 칸에 모아 칸별 높이를 구합니다. */
function binPoints(points, basis, opt) {
  const { o, n, u, v } = basis;
  const bins = new Map();
  let kept = 0;
  for (let i = 0; i < points.length; i += 3) {
    const dx = points[i] - o[0], dy = points[i + 1] - o[1], dz = points[i + 2] - o[2];
    const h = dx * n[0] + dy * n[1] + dz * n[2];
    if (h < opt.minHeight || h > opt.maxHeight) continue;
    const x = dx * u[0] + dy * u[1] + dz * u[2];
    const y = dx * v[0] + dy * v[1] + dz * v[2];
    if (x * x + y * y > opt.maxRadius * opt.maxRadius) continue;
    const k = keyOf(Math.floor(x / opt.cell), Math.floor(y / opt.cell));
    let bin = bins.get(k);
    if (!bin) bins.set(k, (bin = { count: 0, hs: [], xy: [] }));
    bin.count++;
    if (bin.hs.length < opt.maxPerCell) {
      bin.hs.push(h);
      bin.xy.push([x, y]);
    }
    kept++;
  }
  const counts = [...bins.values()].map((b) => b.count);
  const minCount = counts.length ? Math.max(opt.minHits, opt.fringeRatio * percentile(counts, 0.5)) : opt.minHits;
  const heights = new Map();
  const xy = new Map();
  for (const [k, bin] of bins) {
    if (bin.count < minCount) continue;
    heights.set(k, percentile(bin.hs, opt.heightPercentile));
    xy.set(k, bin.xy);
  }
  return { heights, xy, kept, minCount };
}

/** 가까운 칸끼리 묶어 가장 큰 덩어리(= 대상 물체)를 고릅니다. */
function largestComponent(heights, linkRadius) {
  const seen = new Set();
  let best = [];
  let components = 0;
  for (const start of heights.keys()) {
    if (seen.has(start)) continue;
    components++;
    const comp = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const k = stack.pop();
      comp.push(k);
      const [ix, iy] = unkey(k);
      for (let dx = -linkRadius; dx <= linkRadius; dx++) {
        for (let dy = -linkRadius; dy <= linkRadius; dy++) {
          const nk = keyOf(ix + dx, iy + dy);
          if (heights.has(nk) && !seen.has(nk)) {
            seen.add(nk);
            stack.push(nk);
          }
        }
      }
    }
    if (comp.length > best.length) best = comp;
  }
  return { cells: best, components };
}

/** 물체 안쪽의 빈 칸(깊이가 안 잡힌 곳)을 상하좌우 이웃 평균으로 채웁니다. */
function fillHoles(cellHeights, reach) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const k of cellHeights.keys()) {
    const [x, y] = unkey(k);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const filled = new Map();
  const find = (x, y, dx, dy) => {
    for (let s = 1; s <= reach; s++) {
      const h = cellHeights.get(keyOf(x + dx * s, y + dy * s));
      if (h !== undefined) return h;
    }
    return undefined;
  };
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      if (cellHeights.has(keyOf(x, y))) continue;
      const around = [find(x, y, 1, 0), find(x, y, -1, 0), find(x, y, 0, 1), find(x, y, 0, -1)];
      if (around.every((h) => h !== undefined)) filled.set(keyOf(x, y), around.reduce((a, b) => a + b) / 4);
    }
  }
  return filled;
}

/**
 * 점이 성기면 칸을 키워 다시 계산합니다(5 mm → 1 cm → 2 cm).
 * 바닥 윤곽 사각형 대비 채워진 칸 비율(coverage)이 기준 이상인 첫 크기를 씁니다.
 * @param points Float32Array [x,y,z,...] 월드 좌표
 * @returns {{ok:boolean, reason?:string, dims_m?:number[], volume_m3?:number, corners?:number[][], stats:object}}
 */
export function analyzeObject(points, basis, options = {}) {
  const cells = options.cells || [0.005, 0.01, 0.02];
  const minCoverage = options.minCoverage ?? 0.55;
  const tried = [];
  let result = null;
  for (const cell of cells) {
    result = analyzeAt(points, basis, { ...DEFAULTS, ...options, cell });
    tried.push({ cell, ok: result.ok, coverage: result.stats.coverage ?? null });
    if (result.ok && result.stats.coverage >= minCoverage) break;
  }
  result.stats.cell = tried[tried.length - 1].cell;
  result.stats.tried = tried;
  return result;
}

function analyzeAt(points, basis, opt) {
  const { heights, xy, kept, minCount } = binPoints(points, basis, opt);
  const { cells, components } = largestComponent(heights, opt.linkRadius);
  const stats = {
    pointsIn: points.length / 3, pointsAbovePlane: kept, cells: heights.size, minCount,
    components, objectCells: cells.length,
  };
  if (cells.length < 16) return { ok: false, reason: 'too_few_cells', stats };

  const objectHeights = new Map(cells.map((k) => [k, heights.get(k)]));
  const filled = fillHoles(objectHeights, opt.holeReach);
  stats.filledCells = filled.size;
  const all = new Map([...objectHeights, ...filled]);

  // 부피: 상하좌우 중 빈 이웃이 있는 가장자리 칸은 절반만 반영
  const area = opt.cell * opt.cell;
  let volume = 0;
  let boundaryCells = 0;
  for (const [k, h] of all) {
    const [ix, iy] = unkey(k);
    const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => !all.has(keyOf(ix + dx, iy + dy)));
    if (edge) boundaryCells++;
    volume += h * area * (edge ? opt.boundaryWeight : 1);
  }
  stats.boundaryCells = boundaryCells;
  const height = percentile([...objectHeights.values()], 0.98);

  // 바닥 윤곽: 칸 중심이 아니라 실제 점 위치로 계산해 칸 크기만큼 부풀지 않게 함
  const footprintPoints = cells.flatMap((k) => xy.get(k));
  for (const k of filled.keys()) {
    const [ix, iy] = unkey(k);
    footprintPoints.push([(ix + 0.5) * opt.cell, (iy + 0.5) * opt.cell]);
  }
  const rect = minAreaRect(convexHull(footprintPoints));

  const { o, n, u, v } = basis;
  const toWorld = (x, y, h) => [0, 1, 2].map((i) => o[i] + u[i] * x + v[i] * y + n[i] * h);
  const corners = [
    ...rect.corners.map(([x, y]) => toWorld(x, y, 0)),
    ...rect.corners.map(([x, y]) => toWorld(x, y, height)),
  ];
  stats.footprintAreaM2 = all.size * area;
  stats.coverage = Math.min(1, stats.footprintAreaM2 / (rect.length * rect.width));
  stats.fillOfBox = volume / (rect.length * rect.width * height);

  return { ok: true, dims_m: [rect.length, rect.width, height], volume_m3: volume, corners, rect, stats };
}
