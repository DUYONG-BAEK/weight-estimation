// 전체 흐름: 시작 → 평면 지정 → 조준 → 스캔 → 치수·부피 계산 → VLM 후보 → 사용자 확인 → 저장
import * as log from './log/logger.js';
import { checkSupport, startSession } from './xr/session.js';
import { PointCloud, sampleDepthPoints } from './xr/depth.js';
import { captureCameraImage, imageFromFile } from './xr/camera.js';
import { planeBasis, analyzeObject } from './measure/heightmap.js';
import { makeVisualPrompt, formatDims } from './infer/visualPrompt.js';
import * as api from './infer/api.js';
import { estimateWeight } from './infer/weight.js';
import { measurementConfidence, checkCandidate } from './infer/sanity.js';
import { renderCandidates, renderResult } from './ui/confirm.js';
import { PointEditor, loadPhoto } from './photo/editor.js';
import { measureBox, photoConfidence, REFERENCES } from './photo/metrology.js';
import { isConvexQuad } from './photo/homography.js';
import { readFocal35, focalPixelsFrom35, DEFAULT_FOCAL_35 } from './photo/exif.js';

const CONFIG = {
  scanMs: 5000,          // 스캔 시간
  depthGrid: 32,         // 프레임마다 조준 사각형 안에서 읽을 깊이 샘플 수(32x32)
  maxDepthM: 3.0,        // 이보다 먼 깊이는 버림
  statsEveryMs: 1000,    // 프레임 통계 로그 주기
};

const $ = (id) => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
const setStatus = (text) => { $('status').textContent = text; };

let catalog = null;
let state = null;

function resetState() {
  state = {
    phase: 'idle', xr: null, hit: null, basis: null, aimRect: null,
    cloud: new PointCloud(), capture: null, captureTried: false, scanStart: 0,
    depth: { valid: 0, total: 0, framesWithDepth: 0, framesNoDepth: 0, lastError: null },
    frameCount: 0, lastStatsAt: 0, statsFrames: 0, measurementId: null,
  };
}

function setPhase(phase, message) {
  log.info('phase', { from: state.phase, to: phase });
  state.phase = phase;
  if (message) setStatus(message);
  const inAR = ['plane', 'aim', 'scan'].includes(phase);
  document.body.classList.toggle('in-ar', inAR);
  show('intro', phase === 'idle');
  show('photo-mode', phase.startsWith('photo'));
  show('photo-capture', phase === 'photo');
  show('photo-edit', phase === 'photo_ref' || phase === 'photo_obj');
  show('crosshair', phase === 'plane');
  show('aim', phase === 'aim' || phase === 'scan');
  show('scan-controls', inAR);
  show('scan-btn', phase === 'aim');
  show('progress', phase === 'scan');
}

function readAimRect() {
  const r = $('aim').getBoundingClientRect();
  return { x0: r.left / innerWidth, y0: r.top / innerHeight, x1: r.right / innerWidth, y1: r.bottom / innerHeight };
}

// ---------------------------------------------------------------- AR
async function startAR() {
  resetState();
  $('result').replaceChildren();
  show('preview', false);
  show('photo-step', false);
  try {
    state.xr = await startSession({ overlayRoot: $('overlay'), onFrame, onSelect, onEnd });
  } catch (e) {
    log.error('xr_start_failed', { name: e.name, message: e.message });
    setStatus(`AR을 시작하지 못했습니다: ${e.message}`);
    return;
  }
  setPhase('plane', '물체 옆 바닥이나 책상 면을 가운데 원으로 비추고, 원이 초록색이 되면 화면을 탭하세요.');
}

function onSelect() {
  if (state.phase !== 'plane') return;
  if (!state.hit) {
    log.warn('plane_tap_without_hit');
    setStatus('아직 면을 찾지 못했습니다. 폰을 천천히 움직여 원이 초록색이 될 때 탭하세요.');
    return;
  }
  state.basis = planeBasis(state.hit.position, state.hit.normal);
  log.info('plane_set', { position: state.hit.position.map((v) => +v.toFixed(3)), normal: state.basis.n.map((v) => +v.toFixed(3)) });
  setPhase('aim', '측정할 물체를 점선 사각형 안에 넣고 [스캔 시작]을 누르세요.');
}

