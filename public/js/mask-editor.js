const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/**
 * Mask editor: shows a preview image with a tinted mask overlay on top.
 * Supports brush, box select and eraser (mouse, pen and touch), undo, clear,
 * pasting an AI-detected mask, and exporting a pure black/white PNG mask at
 * the natural resolution of the image.
 */
export class MaskEditor {
  constructor({ display, overlay, onChange }) {
    this.display = display;
    this.dctx = display.getContext('2d');
    this.overlay = overlay;
    this.octx = overlay.getContext('2d');
    this.mask = document.createElement('canvas');
    this.mctx = this.mask.getContext('2d');
    this.small = null;
    this.natW = 0;
    this.natH = 0;
    this.dispW = 0;
    this.dispH = 0;
    this.ops = [];
    this.tool = 'brush';
    this.brushPx = 36; // brush size in CSS pixels on the preview
    this.drawing = null; // null | 'stroke' | 'box'
    this.activePointer = null;
    this.boxStart = null;
    this.lastEmit = 0;
    this.onChange = onChange || (() => {});

    this.overlay.addEventListener('pointerdown', (e) => this.onDown(e));
    this.overlay.addEventListener('pointermove', (e) => this.onMove(e));
    this.overlay.addEventListener('pointerup', (e) => this.onUp(e));
    this.overlay.addEventListener('pointercancel', (e) => this.onUp(e));
    this.overlay.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  get active() {
    return this.natW > 0 && this.natH > 0;
  }

  async load(url) {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('Could not load the image preview.'));
      img.src = url;
    });
    this.natW = img.naturalWidth;
    this.natH = img.naturalHeight;
    if (!this.natW || !this.natH) throw new Error('The image has no size.');
    this.mask.width = this.natW;
    this.mask.height = this.natH;
    this.ops = [];
    this.drawing = null;
    this.boxStart = null;

    const scale = Math.min(1, 1800 / Math.max(this.natW, this.natH));
    this.dispW = Math.max(1, Math.round(this.natW * scale));
    this.dispH = Math.max(1, Math.round(this.natH * scale));
    this.display.width = this.dispW;
    this.display.height = this.dispH;
    this.display.style.maxWidth = `${this.dispW}px`;
    this.overlay.width = this.dispW;
    this.overlay.height = this.dispH;
    this.dctx.imageSmoothingEnabled = true;
    this.dctx.imageSmoothingQuality = 'high';
    this.dctx.clearRect(0, 0, this.dispW, this.dispH);
    this.dctx.drawImage(img, 0, 0, this.dispW, this.dispH);
    this.renderAll();
  }

  reset() {
    this.natW = 0;
    this.natH = 0;
    this.dispW = 0;
    this.dispH = 0;
    this.ops = [];
    this.drawing = null;
    this.boxStart = null;
    this.display.width = 1;
    this.display.height = 1;
    this.overlay.width = 1;
    this.overlay.height = 1;
    this.display.style.maxWidth = '';
  }

  setTool(tool) {
    this.tool = tool;
    this.overlay.style.cursor = tool === 'box' ? 'cell' : 'crosshair';
  }

  setBrush(px) {
    this.brushPx = clamp(Number(px) || 36, 2, 400);
  }

  toNat(e) {
    const r = this.overlay.getBoundingClientRect();
    const x = ((e.clientX - r.left) / Math.max(1, r.width)) * this.natW;
    const y = ((e.clientY - r.top) / Math.max(1, r.height)) * this.natH;
    return { x: clamp(x, 0, this.natW - 1), y: clamp(y, 0, this.natH - 1) };
  }

  onDown(e) {
    if (!this.active) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try {
      this.overlay.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    this.activePointer = e.pointerId;
    const p = this.toNat(e);

    if (this.tool === 'box') {
      this.drawing = 'box';
      this.boxStart = p;
      this.renderOverlay();
      this.drawBoxPreview(p, p);
      return;
    }

    const rect = this.overlay.getBoundingClientRect();
    const scale = this.natW / Math.max(1, rect.width);
    const op = {
      type: this.tool === 'eraser' ? 'eraser' : 'brush',
      size: this.brushPx * scale,
      points: [p],
    };
    this.ops.push(op);
    this.drawing = 'stroke';
    this.applyOp(op);
    this.renderOverlay();
    this.emit(true);
  }

  onMove(e) {
    if (!this.drawing || e.pointerId !== this.activePointer) return;
    e.preventDefault();
    const p = this.toNat(e);
    if (this.drawing === 'box') {
      this.renderOverlay();
      this.drawBoxPreview(this.boxStart, p);
      return;
    }
    const op = this.ops[this.ops.length - 1];
    if (!op) return;
    const last = op.points[op.points.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) < 0.6) return;
    op.points.push(p);
    this.applyOp(op, last, p);
    this.renderOverlay();
    this.emit(false);
  }

  onUp(e) {
    if (!this.drawing) return;
    if (e.pointerId !== undefined && e.pointerId !== this.activePointer) return;
    const p = this.toNat(e);
    if (this.drawing === 'box' && this.boxStart) {
      const a = this.boxStart;
      const x = Math.min(a.x, p.x);
      const y = Math.min(a.y, p.y);
      const w = Math.abs(p.x - a.x);
      const h = Math.abs(p.y - a.y);
      const minSize = Math.max(3, this.natW * 0.003);
      if (w >= minSize && h >= minSize) {
        const op = { type: 'box', x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
        this.ops.push(op);
        this.applyOp(op);
      }
    }
    this.drawing = null;
    this.activePointer = null;
    this.boxStart = null;
    try {
      this.overlay.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    this.renderOverlay();
    this.emit(true);
  }

  applyOp(op, from, to) {
    const ctx = this.mctx;
    ctx.save();
    if (op.type === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      ctx.strokeStyle = '#000';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#fff';
    }
    if (op.type === 'brush' || op.type === 'eraser') {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = op.size;
      if (from && to) {
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
      } else {
        const first = op.points[0];
        ctx.beginPath();
        ctx.arc(first.x, first.y, Math.max(0.5, op.size / 2), 0, Math.PI * 2);
        ctx.fill();
        if (op.points.length > 1) {
          ctx.beginPath();
          ctx.moveTo(op.points[0].x, op.points[0].y);
          for (let i = 1; i < op.points.length; i += 1) ctx.lineTo(op.points[i].x, op.points[i].y);
          ctx.stroke();
        }
      }
    } else if (op.type === 'box') {
      ctx.fillRect(op.x, op.y, op.w, op.h);
    } else if (op.type === 'paste' && op.canvas) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(op.canvas, 0, 0);
    }
    ctx.restore();
  }

  renderAll() {
    if (!this.active) return;
    const ctx = this.mctx;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.natW, this.natH);
    ctx.restore();
    for (const op of this.ops) this.applyOp(op);
    this.renderOverlay();
    this.emit(true);
  }

  renderOverlay() {
    if (!this.active) return;
    const o = this.octx;
    o.clearRect(0, 0, this.dispW, this.dispH);
    o.save();
    o.imageSmoothingEnabled = true;
    o.drawImage(this.mask, 0, 0, this.dispW, this.dispH);
    o.globalCompositeOperation = 'source-in';
    const g = o.createLinearGradient(0, 0, this.dispW, this.dispH);
    g.addColorStop(0, 'rgba(56, 225, 255, 0.62)');
    g.addColorStop(0.5, 'rgba(86, 140, 255, 0.62)');
    g.addColorStop(1, 'rgba(170, 120, 255, 0.66)');
    o.fillStyle = g;
    o.fillRect(0, 0, this.dispW, this.dispH);
    o.restore();
  }

  drawBoxPreview(a, b) {
    const k = this.dispW / this.natW;
    const x = Math.min(a.x, b.x) * k;
    const y = Math.min(a.y, b.y) * k;
    const w = Math.abs(b.x - a.x) * k;
    const h = Math.abs(b.y - a.y) * k;
    const o = this.octx;
    o.save();
    o.fillStyle = 'rgba(86, 170, 255, 0.3)';
    o.strokeStyle = '#a5ecff';
    o.lineWidth = 2;
    o.setLineDash([7, 5]);
    o.fillRect(x, y, w, h);
    o.strokeRect(x, y, w, h);
    o.restore();
  }

  undo() {
    if (!this.ops.length) return false;
    this.ops.pop();
    this.renderAll();
    return true;
  }

  clear() {
    if (!this.ops.length && !this.emitJustCleared) {
      this.emit(true);
      return;
    }
    this.ops = [];
    this.renderAll();
  }

  /** Paste a detected black/white mask PNG (from the server) into the mask. */
  async addMaskBlob(blob) {
    if (!this.active) return;
    const bitmap = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = this.natW;
    c.height = this.natH;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, this.natW, this.natH);
    if (typeof bitmap.close === 'function') bitmap.close();
    const img = ctx.getImageData(0, 0, this.natW, this.natH);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      d[i] = 255;
      d[i + 1] = 255;
      d[i + 2] = 255;
      d[i + 3] = lum >= 128 ? 255 : 0;
    }
    ctx.putImageData(img, 0, 0);
    const op = { type: 'paste', canvas: c };
    this.ops.push(op);
    this.applyOp(op);
    this.renderOverlay();
    this.emit(true);
  }

  /** Share of the image covered by the mask (0..1), measured on a small copy. */
  coverage() {
    if (!this.active) return 0;
    if (!this.small) this.small = document.createElement('canvas');
    const w = 96;
    const h = Math.max(8, Math.round((this.natH / this.natW) * w));
    this.small.width = w;
    this.small.height = h;
    const c = this.small.getContext('2d', { willReadFrequently: true });
    c.clearRect(0, 0, w, h);
    c.imageSmoothingEnabled = true;
    c.drawImage(this.mask, 0, 0, w, h);
    const d = c.getImageData(0, 0, w, h).data;
    let count = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 127) count += 1;
    return count / (w * h);
  }

  emit(force) {
    const now = performance.now();
    if (!force && now - this.lastEmit < 90) return;
    this.lastEmit = now;
    this.onChange({ coverage: this.coverage(), ops: this.ops.length });
  }

  /** Export the mask as a pure black/white PNG at natural resolution (255 = remove). */
  async toMaskBlob() {
    if (!this.active) throw new Error('No image is loaded.');
    const c = document.createElement('canvas');
    c.width = this.natW;
    c.height = this.natH;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.natW, this.natH);
    ctx.drawImage(this.mask, 0, 0);
    const img = ctx.getImageData(0, 0, this.natW, this.natH);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = d[i] >= 110 ? 255 : 0;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return new Promise((resolve, reject) => {
      c.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not build the mask image. Try a smaller image.'));
      }, 'image/png');
    });
  }
}
