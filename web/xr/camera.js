// 사진 얻기: WebXR camera-access 텍스처를 읽거나, 안 되면 파일 선택(카메라 앱)으로 받습니다.

export function captureCameraImage(gl, glBinding, view) {
  if (!glBinding || !view?.camera) return null;
  const texture = glBinding.getCameraImage(view.camera);
  const w = view.camera.width;
  const h = view.camera.height;
  const previous = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  let pixels = null;
  if (complete) {
    pixels = new Uint8ClampedArray(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, previous);
  gl.deleteFramebuffer(fb);
  if (!pixels) return { failed: 'framebuffer_incomplete' };

  // WebGL은 아래쪽부터 읽으므로 위아래를 뒤집습니다.
  const flipped = new Uint8ClampedArray(pixels.length);
  const row = w * 4;
  for (let y = 0; y < h; y++) flipped.set(pixels.subarray(y * row, (y + 1) * row), (h - 1 - y) * row);

  return {
    imageData: new ImageData(flipped, w, h),
    projMatrix: Float32Array.from(view.projectionMatrix),
    viewInv: Float32Array.from(view.transform.inverse.matrix), // 월드 → 카메라
    source: 'camera-access',
  };
}

export async function imageFromFile(file, maxSide = 1280) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return {
    imageData: ctx.getImageData(0, 0, canvas.width, canvas.height),
    projMatrix: null,
    viewInv: null,
    source: 'file',
  };
}