function startScan() {
  state.measurementId = log.makeId();
  log.setMeasurement(state.measurementId);
  state.aimRect = readAimRect();
  state.scanStart = performance.now();
  log.info('scan_start', { aimRect: state.aimRect, config: CONFIG });
  setPhase('scan', '물체를 사각형 안에 둔 채로 주위를 천천히 반 바퀴 도세요.');
}

function onFrame({ frame, view, hit, gl, glBinding }) {
  state.frameCount++;
  state.statsFrames++;
  if (state.phase === 'plane') {
    state.hit = hit;
    $('crosshair').classList.toggle('found', !!hit);
  }

  if (state.phase === 'scan' && view) {
    if (!state.captureTried) {
      state.captureTried = true;
      const capture = captureCameraImage(gl, glBinding, view);
      if (capture?.imageData) {
        state.capture = capture;
        log.info('camera_captured', { width: capture.imageData.width, height: capture.imageData.height });
      } else {
        log.warn('camera_capture_failed', { reason: capture?.failed || 'camera-access unavailable' });
      }
    }
    const sample = sampleDepthPoints(frame, view, state.aimRect, CONFIG);
    state.depth.valid += sample.valid;
    state.depth.total += sample.total;
    if (sample.total) state.depth.framesWithDepth++;
    else {
      state.depth.framesNoDepth++;
      state.depth.lastError = sample.error;
    }
    state.cloud.add(sample.points);

    const elapsed = performance.now() - state.scanStart;
    $('progress-bar').style.width = `${Math.min(100, (elapsed / CONFIG.scanMs) * 100)}%`;
    if (elapsed >= CONFIG.scanMs) finishScan();
  }

  const now = performance.now();
  if (now - state.lastStatsAt >= CONFIG.statsEveryMs) {
    const fps = state.lastStatsAt ? Math.round((state.statsFrames * 1000) / (now - state.lastStatsAt)) : null;
    log.debug('frame_stats', {
      phase: state.phase, fps, hit: !!hit, points: state.cloud.count,
      depthValidRatio: state.depth.total ? +(state.depth.valid / state.depth.total).toFixed(2) : null,
      framesNoDepth: state.depth.framesNoDepth, depthError: state.depth.lastError,
    });
    state.lastStatsAt = now;
    state.statsFrames = 0;
  }
}

function onEnd() {
  if (['plane', 'aim', 'scan'].includes(state.phase)) {
    log.warn('xr_ended_early', { phase: state.phase });
    setPhase('idle', 'AR이 종료되었습니다. 다시 시작하려면 [측정 시작]을 누르세요.');
  }
}

async function finishScan() {
  setPhase('compute', '측정값을 계산하는 중…');
  log.info('scan_done', { points: state.cloud.count, depth: state.depth, frames: state.frameCount });
  await state.xr.end();
  try {
    await processMeasurement();
  } catch (e) {
    log.error('process_failed', { message: e.message, stack: e.stack });
    showRetry(`처리 중 오류가 났습니다: ${e.message}`);
  }
}

// ---------------------------------------------------------------- 측정 → 추론
function waitForPhoto() {
  show('photo-step');
  return new Promise((resolve) => {
    $('photo-input').onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      show('photo-step', false);
      log.info('photo_selected', { type: file.type, kb: Math.round(file.size / 1024) });
      resolve(await imageFromFile(file));
    };
  });
}

/** ctx.volumeFor(category): 측정 방식에 따라 품목별로 쓸 부피(L) */
function makeItem(categoryId, materialId, confidence, ctx, vlmSizePlausible, isTop, source) {
  const category = catalog.byCategory[categoryId];
  const material = catalog.byMaterial[materialId] || catalog.byMaterial[category.default_material];
  const volumeL = ctx.volumeFor(category);
  const weight = estimateWeight(volumeL, category, material);
  const check = checkCandidate({ dimsCm: ctx.dimsCm, weight, category, materialId: material.id, vlmSizePlausible, isTop });
  return { category, material, confidence, weight, check, source, volumeL };
}

