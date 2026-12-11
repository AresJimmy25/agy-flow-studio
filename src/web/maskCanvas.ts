export type MaskToolMode = 'brush' | 'eraser';

export class MaskCanvasController {
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly drawCanvas: HTMLCanvasElement;
  private readonly cursorEl: HTMLElement;
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly drawCtx: CanvasRenderingContext2D;

  // Offscreen native-resolution mask canvas: transparent = keep, opaque red = edit
  private maskCanvas: HTMLCanvasElement;
  private maskCtx: CanvasRenderingContext2D;

  private naturalWidth = 0;
  private naturalHeight = 0;
  private displayScale = 1;

  private tool: MaskToolMode = 'brush';
  private brushRadius = 38; // in screen pixels
  private isDrawing = false;
  private lastPt: { x: number; y: number } | null = null;
  private undoStack: ImageData[] = [];
  private hasStrokes = false;

  private onChange?: (hasMask: boolean) => void;

  constructor(
    baseCanvas: HTMLCanvasElement,
    drawCanvas: HTMLCanvasElement,
    cursorEl: HTMLElement,
    onChange?: (hasMask: boolean) => void
  ) {
    this.baseCanvas = baseCanvas;
    this.drawCanvas = drawCanvas;
    this.cursorEl = cursorEl;
    this.onChange = onChange;

    const bCtx = baseCanvas.getContext('2d');
    const dCtx = drawCanvas.getContext('2d');
    if (!bCtx || !dCtx) throw new Error('Canvas 2D context unavailable');
    this.baseCtx = bCtx;
    this.drawCtx = dCtx;

    this.maskCanvas = document.createElement('canvas');
    const mCtx = this.maskCanvas.getContext('2d', { willReadFrequently: true });
    if (!mCtx) throw new Error('Offscreen Canvas 2D context unavailable');
    this.maskCtx = mCtx;

    this.bindEvents();
  }

  setTool(tool: MaskToolMode): void {
    this.tool = tool;
    this.cursorEl.dataset.tool = tool;
  }

  setBrushRadius(radius: number): void {
    this.brushRadius = Math.max(6, Math.min(160, Math.round(radius)));
    this.updateCursorSize();
  }

  getBrushRadius(): number {
    return this.brushRadius;
  }

  hasMask(): boolean {
    return this.hasStrokes;
  }

  loadImage(img: HTMLImageElement, maxWidth: number, maxHeight: number): void {
    this.naturalWidth = img.naturalWidth || img.width || 1024;
    this.naturalHeight = img.naturalHeight || img.height || 1024;

    const fitW = Math.max(240, maxWidth - 36);
    const fitH = Math.max(200, maxHeight - 68);
    const scale = Math.min(fitW / this.naturalWidth, fitH / this.naturalHeight, 1);
    this.displayScale = scale;

    const viewW = Math.max(1, Math.round(this.naturalWidth * scale));
    const viewH = Math.max(1, Math.round(this.naturalHeight * scale));

    this.baseCanvas.width = viewW;
    this.baseCanvas.height = viewH;
    this.drawCanvas.width = viewW;
    this.drawCanvas.height = viewH;

    this.baseCtx.clearRect(0, 0, viewW, viewH);
    this.baseCtx.drawImage(img, 0, 0, viewW, viewH);

    // Keep offscreen mask capped at 2048px longest side to stay fast and crisp
    const maskScale = Math.min(1, 2048 / Math.max(this.naturalWidth, this.naturalHeight));
    this.maskCanvas.width = Math.max(1, Math.round(this.naturalWidth * maskScale));
    this.maskCanvas.height = Math.max(1, Math.round(this.naturalHeight * maskScale));
    this.maskCtx.clearRect(0, 0, this.maskCanvas.width, this.maskCanvas.height);

    this.undoStack = [];
    this.hasStrokes = false;
    this.renderOverlay();
    this.onChange?.(false);
  }

  clear(): void {
    if (!this.maskCanvas.width || !this.maskCanvas.height) return;
    this.pushUndo();
    this.maskCtx.clearRect(0, 0, this.maskCanvas.width, this.maskCanvas.height);
    this.hasStrokes = false;
    this.renderOverlay();
    this.onChange?.(false);
  }

  invert(): void {
    if (!this.maskCanvas.width || !this.maskCanvas.height) return;
    this.pushUndo();
    const imgData = this.maskCtx.getImageData(0, 0, this.maskCanvas.width, this.maskCanvas.height);
    const d = imgData.data;
    let anyPainted = false;
    for (let i = 0; i < d.length; i += 4) {
      const painted = d[i + 3] > 20;
      if (painted) {
        d[i] = 0;
        d[i + 1] = 0;
        d[i + 2] = 0;
        d[i + 3] = 0;
      } else {
        d[i] = 244;
        d[i + 1] = 63;
        d[i + 2] = 94;
        d[i + 3] = 255;
        anyPainted = true;
      }
    }
    this.maskCtx.putImageData(imgData, 0, 0);
    this.hasStrokes = anyPainted;
    this.renderOverlay();
    this.onChange?.(anyPainted);
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.maskCtx.putImageData(prev, 0, 0);
    this.hasStrokes = this.computeHasPaintedPixels();
    this.renderOverlay();
    this.onChange?.(this.hasStrokes);
    return true;
  }

