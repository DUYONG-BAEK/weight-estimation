// [L3] 계산 분리: 무게 = 측정 부피 × 채움 비율 × 재질 밀도. VLM은 곱셈을 하지 않습니다.

/**
 * @param volumeL 측정한 높이맵 부피(L)
 * @param category categories.json 항목 (fill 범위 사용)
 * @param material materials.json 항목 (density kg/L 범위 사용)
 */
export function estimateWeight(volumeL, category, material) {
  const [f0, f1] = category.fill;
  const [d0, d1] = material.density;
  const lo = volumeL * f0 * d0;
  const hi = volumeL * f1 * d1;
  return { lo, hi, mid: Math.sqrt(lo * hi), fill: category.fill, density: material.density };
}

export function formatKg(kg) {
  if (kg < 1) return `${Math.round(kg * 1000)} g`;
  return `${kg.toFixed(kg < 10 ? 2 : 1)} kg`;
}

export const formatRange = (lo, hi) => `${formatKg(lo)} ~ ${formatKg(hi)}`;