async function processMeasurement() {
  const t0 = performance.now();
  const points = state.cloud.toArray();
  const m = analyzeObject(points, state.basis);
  log.info('measure_result', {
    ok: m.ok, reason: m.reason, ms: Math.round(performance.now() - t0), stats: m.stats,
    dims_cm: m.dims_m?.map((d) => +(d * 100).toFixed(1)), volume_l: m.volume_m3 ? +(m.volume_m3 * 1000).toFixed(3) : null,
  });
  if (!m.ok) {
    showRetry('물체를 찾지 못했습니다. 물체가 사각형 안에 있는지, 바닥면을 제대로 탭했는지 확인하고 다시 측정해 주세요.');
    return;
  }

  const dimsCm = m.dims_m.map((d) => d * 100);
  const volumeL = m.volume_m3 * 1000;
  const confidence = measurementConfidence(m.stats, state.depth);
  log.info('measure_confidence', confidence);
  setStatus(`측정: ${formatDims(dimsCm)}, 부피 ${volumeL.toFixed(2)} L (신뢰도 ${confidence.level})`);

  let capture = state.capture;
  if (!capture) {
    setStatus('사진을 한 장 찍어 주세요.');
    capture = await waitForPhoto();
  }
  await identifyAndPick({
    mode: 'ar', dimsCm, volumeL, volumeFor: () => volumeL,
    volumeNote: '물체 아래 빈 공간 포함', confidence, capture, corners: m.corners,
    stats: { ...m.stats, depth: state.depth, validRatio: confidence.validRatio },
  });
}

/** 두 측정 방식(AR·사진)이 공통으로 쓰는 단계: 시각 프롬프트 → VLM → 상식 검사 → 사용자 선택 */
async function identifyAndPick(ctx) {
  const prompt = makeVisualPrompt(ctx.capture, ctx.corners, ctx.dimsCm);
  log.info('visual_prompt', { mode: ctx.mode, boxDrawn: prompt.boxDrawn, crop: prompt.crop, size: prompt.size, kb: Math.round((prompt.dataUrl.length * 3) / 4 / 1024) });
  $('preview').src = prompt.dataUrl;
  show('preview');

  setPhase('identify', 'VLM이 물체를 확인하는 중…');
  let vlm;
  try {
    vlm = await api.identify({
      measurement_id: state.measurementId,
      measure_mode: ctx.mode,
      image: prompt.dataUrl,
      box_drawn: prompt.boxDrawn,
      dims_cm: ctx.dimsCm.map((d) => +d.toFixed(2)),
      volume_l: +ctx.volumeL.toFixed(4),
      measure_confidence: ctx.confidence.level,
      measure_stats: ctx.stats,
    });
    log.info('vlm_result', { candidates: vlm.candidates, size_plausible: vlm.size_plausible, latency_ms: vlm.latency_ms, problems: vlm.problems });
  } catch (e) {
    log.error('vlm_failed', { message: e.message });
    vlm = { candidates: [], size_plausible: null, note: '' };
    setStatus(`VLM 호출 실패: ${e.message}. 목록에서 직접 골라 주세요.`);
  }
  ctx.vlm = vlm;

  const items = vlm.candidates.map((c, i) =>
    makeItem(c.category, c.material, c.confidence, ctx, vlm.size_plausible, i === 0, `vlm_rank_${i + 1}`));
  log.info('candidates_checked', {
    items: items.map((it) => ({
      category: it.category.id, material: it.material.id, weight_kg: [+it.check.final.lo.toFixed(3), +it.check.final.hi.toFixed(3)],
      adjusted: it.check.final.adjusted, flags: it.check.flags.map((f) => f.code),
    })),
  });

  setPhase('pick', '후보 중 맞는 것을 골라 주세요.');
  const finish = (item, source) => showResult({ ...item, source }, ctx);
  renderCandidates($('result'), {
    items,
    categories: catalog.categories,
    note: vlm.note,
    onPick: finish,
    onManual: (categoryId) =>
      finish(makeItem(categoryId, null, 1, ctx, vlm.size_plausible, false, 'manual'), 'manual'),
  });
}

