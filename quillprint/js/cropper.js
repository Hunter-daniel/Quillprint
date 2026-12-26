// Touch-friendly crop box: drag any edge, corner, or the middle.
const MIN = 44;
const GRAB = 28;
const PAD = 16;
const MAX_OUTPUT = 1900;

export class Cropper {
  constructor(canvas) {
    this.canvas = canvas;
    this.source = null;
    this.box = [0, 0, 1, 1]; // fractions of the image
    this.drag = null;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => (this.drag = null));
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  set(source, box = [0.04, 0.1, 0.96, 0.9]) {
    this.source = source;
    this.box = box.map((v) => Math.min(1, Math.max(0, v)));
    this.draw();
  }

  rotate() {
    const { source } = this;
    const turned = document.createElement('canvas');
    turned.width = source.height;
    turned.height = source.width;
    const g = turned.getContext('2d');
    g.translate(turned.width, 0);
    g.rotate(Math.PI / 2);
    g.drawImage(source, 0, 0);
    const [a, b, c, d] = this.box;
    this.set(turned, [1 - d, a, 1 - b, c]);
  }

  place() {
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    const k = Math.min((W - 2 * PAD) / this.source.width, (H - 2 * PAD) / this.source.height);
    const w = this.source.width * k;
    const h = this.source.height * k;
    return { x: (W - w) / 2, y: (H - h) / 2, w, h, W, H };
  }

  screenBox() {
    const p = this.place();
    const [a, b, c, d] = this.box;
    return { p, r: [p.x + a * p.w, p.y + b * p.h, p.x + c * p.w, p.y + d * p.h] };
  }

  down(event) {
    if (!this.source) return;
    const { r } = this.screenBox();
    const x = event.offsetX;
    const y = event.offsetY;
    const edges = [];
    if (y > r[1] - GRAB && y < r[3] + GRAB && Math.min(Math.abs(x - r[0]), Math.abs(x - r[2])) < GRAB) {
      edges.push(Math.abs(x - r[0]) < Math.abs(x - r[2]) ? 0 : 2);
    }
    if (x > r[0] - GRAB && x < r[2] + GRAB && Math.min(Math.abs(y - r[1]), Math.abs(y - r[3])) < GRAB) {
      edges.push(Math.abs(y - r[1]) < Math.abs(y - r[3]) ? 1 : 3);
    }
    const inside = x > r[0] && x < r[2] && y > r[1] && y < r[3];
    if (!edges.length && !inside) return;
    this.drag = { edges, x, y, r };
    this.canvas.setPointerCapture(event.pointerId);
  }

  move(event) {
    if (!this.drag) return;
    const { edges, r } = this.drag;
    const p = this.place();
    const lo = [p.x, p.y];
    const hi = [p.x + p.w, p.y + p.h];
    const delta = [event.offsetX - this.drag.x, event.offsetY - this.drag.y];
    const n = [...r];
    for (const axis of [0, 1]) {
      const min = Math.min(MIN, hi[axis] - lo[axis]);
      if (!edges.length) {
        const d = Math.min(hi[axis] - r[axis + 2], Math.max(lo[axis] - r[axis], delta[axis]));
        n[axis] += d;
        n[axis + 2] += d;
      }
      if (edges.includes(axis)) n[axis] = Math.max(lo[axis], Math.min(r[axis + 2] - min, r[axis] + delta[axis]));
      if (edges.includes(axis + 2)) n[axis + 2] = Math.min(hi[axis], Math.max(r[axis] + min, r[axis + 2] + delta[axis]));
    }
    this.box = [(n[0] - p.x) / p.w, (n[1] - p.y) / p.h, (n[2] - p.x) / p.w, (n[3] - p.y) / p.h];
    this.draw();
  }

  draw() {
    const { canvas } = this;
    if (!this.source || !canvas.clientWidth) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvas.clientWidth * dpr;
    canvas.height = canvas.clientHeight * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    const { p, r } = this.screenBox();
    g.drawImage(this.source, p.x, p.y, p.w, p.h);
    g.fillStyle = 'rgba(10, 14, 24, .62)';
    g.beginPath();
    g.rect(0, 0, p.W, p.H);
    g.rect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
    g.fill('evenodd');
    g.strokeStyle = '#f2c14e';
    g.lineWidth = 2;
    g.strokeRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
    g.fillStyle = '#f2c14e';
    for (const x of [r[0], r[2]]) {
      for (const y of [r[1], r[3]]) {
        g.beginPath();
        g.arc(x, y, 9, 0, 2 * Math.PI);
        g.fill();
      }
    }
  }

  /** The selection as ImageData, at a size the engine is happy with. */
  result() {
    const [a, b, c, d] = this.box;
    const w = (c - a) * this.source.width;
    const h = (d - b) * this.source.height;
    const k = Math.min(1, MAX_OUTPUT / Math.max(w, h));
    const out = document.createElement('canvas');
    out.width = Math.max(8, Math.round(w * k));
    out.height = Math.max(8, Math.round(h * k));
    const g = out.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(this.source, a * this.source.width, b * this.source.height, w, h, 0, 0, out.width, out.height);
    return g.getImageData(0, 0, out.width, out.height);
  }
}
