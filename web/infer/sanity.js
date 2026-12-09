// [L4] 물리 상식 검사: 측정 품질, 품목의 일반 크기·무게와 비교해 경고를 붙이고 무게 범위를 좁힙니다.

const SIZE_TOLERANCE = [0.67, 1.5];  // 일반 크기 범위를 이만큼 넓혀서 비교
const WEIGHT_TOLERANCE = [0.5, 2];

const rangeText = (r) => `${r[0]}~${r[1]}`;

/** 깊이 데이터 양과 물체 크기로 측정 신뢰도를 매깁니다. */
export function measurementConfidence(measureStats, depthStats) {
  const validRatio = depthStats.total ? depthStats.valid / depthStats.total : 0;
  const reasons = [];
  if (validRatio < 0.3) reasons.push('유효 깊이 비율이 낮음');
  if (depthStats.framesWithDepth < 30) reasons.push('깊이 프레임이 적음');
  if (measureStats.cell >= 0.02) reasons.push('깊이 점이 성겨 2 cm 격자로 계산함');
  if (measureStats.components > 10) reasons.push('주변에 다른 물체·노이즈가 많음');
  let level = 'high';
  if (reasons.length >= 2 || validRatio < 0.3) level = 'low';
  else if (reasons.length === 1 || measureStats.cell >= 0.01) level = 'medium';
  return { level, validRatio: Number(validRatio.toFixed(3)), reasons };
}

export function checkCandidate({ dimsCm, weight, category, materialId, vlmSizePlausible, isTop }) {
  const flags = [];
  const sorted = [...dimsCm].sort((a, b) => b - a);

  if (category.id !== 'other') {
    const off = sorted.some((d, i) => {
      const [lo, hi] = category.dims_cm[i];
      return d < lo * SIZE_TOLERANCE[0] || d > hi * SIZE_TOLERANCE[1];
    });
    if (off) {
      flags.push({
        code: 'size_mismatch',
        level: 'warn',
        msg: `측정 크기가 ${category.ko}의 일반 크기(${category.dims_cm.map(rangeText).join(' × ')} cm)와 맞지 않습니다`,
      });
    }
  }
  if (!category.materials.includes(materialId)) {
    flags.push({ code: 'material_unusual', level: 'info', msg: '이 품목에 흔하지 않은 재질입니다' });
  }
  if (isTop && vlmSizePlausible === false) {
    flags.push({ code: 'vlm_size_implausible', level: 'warn', msg: 'VLM이 측정 크기가 이 품목답지 않다고 판단했습니다' });
  }

  const [w0, w1] = category.weight_kg;
  let final = { lo: weight.lo, hi: weight.hi, adjusted: false };
  if (weight.hi < w0 * WEIGHT_TOLERANCE[0] || weight.lo > w1 * WEIGHT_TOLERANCE[1]) {
    flags.push({ code: 'weight_mismatch', level: 'warn', msg: `계산한 무게가 ${category.ko}의 상식 범위(${rangeText(category.weight_kg)} kg)를 벗어납니다` });
  } else {
    // 계산 범위와 상식 범위가 겹치면 겹치는 부분으로 좁힙니다.
    const lo = Math.max(weight.lo, w0);
    const hi = Math.min(weight.hi, w1);
    if (lo <= hi && (lo > weight.lo || hi < weight.hi)) final = { lo, hi, adjusted: true };
  }
  final.mid = Math.sqrt(final.lo * final.hi);
  return { flags, final, warnCount: flags.filter((f) => f.level === 'warn').length };
}