  exportBinaryMaskPng(): string | null {
    if (!this.hasStrokes || !this.maskCanvas.width || !this.maskCanvas.height) return null;
    const out = document.createElement('canvas');
    out.width = this.maskCanvas.width;
    out.height = this.maskCanvas.height;
    const ctx = out.getContext('2d');
    if (!ctx) return null;

    // Pure black background (keep)
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, out.width, out.height);

    // Pure white for painted mask pixels (edit region)
    const src = this.maskCtx.getImageData(0, 0, out.width, out.height);
    const dst = ctx.getImageData(0, 0, out.width, out.height);
    for (let i = 0; i < src.data.length; i += 4) {
      if (src.data[i + 3] > 20) {
        dst.data[i] = 255;
        dst.data[i + 1] = 255;
        dst.data[i + 2] = 255;
        dst.data[i + 3] = 255;
      }
    }
    ctx.putImageData(dst, 0, 0);
    return out.toDataURL('image/png');
  }

  private pushUndo(): void {
    if (!this.maskCanvas.width || !this.maskCanvas.height) return;
    try {
      const snap = this.maskCtx.getImageData(0, 0, this.maskCanvas.width, this.maskCanvas.height);
      this.undoStack.push(snap);
      if (this.undoStack.length > 25) {
        this.undoStack.shift();
      }
    } catch {
      // ignore
    }
  }

  private computeHasPaintedPixels(): boolean {
    const data = this.maskCtx.getImageData(0, 0, this.maskCanvas.width, this.maskCanvas.height).data;
    for (let i = 3; i < data.length; i += 16) {
      if (data[i] > 20) return true;
    }
    return false;
  }

  private toMaskCoords(e: PointerEvent): { x: number; y: number } {
    const rect = this.drawCanvas.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
    return {
      x: rx * this.maskCanvas.width,
      y: ry * this.maskCanvas.height,
    };
  }

  private paintSegment(from: { x: number; y: number }, to: { x: number; y: number }): void {
    const rect = this.drawCanvas.getBoundingClientRect();
    const scaleToMask = this.maskCanvas.width / Math.max(1, rect.width);
    const radiusMask = this.brushRadius * scaleToMask;

    this.maskCtx.save();
    this.maskCtx.lineCap = 'round';
    this.maskCtx.lineJoin = 'round';
    this.maskCtx.lineWidth = radiusMask * 2;
    if (this.tool === 'eraser') {
      this.maskCtx.globalCompositeOperation = 'destination-out';
      this.maskCtx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      this.maskCtx.globalCompositeOperation = 'source-over';
      this.maskCtx.strokeStyle = 'rgba(244,63,94,1)';
    }
    this.maskCtx.beginPath();
    this.maskCtx.moveTo(from.x, from.y);
    this.maskCtx.lineTo(to.x, to.y);
    this.maskCtx.stroke();
    this.maskCtx.restore();
    this.renderOverlay();
  }

  private renderOverlay(): void {
    this.drawCtx.clearRect(0, 0, this.drawCanvas.width, this.drawCanvas.height);
    this.drawCtx.save();
    this.drawCtx.globalAlpha = 0.52;
    this.drawCtx.drawImage(this.maskCanvas, 0, 0, this.drawCanvas.width, this.drawCanvas.height);
    this.drawCtx.restore();
  }

  private updateCursorSize(): void {
    const d = this.brushRadius * 2;
    this.cursorEl.style.width = `${d}px`;
    this.cursorEl.style.height = `${d}px`;
  }

  private bindEvents(): void {
    this.drawCanvas.addEventListener('pointerenter', () => {
      this.updateCursorSize();
      this.cursorEl.classList.remove('hidden');
    });

    this.drawCanvas.addEventListener('pointerleave', () => {
      this.cursorEl.classList.add('hidden');
    });

    this.drawCanvas.addEventListener('pointermove', (e) => {
      const rect = this.drawCanvas.getBoundingClientRect();
      this.cursorEl.style.left = `${e.clientX - rect.left}px`;
      this.cursorEl.style.top = `${e.clientY - rect.top}px`;

      if (!this.isDrawing || !this.lastPt) return;
      const pt = this.toMaskCoords(e);
      this.paintSegment(this.lastPt, pt);
      this.lastPt = pt;
    });

    this.drawCanvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.drawCanvas.setPointerCapture(e.pointerId);
      this.pushUndo();
      this.isDrawing = true;
      const pt = this.toMaskCoords(e);
      this.lastPt = pt;
      this.paintSegment(pt, { x: pt.x + 0.01, y: pt.y + 0.01 });
    });

    const endStroke = () => {
      if (!this.isDrawing) return;
      this.isDrawing = false;
      this.lastPt = null;
      this.hasStrokes = this.computeHasPaintedPixels();
      this.onChange?.(this.hasStrokes);
    };

    this.drawCanvas.addEventListener('pointerup', endStroke);
    this.drawCanvas.addEventListener('pointercancel', endStroke);
  }
}