function showResult(item, ctx) {
  log.info('user_pick', {
    source: item.source, category: item.category.id, material: item.material.id, volume_l: +item.volumeL.toFixed(3),
    weight_kg: [+item.check.final.lo.toFixed(3), +item.check.final.hi.toFixed(3)], flags: item.check.flags.map((f) => f.code),
  });
  setPhase('done', '측정 완료');
  renderResult($('result'), {
    item,
    dimsCm: ctx.dimsCm,
    volumeL: item.volumeL,
    volumeNote: ctx.volumeNote,
    confidence: ctx.confidence,
    onRestart: ctx.mode === 'photo' ? startPhotoMode : startAR,
    onSave: async (groundTruth) => {
      await api.saveResult({
        measurement_id: state.measurementId,
        measure_mode: ctx.mode,
        dims_cm: ctx.dimsCm,
        volume_l: item.volumeL,
        measure_confidence: ctx.confidence,
        measure_stats: ctx.stats,
        vlm: { candidates: ctx.vlm.candidates, size_plausible: ctx.vlm.size_plausible, note: ctx.vlm.note },
        chosen: {
          source: item.source,
          category: item.category.id,
          material: item.material.id,
          weight_kg: [item.check.final.lo, item.check.final.hi],
          weight_raw_kg: [item.weight.lo, item.weight.hi],
          flags: item.check.flags.map((f) => f.code),
        },
        ground_truth: Object.keys(groundTruth).length ? groundTruth : null,
      });
      log.info('result_saved', { hasGroundTruth: Object.keys(groundTruth).length > 0 });
      log.flush();
    },
  });
}

function showRetry(message) {
  setPhase('idle', message);
}

// ---------------------------------------------------------------- 사진 모드 (WebXR이 없는 기기: 아이폰 등)
// 물체 옆 바닥에 A4 용지나 카드를 놓고 한 장 찍은 뒤, 기준물 꼭짓점과 물체 모서리를 직접 맞춥니다.
const shapeFactor = (category) => (category.shape === 'cylinder' ? Math.PI / 4 : 1);
let photo = null;

function startPhotoMode() {
  resetState();
  photo?.editor?.destroy();
  photo = null;
  $('result').replaceChildren();
  show('preview', false);
  $('photo-mode-input').value = '';
  setPhase('photo', '물체와 기준물(A4 용지 등)이 함께 나오게 비스듬히 위에서 찍어 주세요.');
  log.info('photo_mode_start');
}

async function onPhotoFile(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const [focal35, canvas] = await Promise.all([readFocal35(file), loadPhoto(file, 1600)]);
    const refKey = $('ref-type').value;
    photo = {
      canvas, focal35, refKey, ref: REFERENCES[refKey], refPx: null,
      focalExif: focal35 ? focalPixelsFrom35(focal35, canvas.width, canvas.height) : null,
      focalPrior: focalPixelsFrom35(DEFAULT_FOCAL_35, canvas.width, canvas.height),
    };
    state.measurementId = log.makeId();
    log.setMeasurement(state.measurementId);
    log.info('photo_loaded', { type: file.type, kb: Math.round(file.size / 1024), size: [canvas.width, canvas.height], focal35, ref: refKey });
    setPhase('photo_ref');
    photo.editor = new PointEditor($('photo-canvas'), canvas);
    showRefStep();
  } catch (err) {
    log.error('photo_load_failed', { message: err.message });
    setStatus(`사진을 열지 못했습니다: ${err.message}`);
  }
}

