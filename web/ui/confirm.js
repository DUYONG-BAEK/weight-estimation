// [L5] 사용자 확인: VLM 후보 3개 중 하나를 탭하거나 목록에서 직접 고르고, 결과와 실측값을 저장합니다.
import { formatRange } from '../infer/weight.js';
import { formatDims } from '../infer/visualPrompt.js';

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children.flat()) if (child != null) node.append(child);
  return node;
}

function flagList(flags) {
  if (!flags.length) return null;
  return el('ul', { className: 'flags' }, flags.map((f) => el('li', { className: f.level, textContent: f.msg })));
}

function weightLine(item) {
  const { final } = item.check;
  return el('div', { className: 'weight' },
    formatRange(final.lo, final.hi),
    final.adjusted ? el('span', { className: 'hint', textContent: ' (상식 범위로 좁힘)' }) : null);
}

export function renderCandidates(root, { items, categories, note, onPick, onManual }) {
  root.replaceChildren(el('h3', { textContent: '어떤 물체인가요? 맞는 것을 눌러 주세요' }));
  if (!items.length) {
    root.append(el('p', { className: 'warn', textContent: 'VLM 후보를 받지 못했습니다. 아래 목록에서 직접 골라 주세요.' }));
  }
  items.forEach((item, i) => {
    const card = el('button', { className: 'candidate', type: 'button' },
      el('div', { className: 'title', textContent: `${i + 1}. ${item.category.ko}` }),
      el('div', { className: 'sub', textContent: `${item.material.ko} · 확신도 ${Math.round(item.confidence * 100)}%` }),
      weightLine(item),
      flagList(item.check.flags));
    card.addEventListener('click', () => onPick(item, `vlm_rank_${i + 1}`));
    root.append(card);
  });
  if (note) root.append(el('p', { className: 'note', textContent: `VLM 메모: ${note}` }));

  const select = el('select', {},
    categories.map((c) => el('option', { value: c.id, textContent: c.ko })));
  const pick = el('button', { type: 'button', textContent: '이 품목으로' });
  pick.addEventListener('click', () => onManual(select.value));
  root.append(el('div', { className: 'manual' }, el('span', { textContent: '목록에 없으면: ' }), select, pick));
}

function parseDims(text) {
  const nums = (text.match(/[\d.]+/g) || []).map(Number).filter((n) => n > 0);
  return nums.length === 3 ? nums : null;
}

export function renderResult(root, { item, dimsCm, volumeL, volumeNote, confidence, onSave, onRestart }) {
  const weightInput = el('input', { type: 'number', inputMode: 'decimal', placeholder: '예: 450', min: 0 });
  const dimsInput = el('input', { type: 'text', placeholder: '예: 30 x 20 x 10' });
  const memoInput = el('input', { type: 'text', placeholder: '메모(선택)' });
  const status = el('p', { className: 'hint' });
  const save = el('button', { type: 'button', className: 'primary', textContent: '결과 저장' });
  const again = el('button', { type: 'button', textContent: '새로 측정' });

  save.addEventListener('click', async () => {
    save.disabled = true;
    status.textContent = '저장 중…';
    const groundTruth = {};
    if (weightInput.value) groundTruth.weight_g = Number(weightInput.value);
    const dims = parseDims(dimsInput.value);
    if (dims) groundTruth.dims_cm = dims;
    if (memoInput.value) groundTruth.memo = memoInput.value;
    try {
      await onSave(groundTruth);
      status.textContent = '저장했습니다.';
    } catch (e) {
      status.textContent = `저장 실패: ${e.message}`;
      save.disabled = false;
    }
  });
  again.addEventListener('click', onRestart);

  root.replaceChildren(...[
    el('h3', { textContent: `${item.category.ko} (${item.material.ko})` }),
    el('dl', { className: 'summary' },
      el('dt', { textContent: '치수' }), el('dd', { textContent: formatDims(dimsCm) }),
      el('dt', { textContent: '부피' }), el('dd', { textContent: `${volumeL.toFixed(2)} L${volumeNote ? ` (${volumeNote})` : ''}` }),
      el('dt', { textContent: '무게' }), el('dd', {}, weightLine(item)),
      el('dt', { textContent: '측정 신뢰도' }), el('dd', { textContent: `${confidence.level}${confidence.reasons.length ? ' — ' + confidence.reasons.join(', ') : ''}` })),
    flagList(item.check.flags),
    el('h4', { textContent: '실측값 기록(선택) — 정확도 평가용' }),
    el('label', {}, '실제 무게(g) ', weightInput),
    el('label', {}, '실제 치수(cm) ', dimsInput),
    el('label', {}, memoInput),
    el('div', { className: 'actions' }, save, again),
    status,
  ].filter(Boolean)); // 경고가 없을 때 flagList가 null을 돌려줌
}
