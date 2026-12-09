// 사진 위 점을 끌어 옮기는 편집기. 터치·마우스 공용이며, 끄는 동안 확대경을 보여 줍니다.

/** 사진 파일 → 긴 변이 maxSide 이하인 canvas. <img>를 거쳐 EXIF 회전이 반영된 방향으로 그림 */
export async function loadPhoto(file, maxSide = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const HANDLE_CSS = 11;   // 점 반지름(CSS px)
const GRAB_CSS = 34;     // 이 거리 안을 누르면 점을 잡음(CSS px)
const LOUPE_CSS = 64;    // 확대경 반지름(CSS px)
const ZOOM = 3;

export class PointEditor {
  /** @param image 사진이 그려진 canvas (원본 픽셀 좌표 = 점 좌표) */
  constructor(canvas, image) {
    this.canvas = canvas;
    this.image = image;
    this.ctx = canvas.getContext('2d');
    this.points = [];
    this.edges = [];
    this.guides = [];   // 움직일 수 없는 참고선(앞 단계에서 지정한 기준물 등)
    this.drag = null;
    this.onChange = null;
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize);
    this.resize();
  }

  destroy() {
    window.removeEventListener('resize', this.onResize);
  }

  set({ points, edges = [], guides = [] }) {
    this.points = points.map((p) => ({ ...p }));
    this.edges = edges;
    this.guides = guides;
    this.draw();
  }

  get(id) {
    const p = this.points.find((q) => q.id === id);
    return [p.x, p.y];
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = this.canvas.clientWidth || this.canvas.parentElement.clientWidth;
    const cssHeight = (cssWidth * this.image.height) / this.image.width;
    this.canvas.style.height = `${cssHeight}px`;
    this.canvas.width = Math.round(cssWidth * dpr);
    this.canvas.height = Math.round(cssHeight * dpr);
    this.scale = this.canvas.width / this.image.width;     // 사진 px → 캔버스 px
    this.cssToImage = this.image.width / cssWidth;          // CSS px → 사진 px
    this.dpr = dpr;
    this.draw();
  }

  toImage(e) {
    const r = this.canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * (this.image.width / r.width), (e.clientY - r.top) * (this.image.height / r.height)];
  }

  down(e) {
    const [x, y] = this.toImage(e);
    let best = null;
    let bestDist = GRAB_CSS * this.cssToImage;
    for (const p of this.points) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestDist) { best = p; bestDist = d; }
    }
    if (!best) return;
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    // 손가락이 점을 가리지 않도록 점은 손가락의 '이동량'만큼만 따라 움직임
    this.drag = { point: best, start: [x, y], origin: [best.x, best.y] };
    this.draw();
  }

  move(e) {
    if (!this.drag) return;
    const [x, y] = this.toImage(e);
    const { point, start, origin } = this.drag;
    point.x = Math.min(this.image.width, Math.max(0, origin[0] + x - start[0]));
    point.y = Math.min(this.image.height, Math.max(0, origin[1] + y - start[1]));
    this.draw();
    this.onChange?.();
  }

  up() {
    if (!this.drag) return;
    this.drag = null;
    this.draw();
    this.onChange?.();
  }

  draw() {
    const { ctx, scale } = this;
    const px = (v) => v * this.dpr; // CSS px → 캔버스 px
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.image, 0, 0, this.canvas.width, this.canvas.height);
    const S = ([x, y]) => [x * scale, y * scale];

    for (const g of this.guides) {
      ctx.strokeStyle = g.color || 'rgba(255,255,255,0.6)';
      ctx.lineWidth = px(2);
      ctx.setLineDash([px(6), px(4)]);
      ctx.beginPath();
      g.points.forEach((p, i) => (i ? ctx.lineTo(...S(p)) : ctx.moveTo(...S(p))));
      if (g.closed) ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const byId = Object.fromEntries(this.points.map((p) => [p.id, p]));
    ctx.font = `bold ${px(13)}px sans-serif`;
    for (const e of this.edges) {
      const a = S([byId[e.a].x, byId[e.a].y]);
      const b = S([byId[e.b].x, byId[e.b].y]);
      ctx.strokeStyle = e.color;
      ctx.lineWidth = px(e.width || 2);
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.stroke();
      if (e.label) {
        ctx.fillStyle = e.color;
        ctx.fillText(e.label, (a[0] + b[0]) / 2 + px(6), (a[1] + b[1]) / 2 - px(6));
      }
    }

    for (const p of this.points) {
      const [x, y] = S([p.x, p.y]);
      ctx.beginPath();
      ctx.arc(x, y, px(HANDLE_CSS), 0, Math.PI * 2);
      ctx.fillStyle = this.drag?.point === p ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.25)';
      ctx.fill();
      ctx.lineWidth = px(2);
      ctx.strokeStyle = p.color;
      ctx.stroke();
      ctx.fillStyle = p.color;
      ctx.fillRect(x - px(1), y - px(1), px(2), px(2));
      ctx.fillText(p.label, x + px(HANDLE_CSS + 3), y - px(HANDLE_CSS));
    }

    if (this.drag) this.drawLoupe(this.drag.point);
  }

  drawLoupe(p) {
    const { ctx } = this;
    const r = LOUPE_CSS * this.dpr;
    const [px, py] = [p.x * this.scale, p.y * this.scale];
    // 점과 반대쪽 위 모서리에 확대경을 띄움
    const cx = px < this.canvas.width / 2 ? this.canvas.width - r - 8 : r + 8;
    const cy = r + 8;
    const src = (LOUPE_CSS / ZOOM) * this.cssToImage;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(this.image, p.x - src, p.y - src, src * 2, src * 2, cx - r, cy - r, r * 2, r * 2);
    ctx.restore();
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 2 * this.dpr;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.moveTo(cx - r * 0.3, cy);
    ctx.lineTo(cx + r * 0.3, cy);
    ctx.moveTo(cx, cy - r * 0.3);
    ctx.lineTo(cx, cy + r * 0.3);
    ctx.stroke();
  }
}