function showRefStep() {
  const { canvas, ref } = photo;
  const W = canvas.width, H = canvas.height;
  const pts = photo.refPx || [[0.3 * W, 0.62 * H], [0.7 * W, 0.62 * H], [0.78 * W, 0.86 * H], [0.22 * W, 0.86 * H]];
  setPhase('photo_ref', `1/2단계: ${ref.ko}의 네 모서리에 노란 점을 맞추세요.`);
  $('photo-hint').textContent = `노란 점 4개를 ${ref.ko}의 네 모서리로 끌어 옮기세요. 끄는 동안 위에 확대경이 나옵니다. 굵은 선이 긴 변이면 좋지만, 반대여도 자동으로 판별합니다.`;
  $('photo-live').textContent = '';
  $('photo-back').textContent = '다시 찍기';
  $('photo-next').textContent = '다음';
  const color = '#ffd84d';
  photo.editor.onChange = null;
  photo.editor.set({
    points: pts.map(([x, y], i) => ({ id: `r${i}`, label: String(i + 1), x, y, color })),
    edges: [
      { a: 'r0', b: 'r1', color, width: 4, label: '긴 변' },
      { a: 'r1', b: 'r2', color }, { a: 'r2', b: 'r3', color }, { a: 'r3', b: 'r0', color },
    ],
  });
}

function showObjStep() {
  const W = photo.canvas.width, H = photo.canvas.height;
  setPhase('photo_obj', '2/2단계: 물체 바닥 모서리 세 곳과 꼭대기를 표시하세요.');
  $('photo-hint').textContent = 'A: 바닥에 닿은 앞쪽 모서리, B·C: A 양옆의 바닥 모서리, D: A 바로 위 꼭대기. 원통형 물체는 물체를 감싸는 상자를 떠올려 찍으세요.';
  $('photo-back').textContent = '이전';
  $('photo-next').textContent = '측정 완료';
  const cyan = '#4de1ff', pink = '#ff5fd2';
  photo.editor.set({
    points: [
      { id: 'A', label: 'A', x: 0.5 * W, y: 0.5 * H, color: cyan },
      { id: 'B', label: 'B', x: 0.66 * W, y: 0.44 * H, color: cyan },
      { id: 'C', label: 'C', x: 0.34 * W, y: 0.44 * H, color: cyan },
      { id: 'D', label: 'D', x: 0.5 * W, y: 0.28 * H, color: pink },
    ],
    edges: [{ a: 'A', b: 'B', color: cyan }, { a: 'A', b: 'C', color: cyan }, { a: 'A', b: 'D', color: pink, label: '높이' }],
    guides: [{ points: photo.refPx, closed: true, color: 'rgba(255,216,77,0.8)' }],
  });
  photo.editor.onChange = updatePhotoLive;
  updatePhotoLive();
}

function measurePhoto() {
  const e = photo.editor;
  return measureBox({
    size: [photo.canvas.width, photo.canvas.height], refPx: photo.refPx, ref: photo.ref,
    objPx: { b0: e.get('A'), b1: e.get('B'), b2: e.get('C'), top: e.get('D') },
    focalExif: photo.focalExif, focalPrior: photo.focalPrior,
  });
}

function updatePhotoLive() {
  const m = measurePhoto();
  if (!m.ok) {
    $('photo-live').textContent = '측정할 수 없습니다. 점 위치를 확인해 주세요.';
    return;
  }
  const c = photoConfidence(m.quality);
  $('photo-live').textContent = `${formatDims(m.dims_m.map((d) => d * 100))} · 신뢰도 ${c.level}${c.reasons.length ? ` (${c.reasons.join(', ')})` : ''}`;
}

