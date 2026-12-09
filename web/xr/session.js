// WebXR(=ARCore) 세션: hit-test(평면), depth-sensing(미터 깊이), camera-access(사진).
import { info, warn, error } from '../log/logger.js';

export async function checkSupport() {
  if (!navigator.xr) {
    return { ok: false, reason: '이 브라우저는 WebXR을 지원하지 않습니다. Android Chrome에서 열어 주세요.' };
  }
  const ar = await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
  if (!ar) {
    return { ok: false, reason: 'AR을 지원하지 않는 기기입니다. ARCore 지원 기기인지, Google Play AR 서비스가 설치됐는지 확인해 주세요.' };
  }
  return { ok: true };
}

export async function startSession({ overlayRoot, onFrame, onSelect, onEnd }) {
  const session = await navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test', 'depth-sensing', 'dom-overlay'],
    optionalFeatures: ['camera-access'],
    domOverlay: { root: overlayRoot },
    depthSensing: {
      usagePreference: ['cpu-optimized'],
      dataFormatPreference: ['luminance-alpha', 'float32'],
    },
  });

  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { xrCompatible: true, alpha: true })
    || canvas.getContext('webgl', { xrCompatible: true, alpha: true });
  session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });

  const refSpace = await session.requestReferenceSpace('local');
  const viewerSpace = await session.requestReferenceSpace('viewer');
  const hitSource = await session.requestHitTestSource({ space: viewerSpace });

  const features = session.enabledFeatures ? [...session.enabledFeatures] : null;
  const cameraAccess = typeof XRWebGLBinding !== 'undefined' && (!features || features.includes('camera-access'));
  const glBinding = cameraAccess ? new XRWebGLBinding(session, gl) : null;
  info('xr_session_started', {
    features,
    depthUsage: session.depthUsage,
    depthFormat: session.depthDataFormat,
    cameraAccess,
    webgl2: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
  });
  if (!cameraAccess) warn('camera_access_unavailable', { note: '스캔 후 사진을 따로 찍도록 안내합니다' });

  let ended = false;
  session.addEventListener('select', (e) => onSelect?.(e));
  session.addEventListener('end', () => {
    ended = true;
    hitSource.cancel?.();
    info('xr_session_ended');
    onEnd?.();
  });

  const loop = (time, frame) => {
    if (ended) return;
    session.requestAnimationFrame(loop);
    const layer = session.renderState.baseLayer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const pose = frame.getViewerPose(refSpace);
    const view = pose ? pose.views[0] : null;
    let hit = null;
    const results = frame.getHitTestResults(hitSource);
    if (results.length) {
      const hitPose = results[0].getPose(refSpace);
      if (hitPose) {
        const m = hitPose.transform.matrix;
        // hit-test 결과 포즈의 y축이 표면 법선입니다.
        hit = { position: [m[12], m[13], m[14]], normal: [m[4], m[5], m[6]] };
      }
    }
    try {
      onFrame({ time, frame, view, hit, gl, glBinding });
    } catch (e) {
      error('frame_handler_error', { message: e.message, stack: e.stack });
    }
  };
  session.requestAnimationFrame(loop);

  return { session, end: () => (ended ? Promise.resolve() : session.end()) };
}
