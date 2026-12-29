import type { ChartNote, LaneIndex, SlidePoint } from '../types/chart';
import type { EditorTool, SnapDivision, WaveformData } from '../types/editor';
import type { EditorStateStore } from './EditorStateStore';

export interface TimelineCallbacks {
  onPlayheadScrub: (timeMs: number) => void;
  onStatusHint: (text: string) => void;
}

const LANE_COLORS = ['#38bdf8', '#fbbf24', '#fbbf24', '#38bdf8'];

/**
 * High-DPI 4-Lane Vertical Touch Timeline Canvas for Mobile Landscape Track Editor.
 * - Renders vertical audio waveform synced directly to chart BPM & Offset
 * - Renders Bar / Beat / Sub-beat grid lines with Bar numbers
 * - Renders Tap notes, Hold trails + Release Caps, Curved Slide Ribbons + Point Handles,
 *   and white-gold Simultaneous Connecting Bars
 * - Supports effortless touch authoring: Tap placement, Drag-to-Hold, Drag-to-Slide,
 *   Drag handles to resize Hold/Slide, Select/Move, Erase swipe, and vertical scrolling
 */
export class TimelineCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private store: EditorStateStore;
  private cb: TimelineCallbacks;

  private waveform: WaveformData | null = null;
  private tool: EditorTool = 'tap';
  private snap: SnapDivision = 4;
  private pxPerSec = 175;
  private playheadMs = 0;

  // Layout geometry (updated on resize)
  private width = 400;
  private height = 300;
  private gutterLeft = 46; // Bar numbers
  private gutterRight = 24; // Quick scrub rail
  private playheadYRatio = 0.78; // Playhead line near bottom (matches gameplay reading direction!)

  // Interactive gesture state
  private activePointerId: number | null = null;
  private gestureMode: 'none' | 'scrub-rail' | 'pan' | 'draw-hold' | 'draw-slide' | 'drag-handle' | 'move-note' | 'erase' = 'none';
  private panStartY = 0;
  private panStartMs = 0;
  private draftLane: LaneIndex = 0;
  private draftStartMs = 0;
  private draftCurrentMs = 0;
  private draftSlidePoints: SlidePoint[] = [];
  private dragNoteId: string | null = null;
  private dragPointIdx = -1; // -1 = hold tail, >=0 = slide point index
  private dragOrigTimeMs = 0;

  constructor(canvas: HTMLCanvasElement, store: EditorStateStore, cb: TimelineCallbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.store = store;
    this.cb = cb;

    this.canvas.addEventListener('pointerdown', this.onPointerDown, { passive: false });
    window.addEventListener('pointermove', this.onPointerMove, { passive: false });
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
  }

  destroy(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
  }

  setWaveform(wf: WaveformData | null): void {
    this.waveform = wf;
    this.render();
  }

  setTool(tool: EditorTool): void {
    this.tool = tool;
    this.draftSlidePoints = [];
    this.render();
  }

  setSnap(snap: SnapDivision): void {
    this.snap = snap;
    this.render();
  }

  setZoom(pxPerSec: number): void {
    this.pxPerSec = Math.max(70, Math.min(420, pxPerSec));
    this.render();
  }

  getZoom(): number {
    return this.pxPerSec;
  }

  setPlayheadMs(ms: number): void {
    const dur = Math.max(1000, this.store.getChart().durationMs);
    this.playheadMs = Math.max(0, Math.min(dur, ms));
  }

  getPlayheadMs(): number {
    return this.playheadMs;
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(200, rect.width);
    this.height = Math.max(160, rect.height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  // --- Coordinate Helpers ---

  private getPlayheadY(): number {
    return this.height * this.playheadYRatio;
  }

  private getTrackLeft(): number {
    return this.gutterLeft;
  }

  private getTrackWidth(): number {
    return Math.max(120, this.width - this.gutterLeft - this.gutterRight);
  }

  private getLaneWidth(): number {
    return this.getTrackWidth() / 4;
  }

  private laneCenterX(lane: number): number {
    return this.getTrackLeft() + (lane + 0.5) * this.getLaneWidth();
  }

  private timeToY(timeMs: number): number {
    return this.getPlayheadY() - ((timeMs - this.playheadMs) / 1000) * this.pxPerSec;
  }

  private yToTime(y: number): number {
    return this.playheadMs + ((this.getPlayheadY() - y) / this.pxPerSec) * 1000;
  }

  private xToLane(x: number): LaneIndex | null {
    const left = this.getTrackLeft();
    const w = this.getTrackWidth();
    if (x < left || x > left + w) return null;
    const idx = Math.floor(((x - left) / w) * 4);
    return Math.max(0, Math.min(3, idx)) as LaneIndex;
  }

  // --- Rendering ---

  render(): void {
    const ctx = this.ctx;
    const chart = this.store.getChart();
    const left = this.getTrackLeft();
    const trackW = this.getTrackWidth();
    const laneW = this.getLaneWidth();
    const playY = this.getPlayheadY();

    // 1. Deep slate-ocean background (clean, eye-friendly, high contrast)
    ctx.fillStyle = '#0c1826';
    ctx.fillRect(0, 0, this.width, this.height);

    // Track surface
    ctx.fillStyle = '#112235';
    ctx.fillRect(left, 0, trackW, this.height);

    // Subtle alternating lane tint
    for (let l = 0; l < 4; l++) {
      ctx.fillStyle = l % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.008)';
      ctx.fillRect(left + l * laneW, 0, laneW, this.height);
    }

    const minVisibleMs = Math.max(0, this.yToTime(this.height + 24));
    const maxVisibleMs = Math.min(chart.durationMs + 1000, this.yToTime(-24));

    // 2. Vertical Audio Waveform centered behind the 4 lanes
    if (this.waveform && this.waveform.peaks.length > 0) {
      const { peaks, binsPerSecond } = this.waveform;
      const startBin = Math.max(0, Math.floor((minVisibleMs / 1000) * binsPerSecond));
      const endBin = Math.min(peaks.length - 1, Math.ceil((maxVisibleMs / 1000) * binsPerSecond));
      const centerX = left + trackW * 0.5;
      const maxHalfW = trackW * 0.44;

      ctx.fillStyle = 'rgba(56, 189, 248, 0.19)';
      const step = Math.max(1, Math.floor((endBin - startBin) / 480));
      for (let b = startBin; b <= endBin; b += step) {
        const ms = ((b + 0.5) / binsPerSecond) * 1000;
        const y = this.timeToY(ms);
        const amp = peaks[b] * maxHalfW;
        if (amp > 0.6) {
          ctx.fillRect(centerX - amp, y - 1, amp * 2, 2);
        }
      }
    }

    // 3. Beat / Bar / Sub-beat Grid Lines
    const beatMs = this.store.getBeatMs();
    const div = this.snap === 0 ? 4 : this.snap;
    const stepMs = beatMs / div;
    const firstStep = Math.floor((minVisibleMs - chart.offsetMs) / stepMs);
    const lastStep = Math.ceil((maxVisibleMs - chart.offsetMs) / stepMs);

    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let s = firstStep; s <= lastStep; s++) {
      const t = chart.offsetMs + s * stepMs;
      if (t < 0 || t > chart.durationMs + 500) continue;
      const y = this.timeToY(t);
      if (y < -10 || y > this.height + 10) continue;

      const isBar = ((s % (div * 4)) + div * 4) % (div * 4) === 0;
      const isBeat = ((s % div) + div) % div === 0;

      if (isBar) {
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.44)';
        ctx.lineWidth = 1.5;
      } else if (isBeat) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
        ctx.lineWidth = 1;
      } else {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.11)';
        ctx.lineWidth = 1;
      }

      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + trackW, y);
      ctx.stroke();

      if (isBar) {
        const barNum = Math.round(s / (div * 4)) + 1;
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(`B${barNum}`, left - 6, y);
      }
    }

    // Lane vertical dividers
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.2)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const x = left + i * laneW;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.height);
      ctx.stroke();
    }

    // 4. Simultaneous Connecting Bars (Garis Melintang)
    const groups: ChartNote[][] = [];
    for (const n of chart.notes) {
      if (n.timeMs < minVisibleMs - 300 || n.timeMs > maxVisibleMs + 300) continue;
      const last = groups[groups.length - 1];
      if (last && Math.abs(last[0].timeMs - n.timeMs) <= 1.5) last.push(n);
      else groups.push([n]);
    }
    ctx.strokeStyle = '#fef08a';
    ctx.lineWidth = 3;
    for (const grp of groups) {
      if (grp.length < 2) continue;
      const minL = Math.min(...grp.map((n) => n.lane));
      const maxL = Math.max(...grp.map((n) => n.lane));
      if (minL === maxL) continue;
      const y = this.timeToY(grp[0].timeMs);
      ctx.beginPath();
      ctx.moveTo(this.laneCenterX(minL), y);
      ctx.lineTo(this.laneCenterX(maxL), y);
      ctx.stroke();
    }

    // 5. Render Notes (Slide ribbons -> Hold bodies -> Heads/Taps)
    const selected = this.store.getSelectedIds();
    for (const n of chart.notes) {
      const endMs = n.endTimeMs ?? n.timeMs;
      if (endMs < minVisibleMs - 200 || n.timeMs > maxVisibleMs + 200) continue;
      const isSel = selected.has(n.id);

      if (n.type === 'slide') {
        this.drawSlideNote(ctx, n, isSel);
      } else if (n.type === 'hold') {
        this.drawHoldNote(ctx, n, isSel);
      } else {
        this.drawTapNote(ctx, n, isSel);
      }
    }

    // 6. Live Draft Preview while drawing Hold / Slide
    if (this.gestureMode === 'draw-hold') {
      const y0 = this.timeToY(Math.min(this.draftStartMs, this.draftCurrentMs));
      const y1 = this.timeToY(Math.max(this.draftStartMs, this.draftCurrentMs));
      const cx = this.laneCenterX(this.draftLane);
      ctx.fillStyle = 'rgba(52, 211, 153, 0.48)';
      ctx.fillRect(cx - laneW * 0.28, y1, laneW * 0.56, Math.max(6, y0 - y1));
      ctx.strokeStyle = '#6ee7b7';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - laneW * 0.28, y1, laneW * 0.56, Math.max(6, y0 - y1));
    } else if (this.gestureMode === 'draw-slide' && this.draftSlidePoints.length >= 2) {
      this.drawSlidePoints(ctx, this.draftSlidePoints, true);
    }

    // 7. Playhead / Perfect Judgment Line
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.fillRect(left, playY - 5, trackW, 10);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(left - 4, playY);
    ctx.lineTo(left + trackW + 4, playY);
    ctx.stroke();

    // Lane labels near bottom
    ctx.font = '700 10px "Outfit", sans-serif';
    ctx.textAlign = 'center';
    for (let l = 0; l < 4; l++) {
      ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
      ctx.fillText(`L${l + 1}`, this.laneCenterX(l), this.height - 10);
    }

    // 8. Right-side Quick Timeline Scrubber Rail
    const railX = this.width - this.gutterRight + 6;
    const railW = 12;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(this.width - this.gutterRight, 0, this.gutterRight, this.height);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.beginPath();
    ctx.roundRect(railX + 3, 10, 6, this.height - 20, 3);
    ctx.fill();

    // Mini note ticks on scrubber
    const dur = Math.max(1000, chart.durationMs);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.55)';
    for (let i = 0; i < chart.notes.length; i += Math.max(1, Math.floor(chart.notes.length / 180))) {
      const ny = this.height - 10 - (chart.notes[i].timeMs / dur) * (this.height - 20);
      ctx.fillRect(railX + 2, ny, 8, 1.5);
    }

    // Scrubber thumb
    const thumbY = this.height - 10 - (this.playheadMs / dur) * (this.height - 20);
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.roundRect(railX, thumbY - 9, railW, 18, 5);
    ctx.fill();
  }

  private drawTapNote(ctx: CanvasRenderingContext2D, n: ChartNote, selected: boolean): void {
    const laneW = this.getLaneWidth();
    const cx = this.laneCenterX(n.lane);
    const y = this.timeToY(n.timeMs);
    const w = laneW * 0.78;
    const h = 11;

    ctx.fillStyle = LANE_COLORS[n.lane];
    ctx.beginPath();
    ctx.roundRect(cx - w * 0.5, y - h * 0.5, w, h, 4);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - w * 0.36, y - 1.5, w * 0.72, 3);

    if (selected) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.strokeRect(cx - w * 0.5 - 3, y - h * 0.5 - 3, w + 6, h + 6);
    }
  }

  private drawHoldNote(ctx: CanvasRenderingContext2D, n: ChartNote, selected: boolean): void {
    const laneW = this.getLaneWidth();
    const cx = this.laneCenterX(n.lane);
    const y0 = this.timeToY(n.timeMs);
    const y1 = this.timeToY(n.endTimeMs ?? n.timeMs + 300);
    const w = laneW * 0.78;

    // Sustained energy body
    ctx.fillStyle = 'rgba(52, 211, 153, 0.45)';
    ctx.fillRect(cx - w * 0.34, y1, w * 0.68, Math.max(4, y0 - y1));
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cx - w * 0.34, y1, w * 0.68, Math.max(4, y0 - y1));

    // Head cap
    ctx.fillStyle = '#10b981';
    ctx.beginPath();
    ctx.roundRect(cx - w * 0.5, y0 - 6, w, 12, 4);
    ctx.fill();

    // Glowing Release Cap at tail end (draggable handle!)
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.roundRect(cx - w * 0.46, y1 - 5, w * 0.92, 10, 4);
    ctx.fill();

    if (selected) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - w * 0.5 - 3, y1 - 8, w + 6, y0 - y1 + 16);
    }
  }

  private drawSlideNote(ctx: CanvasRenderingContext2D, n: ChartNote, selected: boolean): void {
    const pts = n.points && n.points.length >= 2
      ? n.points
      : [
          { timeMs: n.timeMs, lane: n.lane },
          { timeMs: n.endTimeMs ?? n.timeMs + 400, lane: n.lane },
        ];
    this.drawSlidePoints(ctx, pts, selected);
  }

  private drawSlidePoints(ctx: CanvasRenderingContext2D, pts: SlidePoint[], highlight: boolean): void {
    const laneW = this.getLaneWidth();
    const halfW = laneW * 0.28;

    // Draw smooth S-curve ribbon polygon
    const leftEdge: Array<[number, number]> = [];
    const rightEdge: Array<[number, number]> = [];

    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s];
      const b = pts[s + 1];
      const ax = this.laneCenterX(a.lane);
      const bx = this.laneCenterX(b.lane);
      const ay = this.timeToY(a.timeMs);
      const by = this.timeToY(b.timeMs);
      const steps = 12;
      for (let i = s === 0 ? 0 : 1; i <= steps; i++) {
        const t = i / steps;
        const ease = t * t * (3 - 2 * t);
        const x = ax + (bx - ax) * ease;
        const y = ay + (by - ay) * t;
        leftEdge.push([x - halfW, y]);
        rightEdge.push([x + halfW, y]);
      }
    }

    ctx.fillStyle = highlight ? 'rgba(253, 164, 175, 0.72)' : 'rgba(251, 113, 133, 0.52)';
    ctx.beginPath();
    for (let i = 0; i < leftEdge.length; i++) {
      if (i === 0) ctx.moveTo(leftEdge[i][0], leftEdge[i][1]);
      else ctx.lineTo(leftEdge[i][0], leftEdge[i][1]);
    }
    for (let i = rightEdge.length - 1; i >= 0; i--) {
      ctx.lineTo(rightEdge[i][0], rightEdge[i][1]);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = highlight ? '#ffffff' : '#fb7185';
    ctx.lineWidth = highlight ? 2 : 1.5;
    ctx.stroke();

    // Control point nodes (draggable handles!)
    pts.forEach((p, idx) => {
      const x = this.laneCenterX(p.lane);
      const y = this.timeToY(p.timeMs);
      ctx.fillStyle = idx === 0 ? '#fb7185' : idx === pts.length - 1 ? '#fde047' : '#ffffff';
      ctx.beginPath();
      ctx.arc(x, y, idx === 0 || idx === pts.length - 1 ? 6.5 : 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
  }

  // --- Hit Testing & Pointer Gestures ---

  private hitTestHandle(x: number, y: number): { noteId: string; pointIdx: number } | null {
    const notes = this.store.getChart().notes;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      if (n.type === 'hold' && n.endTimeMs !== undefined) {
        const hx = this.laneCenterX(n.lane);
        const hy = this.timeToY(n.endTimeMs);
        if (Math.hypot(x - hx, y - hy) <= 18) return { noteId: n.id, pointIdx: -1 };
      } else if (n.type === 'slide' && n.points) {
        for (let p = 0; p < n.points.length; p++) {
          const px = this.laneCenterX(n.points[p].lane);
          const py = this.timeToY(n.points[p].timeMs);
          if (Math.hypot(x - px, y - py) <= 18) return { noteId: n.id, pointIdx: p };
        }
      }
    }
    return null;
  }

  private hitTestNote(x: number, y: number): ChartNote | null {
    const lane = this.xToLane(x);
    if (lane === null) return null;
    const notes = this.store.getChart().notes;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      if (n.type === 'tap' && n.lane === lane) {
        if (Math.abs(y - this.timeToY(n.timeMs)) <= 15) return n;
      } else if (n.type === 'hold' && n.lane === lane) {
        const y0 = this.timeToY(n.timeMs);
        const y1 = this.timeToY(n.endTimeMs ?? n.timeMs + 300);
        if (y <= y0 + 12 && y >= y1 - 12) return n;
      } else if (n.type === 'slide' && n.points) {
        for (const p of n.points) {
          if (Math.hypot(x - this.laneCenterX(p.lane), y - this.timeToY(p.timeMs)) <= 20) {
            return n;
          }
        }
      }
    }
    return null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    this.activePointerId = e.pointerId;

    // 1. Right-side quick scrub rail
    if (x >= this.width - this.gutterRight - 6) {
      this.gestureMode = 'scrub-rail';
      this.scrubFromRailY(y);
      return;
    }

    // 2. Left bar-number gutter -> smooth vertical pan
    if (x < this.gutterLeft) {
      this.gestureMode = 'pan';
      this.panStartY = y;
      this.panStartMs = this.playheadMs;
      return;
    }

    const lane = this.xToLane(x);
    if (lane === null) return;
    const snappedMs = this.store.snapMs(this.yToTime(y), this.snap);

    // 3. Erase tool
    if (this.tool === 'erase') {
      this.gestureMode = 'erase';
      const hit = this.hitTestNote(x, y);
      if (hit) this.store.removeNote(hit.id);
      return;
    }

    // 4. Drag existing Hold tail or Slide point handle directly in Select / Hold / Slide modes
    if (this.tool === 'select' || this.tool === 'hold' || this.tool === 'slide') {
      const handle = this.hitTestHandle(x, y);
      if (handle) {
        this.gestureMode = 'drag-handle';
        this.dragNoteId = handle.noteId;
        this.dragPointIdx = handle.pointIdx;
        this.store.setSelection([handle.noteId]);
        return;
      }
    }

    // 5. Select tool: tap note to select & drag, or drag empty space to pan timeline
    if (this.tool === 'select') {
      const hit = this.hitTestNote(x, y);
      if (hit) {
        this.store.setSelection([hit.id]);
        this.gestureMode = 'move-note';
        this.dragNoteId = hit.id;
        this.dragOrigTimeMs = hit.timeMs;
        this.panStartY = y;
      } else {
        this.store.clearSelection();
        this.gestureMode = 'pan';
        this.panStartY = y;
        this.panStartMs = this.playheadMs;
      }
      return;
    }

    // 6. Tap Tool: toggle tap note at snapped slot
    if (this.tool === 'tap') {
      const hit = this.hitTestNote(x, y);
      if (hit && hit.type === 'tap' && Math.abs(hit.timeMs - snappedMs) <= 35) {
        this.store.removeNote(hit.id);
      } else {
        this.store.addTapNote(lane, snappedMs);
      }
      this.gestureMode = 'none';
      this.render();
      return;
    }

    // 7. Hold Tool: press & drag upward to draw hold length
    if (this.tool === 'hold') {
      this.gestureMode = 'draw-hold';
      this.draftLane = lane;
      this.draftStartMs = snappedMs;
      this.draftCurrentMs = snappedMs + Math.round(this.store.getBeatMs());
      this.render();
      return;
    }

    // 8. Slide Tool: press & glide across lanes to draw curved slide ribbon!
    if (this.tool === 'slide') {
      this.gestureMode = 'draw-slide';
      this.draftSlidePoints = [{ timeMs: snappedMs, lane }];
      this.cb.onStatusHint('Geser ke atas & pindah lajur untuk membentuk Slide Ribbon');
      this.render();
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.activePointerId !== e.pointerId || this.gestureMode === 'none') return;
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (this.gestureMode === 'scrub-rail') {
      this.scrubFromRailY(y);
      return;
    }

    if (this.gestureMode === 'pan') {
      const dy = y - this.panStartY;
      const newMs = this.panStartMs + (dy / this.pxPerSec) * 1000;
      this.setPlayheadMs(newMs);
      this.cb.onPlayheadScrub(this.playheadMs);
      this.render();
      return;
    }

    if (this.gestureMode === 'erase') {
      const hit = this.hitTestNote(x, y);
      if (hit) this.store.removeNote(hit.id);
      return;
    }

    const lane = this.xToLane(x);
    const snappedMs = this.store.snapMs(this.yToTime(y), this.snap);

    if (this.gestureMode === 'draw-hold') {
      this.draftCurrentMs = snappedMs;
      this.render();
      return;
    }

    if (this.gestureMode === 'draw-slide' && lane !== null) {
      const first = this.draftSlidePoints[0];
      if (!first) return;
      const targetMs = Math.max(first.timeMs + Math.round(this.store.getBeatMs() * 0.5), snappedMs);
      if (this.draftSlidePoints.length === 1) {
        this.draftSlidePoints.push({ timeMs: targetMs, lane });
      } else {
        const last = this.draftSlidePoints[this.draftSlidePoints.length - 1];
        const prev = this.draftSlidePoints[this.draftSlidePoints.length - 2];
        // Add intermediate bend if user moved significantly further in time AND changed direction
        if (
          this.draftSlidePoints.length < 4 &&
          targetMs - last.timeMs >= this.store.getBeatMs() * 0.75 &&
          lane !== last.lane &&
          last.lane !== prev.lane
        ) {
          this.draftSlidePoints.push({ timeMs: targetMs, lane });
        } else {
          last.timeMs = targetMs;
          last.lane = lane;
        }
      }
      this.render();
      return;
    }

    if (this.gestureMode === 'drag-handle' && this.dragNoteId) {
      this.store.updateNote(
        this.dragNoteId,
        (note) => {
          if (this.dragPointIdx === -1 && note.type === 'hold') {
            note.endTimeMs = Math.max(note.timeMs + 140, snappedMs);
          } else if (this.dragPointIdx >= 0 && note.type === 'slide' && note.points) {
            const pt = note.points[this.dragPointIdx];
            if (pt) {
              pt.timeMs = snappedMs;
              if (lane !== null) pt.lane = lane;
            }
          }
        },
        false
      );
      this.render();
      return;
    }

    if (this.gestureMode === 'move-note' && this.dragNoteId) {
      const dy = this.panStartY - y;
      const newStart = this.store.snapMs(this.dragOrigTimeMs + (dy / this.pxPerSec) * 1000, this.snap);
      this.store.updateNote(
        this.dragNoteId,
        (note) => {
          const shift = newStart - note.timeMs;
          note.timeMs = newStart;
          if (note.endTimeMs !== undefined) note.endTimeMs += shift;
          if (note.type !== 'slide' && lane !== null) note.lane = lane;
          if (note.points) {
            for (const p of note.points) p.timeMs += shift;
          }
        },
        false
      );
      this.render();
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (this.activePointerId !== e.pointerId) return;
    if (this.gestureMode === 'draw-hold') {
      const start = Math.min(this.draftStartMs, this.draftCurrentMs);
      const end = Math.max(this.draftStartMs, this.draftCurrentMs);
      this.store.addHoldNote(this.draftLane, start, end);
    } else if (this.gestureMode === 'draw-slide') {
      if (this.draftSlidePoints.length >= 2) {
        this.store.addSlideNote(this.draftSlidePoints);
      } else if (this.draftSlidePoints.length === 1) {
        // Quick single-tap in slide mode creates a default 1-beat slide to adjacent lane
        const p0 = this.draftSlidePoints[0];
        const nextLane = (p0.lane < 3 ? p0.lane + 1 : p0.lane - 1) as LaneIndex;
        this.store.addSlideNote([
          p0,
          { timeMs: p0.timeMs + Math.round(this.store.getBeatMs()), lane: nextLane },
        ]);
      }
      this.draftSlidePoints = [];
    }

    this.activePointerId = null;
    this.gestureMode = 'none';
    this.dragNoteId = null;
    this.render();
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const deltaMs = (-e.deltaY / this.pxPerSec) * 1000;
    this.setPlayheadMs(this.playheadMs + deltaMs);
    this.cb.onPlayheadScrub(this.playheadMs);
    this.render();
  };

  private scrubFromRailY(y: number): void {
    const dur = Math.max(1000, this.store.getChart().durationMs);
    const ratio = 1 - Math.max(0, Math.min(1, (y - 10) / Math.max(1, this.height - 20)));
    this.setPlayheadMs(ratio * dur);
    this.cb.onPlayheadScrub(this.playheadMs);
    this.render();
  }
}