function onPhotoNext() {
  if (state.phase === 'photo_ref') {
    const refPx = ['r0', 'r1', 'r2', 'r3'].map((id) => photo.editor.get(id));
    if (!isConvexQuad(refPx)) {
      setStatus('기준물 꼭짓점이 꼬였습니다. 네 점을 모서리를 따라 차례로 맞춰 주세요.');
      log.warn('photo_ref_not_convex', { refPx });
      return;
    }
    photo.refPx = refPx;
    log.info('photo_ref_set', { refPx: refPx.map((p) => p.map(Math.round)) });
    showObjStep();
  } else if (state.phase === 'photo_obj') {
    finishPhoto().catch((e) => {
      log.error('photo_process_failed', { message: e.message, stack: e.stack });
      showRetry(`처리 중 오류가 났습니다: ${e.message}`);
    });
  }
}

function onPhotoBack() {
  if (state.phase === 'photo_obj') showRefStep();
  else startPhotoMode();
}

async function finishPhoto() {
  const e = photo.editor;
  const m = measurePhoto();
  const objPx = Object.fromEntries(['A', 'B', 'C', 'D'].map((id) => [id, e.get(id).map(Math.round)]));
  if (!m.ok) {
    log.warn('photo_measure_failed', { reason: m.reason, objPx });
    setStatus('측정할 수 없습니다. 점 위치를 확인해 주세요.');
    return;
  }
  const dimsCm = m.dims_m.map((d) => d * 100);
  const boxL = m.boxVolume_m3 * 1000;
  const confidence = photoConfidence(m.quality);
  log.info('photo_measure', {
    dims_cm: dimsCm.map((d) => +d.toFixed(1)), box_volume_l: +boxL.toFixed(3), quality: m.quality, confidence, objPx,
  });
  const { width, height } = photo.canvas;
  const capture = { imageData: photo.canvas.getContext('2d').getImageData(0, 0, width, height), project: m.project };
  await identifyAndPick({
    mode: 'photo', dimsCm, volumeL: boxL, volumeFor: (category) => boxL * shapeFactor(category),
    volumeNote: '외곽 상자 기준, 원통형은 π/4 보정', confidence, capture, corners: m.corners,
    stats: { quality: m.quality, ref: photo.refKey, focal35: photo.focal35, objPx, refPx: photo.refPx.map((p) => p.map(Math.round)) },
  });
}

// ---------------------------------------------------------------- 시작
async function init() {
  log.initLogger($('log-panel'));
  resetState();
  $('log-toggle').addEventListener('click', () => $('log-panel').classList.toggle('hidden'));
  // AR 중 버튼을 눌러도 화면 탭(select)으로 처리되지 않게 막습니다.
  $('overlay').addEventListener('beforexrselect', (e) => {
    if (e.target.closest('button, input, select, label')) e.preventDefault();
  });
  $('start-btn').addEventListener('click', startAR);
  $('photo-start-btn').addEventListener('click', startPhotoMode);
  $('photo-mode-input').addEventListener('change', onPhotoFile);
  $('photo-next').addEventListener('click', onPhotoNext);
  $('photo-back').addEventListener('click', onPhotoBack);
  $('scan-btn').addEventListener('click', startScan);
  $('cancel-btn').addEventListener('click', async () => {
    log.info('user_cancel', { phase: state.phase });
    await state.xr?.end();
    setPhase('idle', '취소했습니다.');
  });

  try {
    const data = await api.fetchCatalog();
    catalog = {
      ...data,
      byCategory: Object.fromEntries(data.categories.map((c) => [c.id, c])),
      byMaterial: Object.fromEntries(data.materials.map((m) => [m.id, m])),
    };
    log.info('catalog_loaded', { categories: data.categories.length, materials: data.materials.length });
  } catch (e) {
    log.error('catalog_failed', { message: e.message });
    setStatus(`서버에서 품목 목록을 받지 못했습니다: ${e.message}`);
    return;
  }

  $('photo-start-btn').disabled = false;
  const support = await checkSupport();
  log.info('xr_support', support);
  if (!support.ok) {
    setStatus(`${support.reason} 대신 [사진으로 측정]을 쓸 수 있습니다.`);
    return;
  }
  $('start-btn').disabled = false;
  setStatus('준비됐습니다. [측정 시작]을 누르세요.');
}

init();
