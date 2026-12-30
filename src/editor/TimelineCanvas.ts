import type { ChartNote, LaneIndex, SlidePoint } from '../types/chart';
import type {
  ClipboardPayload,
  EditorTool,
  PasteMode,
  SelectionFilter,
  SelectionMode,
  SnapDivision,
  WaveformData,
} from '../types/editor';
import type { EditorStateStore } from './EditorStateStore';

export interface PastePreviewPayload {
  clipboard: ClipboardPayload;
  targetMs: number;
  mode: PasteMode;
}

export interface TimelineCallbacks {
  onPlayheadScrub: (timeMs: number) => void;
  onScrubStart?: () => void;
  onScrubEnd?: (timeMs: number) => void;
  onZoomChange?: (zoomPct: number) => void;
  onStatusHint: (text: string) => void;
  onPendingAnchorChange?: (anchorMs: number | null) => void;
  getPastePreview?: () => PastePreviewPayload | null;
}

export const TIMELINE_BASE_PX_PER_SEC = 180;
export const TIMELINE_MIN_ZOOM_PCT = 40;
export const TIMELINE_MAX_ZOOM_PCT = 300;
export const TIMELINE_ZOOM_LADDER = [40, 50, 60, 75, 90, 100, 120, 140, 160, 180, 200, 240, 300] as const;
export const RAIL_PAD_PX = 14;

export function zoomPctToPxPerSec(zoomPct: number): number {
  const clamped = Math.max(TIMELINE_MIN_ZOOM_PCT, Math.min(TIMELINE_MAX_ZOOM_PCT, Math.round(zoomPct)));
  return (clamped / 100) * TIMELINE_BASE_PX_PER_SEC;
}

export function pxPerSecToZoomPct(pxPerSec: number): number {
  const raw = Math.round((pxPerSec / TIMELINE_BASE_PX_PER_SEC) * 100);
  return Math.max(TIMELINE_MIN_ZOOM_PCT, Math.min(TIMELINE_MAX_ZOOM_PCT, raw));
}

export function stepZoomPct(currentPct: number, dir: 1 | -1): number {
  if (dir > 0) {
    for (let i = 0; i < TIMELINE_ZOOM_LADDER.length; i++) {
      if (TIMELINE_ZOOM_LADDER[i] > currentPct + 1) return TIMELINE_ZOOM_LADDER[i];
    }
    return TIMELINE_MAX_ZOOM_PCT;
  }
  for (let i = TIMELINE_ZOOM_LADDER.length - 1; i >= 0; i--) {
    if (TIMELINE_ZOOM_LADDER[i] < currentPct - 1) return TIMELINE_ZOOM_LADDER[i];
  }
  return TIMELINE_MIN_ZOOM_PCT;
}

/**
 * Exact 1:1 bidirectional mapping for the right-side vertical timeline scrubber rail.
 * Bottom (`height - pad`) = 0ms (song start); Top (`pad`) = `durationMs` (song end).
 */
export function scrubberTimeToY(
  timeMs: number,
  durationMs: number,
  canvasHeight: number,
  pad = RAIL_PAD_PX
): number {
  const dur = Math.max(1000, durationMs);
  const trackH = Math.max(1, canvasHeight - pad * 2);
  const ratio = Math.max(0, Math.min(1, timeMs / dur));
  return canvasHeight - pad - ratio * trackH;
}

export function scrubberYToTime(
  y: number,
  durationMs: number,
  canvasHeight: number,
  pad = RAIL_PAD_PX
): number {
  const dur = Math.max(1000, durationMs);
  const trackH = Math.max(1, canvasHeight - pad * 2);
  const ratio = 1 - Math.max(0, Math.min(1, (y - pad) / trackH));
  return Math.round(ratio * dur);
}

const LANE_COLORS = ['#38bdf8', '#fbbf24', '#fbbf24', '#38bdf8'];

function formatShortTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const tenths = Math.floor((clamped % 1000) / 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(tenths).padStart(2, '0')}`;
}

/**
 * High-DPI 4-Lane Vertical Touch Timeline Canvas for Horizon Pulse Track Editor.
 * - ResizeObserver + visualViewport + per-render size guard completely eliminate squished
 *   canvas distortion when returning from 3D Playtest or changing mobile orientation
 * - Exact 1:1 pointer-captured Scrubber Rail with active viewport box, Range minimap band,
 *   and live floating timecode pill
 * - Clean percentage zoom ladder (40%..300%), 2-finger pinch-to-zoom & 2-finger scroll in any tool
 * - Single, Multi (touch toggle + Marquee box), and Range A–B (direct sweep, 2-tap A→B,
 *   draggable A/B handles, paste ghost preview)
 * - Direct dual-end Hold handle resizing (head & tail), Slide waypoint dragging, anti-micro-hold
 *   guard, multi-note group move with atomic Undo, hover ghost preview, and overlap conflict badges
 */
export class TimelineCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private store: EditorStateStore;
  private cb: TimelineCallbacks;
  private resizeObserver: ResizeObserver | null = null;
  private initRafId = 0;

  private waveform: WaveformData | null = null;
  private tool: EditorTool = 'tap';
  private snap: SnapDivision = 4;
  private zoomPct = 100;
  private pxPerSec = TIMELINE_BASE_PX_PER_SEC;
  private playheadMs = 0;
  private selectionMode: SelectionMode = 'single';
  private selectionFilter: SelectionFilter = { noteType: 'all' };
  private pendingRangeAnchorMs: number | null = null;

  // Layout geometry (always synchronized to actual CSS box)
  private width = 400;
  private height = 300;
  private dpr = 1;
  private gutterLeft = 44; // Bar numbers
  private gutterRight = 32; // Quick scrub rail (ergonomic touch width)
  private playheadYRatio = 0.78; // Playhead near bottom matching 3D gameplay reading direction

  // Multi-pointer tracking (for 2-finger pinch zoom & 2-finger scroll in any tool)
  private activePointers = new Map<number, { x: number; y: number }>();
  private pinchStartDist = 0;
  private pinchStartZoomPct = 100;
  private pinchStartMidY = 0;
  private pinchStartMs = 0;

  // Interactive gesture state
  private activePointerId: number | null = null;
  private gestureMode:
    | 'none'
    | 'scrub-rail'
    | 'pan'
    | 'pinch-pan'
    | 'draw-hold'
    | 'draw-slide'
    | 'drag-handle'
    | 'drag-range-handle'
    | 'draw-range'
    | 'marquee'
    | 'move-note'
    | 'erase' = 'none';
  private panStartY = 0;
  private panStartMs = 0;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private scrubThumbY = 0;

  // Hold / Slide draft state
  private draftLane: LaneIndex = 0;
  private draftStartMs = 0;
  private draftCurrentMs = 0;
  private holdDragged = false;
  private draftSlidePoints: SlidePoint[] = [];

  // Range A–B & Marquee interactive draft state
  private dragRangeEdge: 'start' | 'end' = 'start';
  private draftRangeStartMs = 0;
  private draftRangeCurrentMs = 0;
  private rangeDragged = false;
  private marqueeStartX = 0;
  private marqueeStartY = 0;
  private marqueeCurrentX = 0;
  private marqueeCurrentY = 0;
  private marqueeStartMs = 0;
  private marqueeCurrentMs = 0;
  private marqueeDragged = false;

  // Handle & group move drag state
  private dragNoteId: string | null = null;
  private dragPointIdx = -1; // -1 = hold tail, -2 = hold head, >= 0 = slide point index
  private dragSnapshots = new Map<string, ChartNote>();
  private dragAnchorLane: LaneIndex = 0;
  private dragAnchorTimeMs = 0;
  private dragMutated = false;

  // Desktop hover preview state
  private hoverPos: { x: number; y: number; lane: LaneIndex; snappedMs: number } | null = null;

  constructor(canvas: HTMLCanvasElement, store: EditorStateStore, cb: TimelineCallbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.store = store;
    this.cb = cb;

    this.canvas.addEventListener('pointerdown', this.onPointerDown, { passive: false });
    window.addEventListener('pointermove', this.onPointerMove, { passive: false });
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.visualViewport?.addEventListener('resize', this.onViewportResize);

    const observeTarget = this.canvas.parentElement ?? this.canvas;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.resize();
      });
      this.resizeObserver.observe(observeTarget);
    }

    // Post-mount frame sync so freshly mounted Editor after 3D Playtest always gets exact CSS bounds
    this.initRafId = requestAnimationFrame(() => {
      this.initRafId = 0;
      this.resize();
    });
  }

  destroy(): void {
    if (this.initRafId) {
      cancelAnimationFrame(this.initRafId);
      this.initRafId = 0;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('wheel', this.onWheel);
    window.visualViewport?.removeEventListener('resize', this.onViewportResize);
  }

  private onViewportResize = (): void => {
    this.resize();
  };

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

  setMultiSelectMode(enabled: boolean): void {
    this.setSelectionMode(enabled ? 'multi' : 'single');
  }

  setSelectionMode(mode: SelectionMode): void {
    if (this.selectionMode === mode) return;
    this.selectionMode = mode;
    if (mode !== 'range' && this.pendingRangeAnchorMs !== null) {
      this.pendingRangeAnchorMs = null;
      this.cb.onPendingAnchorChange?.(null);
    }
    this.render();
  }

  getSelectionMode(): SelectionMode {
    return this.selectionMode;
  }

  setSelectionFilter(filter: SelectionFilter): void {
    this.selectionFilter = {
      lanes: filter.lanes ? [...filter.lanes] : undefined,
      noteType: filter.noteType ?? 'all',
    };
    this.render();
  }

  setPendingRangeAnchor(anchorMs: number | null): void {
    this.pendingRangeAnchorMs = anchorMs;
    this.cb.onPendingAnchorChange?.(anchorMs);
    this.render();
  }

  getPendingRangeAnchor(): number | null {
    return this.pendingRangeAnchorMs;
  }

  getVisibleTimeBounds(): { minMs: number; maxMs: number } {
    const dur = Math.max(1000, this.store.getChart().durationMs);
    return {
      minMs: Math.max(0, Math.round(this.yToTime(this.height))),
      maxMs: Math.min(dur, Math.round(this.yToTime(0))),
    };
  }

  setZoomPct(pct: number): void {
    const clamped = Math.max(TIMELINE_MIN_ZOOM_PCT, Math.min(TIMELINE_MAX_ZOOM_PCT, Math.round(pct)));
    this.zoomPct = clamped;
    this.pxPerSec = zoomPctToPxPerSec(clamped);
    this.cb.onZoomChange?.(clamped);
    this.render();
  }

  getZoomPct(): number {
    return this.zoomPct;
  }

  setZoom(pxPerSec: number): void {
    this.setZoomPct(pxPerSecToZoomPct(pxPerSec));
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

  /**
   * Synchronizes the canvas backing store strictly to its live CSS container bounds.
   * Ignores transient 0x0 / <40px intermediate frames so the timeline can never squish or stretch.
   */
  private syncSizeIfNeeded(): boolean {
    const target = this.canvas.parentElement ?? this.canvas;
    const rect = target.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return false;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);

    const changed =
      Math.abs(rect.width - this.width) > 0.5 ||
      Math.abs(rect.height - this.height) > 0.5 ||
      Math.abs(dpr - this.dpr) > 0.01 ||
      this.canvas.width !== targetW ||
      this.canvas.height !== targetH;

    if (changed) {
      this.width = rect.width;
      this.height = rect.height;
      this.dpr = dpr;
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    return changed;
  }

  resize(): void {
    this.syncSizeIfNeeded();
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

  private getLocalCoords(e: PointerEvent | WheelEvent): { x: number; y: number } {
    this.syncSizeIfNeeded();
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  // --- Rendering ---

  render(): void {
    this.syncSizeIfNeeded();
    const ctx = this.ctx;
    const chart = this.store.getChart();
    const left = this.getTrackLeft();
    const trackW = this.getTrackWidth();
    const laneW = this.getLaneWidth();
    const playY = this.getPlayheadY();

    // 1. Refined Deep Slate Studio Backdrop
    ctx.fillStyle = '#09131f';
    ctx.fillRect(0, 0, this.width, this.height);

    // Track surface with subtle depth
    const trackGrad = ctx.createLinearGradient(left, 0, left + trackW, 0);
    trackGrad.addColorStop(0, '#0f1e30');
    trackGrad.addColorStop(0.5, '#122439');
    trackGrad.addColorStop(1, '#0f1e30');
    ctx.fillStyle = trackGrad;
    ctx.fillRect(left, 0, trackW, this.height);

    // Subtle alternating lane surface tint + active hover lane highlight
    for (let l = 0; l < 4; l++) {
      const lx = left + l * laneW;
      ctx.fillStyle = l % 2 === 0 ? 'rgba(255,255,255,0.022)' : 'rgba(255,255,255,0.006)';
      ctx.fillRect(lx, 0, laneW, this.height);
      if (this.hoverPos && this.hoverPos.lane === l && this.gestureMode === 'none') {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.045)';
        ctx.fillRect(lx, 0, laneW, this.height);
      }
    }

    const minVisibleMs = Math.max(0, this.yToTime(this.height + 24));
    const maxVisibleMs = Math.min(chart.durationMs + 1000, this.yToTime(-24));

    // 2. Vertical Audio Waveform centered behind the 4 lanes
    if (this.waveform && this.waveform.peaks.length > 0) {
      const { peaks, binsPerSecond } = this.waveform;
      const startBin = Math.max(0, Math.floor((minVisibleMs / 1000) * binsPerSecond));
      const endBin = Math.min(peaks.length - 1, Math.ceil((maxVisibleMs / 1000) * binsPerSecond));
      const centerX = left + trackW * 0.5;
      const maxHalfW = trackW * 0.43;

      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      const step = Math.max(1, Math.floor((endBin - startBin) / 480));
      for (let b = startBin; b <= endBin; b += step) {
        const ms = ((b + 0.5) / binsPerSecond) * 1000;
        const y = this.timeToY(ms);
        const amp = peaks[b] * maxHalfW;
        if (amp > 0.6) {
          ctx.fillRect(centerX - amp, y - 1, amp * 2, 2);
        }
      }
      // Subtle bright core along waveform peaks
      ctx.fillStyle = 'rgba(125, 211, 252, 0.12)';
      for (let b = startBin; b <= endBin; b += step) {
        const ms = ((b + 0.5) / binsPerSecond) * 1000;
        const y = this.timeToY(ms);
        const amp = peaks[b] * maxHalfW * 0.45;
        if (amp > 0.8) {
          ctx.fillRect(centerX - amp, y - 0.75, amp * 2, 1.5);
        }
      }
    }

    // 3. Beat / Bar / Sub-beat Grid Lines with Musical Subdivision Color Coding
    const beatMs = this.store.getBeatMs();
    const div = this.snap === 0 ? 4 : this.snap;
    const stepMs = beatMs / div;
    const firstStep = Math.floor((minVisibleMs - chart.offsetMs) / stepMs);
    const lastStep = Math.ceil((maxVisibleMs - chart.offsetMs) / stepMs);
    const isTripletDiv = div === 3 || div === 6 || div === 12;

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
      const subMod = ((s % div) + div) % div;
      const isHalfBeat = !isBeat && div % 2 === 0 && subMod === div / 2;

      if (isBar) {
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.48)';
        ctx.lineWidth = 1.6;
      } else if (isBeat) {
        ctx.strokeStyle = 'rgba(186, 214, 242, 0.28)';
        ctx.lineWidth = 1.05;
      } else if (isHalfBeat) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.2)';
        ctx.lineWidth = 1;
      } else if (isTripletDiv) {
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.16)';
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
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(`B${barNum}`, left - 12, y);
      } else if (isBeat && this.pxPerSec >= 220) {
        const beatInBar = ((((Math.round(s / div)) % 4) + 4) % 4) + 1;
        ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.fillText(`.${beatInBar}`, left - 12, y);
      }
    }

    // Left gutter divider & lane vertical dividers
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.16)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const x = left + i * laneW;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.height);
      ctx.stroke();
    }

    // 4. Hover Snap Guide & Ghost Note Preview (Desktop)
    if (
      this.hoverPos &&
      this.gestureMode === 'none' &&
      (this.tool === 'tap' || this.tool === 'hold' || this.tool === 'slide')
    ) {
      const gy = this.timeToY(this.hoverPos.snappedMs);
      if (gy >= 0 && gy <= this.height) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(left, gy);
        ctx.lineTo(left + trackW, gy);
        ctx.stroke();
        ctx.setLineDash([]);

        const cx = this.laneCenterX(this.hoverPos.lane);
        const w = laneW * 0.78;
        ctx.globalAlpha = 0.36;
        if (this.tool === 'tap') {
          ctx.fillStyle = LANE_COLORS[this.hoverPos.lane];
          ctx.beginPath();
          ctx.roundRect(cx - w * 0.5, gy - 5.5, w, 11, 4);
          ctx.fill();
        } else if (this.tool === 'hold') {
          const endY = this.timeToY(this.hoverPos.snappedMs + beatMs);
          ctx.fillStyle = 'rgba(16, 185, 129, 0.55)';
          ctx.fillRect(cx - w * 0.34, endY, w * 0.68, Math.max(8, gy - endY));
          ctx.fillStyle = '#10b981';
          ctx.beginPath();
          ctx.roundRect(cx - w * 0.5, gy - 6, w, 12, 4);
          ctx.fill();
        } else if (this.tool === 'slide') {
          ctx.fillStyle = '#fb7185';
          ctx.beginPath();
          ctx.arc(cx, gy, 7, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    // 5. Simultaneous Connecting Bars (Garis Melintang)
    const groups: ChartNote[][] = [];
    for (const n of chart.notes) {
      if (n.timeMs < minVisibleMs - 300 || n.timeMs > maxVisibleMs + 300) continue;
      const last = groups[groups.length - 1];
      if (last && Math.abs(last[0].timeMs - n.timeMs) <= 1.5) last.push(n);
      else groups.push([n]);
    }
    ctx.strokeStyle = '#fef08a';
    ctx.lineWidth = 2.6;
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

    // 6. Render Notes (Slide ribbons -> Hold bodies -> Heads/Taps) + Conflict Warnings
    const selected = this.store.getSelectedIds();
    const conflicts = this.store.findConflictNoteIds();

    for (const n of chart.notes) {
      const endMs = n.endTimeMs ?? n.timeMs;
      if (endMs < minVisibleMs - 200 || n.timeMs > maxVisibleMs + 200) continue;
      const isSel = selected.has(n.id);
      const isConflict = conflicts.has(n.id);

      if (n.type === 'slide') {
        this.drawSlideNote(ctx, n, isSel, isConflict);
      } else if (n.type === 'hold') {
        this.drawHoldNote(ctx, n, isSel, isConflict);
      } else {
        this.drawTapNote(ctx, n, isSel, isConflict);
      }
    }

    // 6.5 Active Range Band (A–B), Pending Anchor Marker, & Paste Ghost Preview
    this.drawActiveRangeOverlay(ctx, left, trackW, laneW, beatMs);
    this.drawPasteGhostPreview(ctx, left, trackW, laneW);

    // 7. Live Draft Preview while drawing Hold / Slide / Range / Marquee
    if (this.gestureMode === 'draw-hold') {
      const startMs = Math.min(this.draftStartMs, this.draftCurrentMs);
      const endMs = Math.max(this.draftStartMs, this.draftCurrentMs);
      const y0 = this.timeToY(startMs);
      const y1 = this.timeToY(endMs);
      const cx = this.laneCenterX(this.draftLane);
      const w = laneW * 0.78;
      ctx.fillStyle = 'rgba(16, 185, 129, 0.45)';
      ctx.fillRect(cx - w * 0.34, y1, w * 0.68, Math.max(6, y0 - y1));
      ctx.strokeStyle = '#6ee7b7';
      ctx.lineWidth = 1.8;
      ctx.strokeRect(cx - w * 0.34, y1, w * 0.68, Math.max(6, y0 - y1));

      // Head & Tail caps preview
      ctx.fillStyle = '#10b981';
      ctx.beginPath();
      ctx.roundRect(cx - w * 0.5, y0 - 6, w, 12, 4);
      ctx.fill();
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.roundRect(cx - w * 0.46, y1 - 5, w * 0.92, 10, 4);
      ctx.fill();

      // Live beat duration badge
      const beats = Math.max(0.25, (endMs - startMs) / beatMs);
      this.drawFloatingPill(ctx, cx, Math.max(22, y1 - 22), `${beats.toFixed(2)} Beat • ${Math.round(endMs - startMs)}ms`);
    } else if (this.gestureMode === 'draw-slide' && this.draftSlidePoints.length >= 2) {
      this.drawSlidePoints(ctx, this.draftSlidePoints, true, false);
      const first = this.draftSlidePoints[0];
      const last = this.draftSlidePoints[this.draftSlidePoints.length - 1];
      const beats = Math.max(0.25, (last.timeMs - first.timeMs) / beatMs);
      this.drawFloatingPill(
        ctx,
        this.laneCenterX(last.lane),
        Math.max(22, this.timeToY(last.timeMs) - 22),
        `Slide ${beats.toFixed(2)} Beat`
      );
    } else if (this.gestureMode === 'draw-range' && this.rangeDragged) {
      const sMs = Math.min(this.draftRangeStartMs, this.draftRangeCurrentMs);
      const eMs = Math.max(this.draftRangeStartMs, this.draftRangeCurrentMs);
      const yBot = this.timeToY(sMs);
      const yTop = this.timeToY(eMs);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.2)';
      ctx.fillRect(left, yTop, trackW, Math.max(2, yBot - yTop));
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(left + 0.5, yTop, trackW - 1, Math.max(2, yBot - yTop));
      ctx.setLineDash([]);
      const previewCount = this.store.getNotesInRange(
        { startMs: sMs, endMs: eMs, lanes: this.selectionFilter.lanes },
        this.selectionFilter.noteType ?? 'all'
      ).length;
      const bars = Math.max(0, (eMs - sMs) / (beatMs * 4));
      this.drawFloatingPill(
        ctx,
        left + trackW * 0.5,
        Math.max(22, yTop - 16),
        `${this.store.formatBarBeat(sMs)}–${this.store.formatBarBeat(eMs)} · ${bars.toFixed(1)} Bar · ${previewCount} Note`
      );
    } else if (this.gestureMode === 'marquee' && this.marqueeDragged) {
      const x0 = Math.min(this.marqueeStartX, this.marqueeCurrentX);
      const x1 = Math.max(this.marqueeStartX, this.marqueeCurrentX);
      const y0 = Math.min(this.marqueeStartY, this.marqueeCurrentY);
      const y1 = Math.max(this.marqueeStartY, this.marqueeCurrentY);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.fillRect(x0, y0, Math.max(2, x1 - x0), Math.max(2, y1 - y0));
      ctx.strokeStyle = '#7dd3fc';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x0, y0, Math.max(2, x1 - x0), Math.max(2, y1 - y0));
      ctx.setLineDash([]);
      const minL = Math.max(0, Math.min(3, Math.floor(((x0 - left) / trackW) * 4)));
      const maxL = Math.max(0, Math.min(3, Math.floor(((x1 - left) / trackW) * 4)));
      const sMs = Math.min(this.marqueeStartMs, this.marqueeCurrentMs);
      const eMs = Math.max(this.marqueeStartMs, this.marqueeCurrentMs);
      const filterLanes = this.selectionFilter.lanes;
      const filterType = this.selectionFilter.noteType ?? 'all';
      let hitCount = 0;
      for (const n of chart.notes) {
        if (filterType !== 'all' && n.type !== filterType) continue;
        if (filterLanes && filterLanes.length > 0 && filterLanes.length < 4 && !filterLanes.includes(n.lane)) continue;
        const end = n.endTimeMs ?? n.timeMs;
        const overlapsTime = end >= sMs - 1 && n.timeMs <= eMs + 1;
        const inLane =
          n.type === 'slide' && n.points && n.points.length >= 2
            ? n.points.some((p) => p.lane >= minL && p.lane <= maxL && p.timeMs >= sMs - 1 && p.timeMs <= eMs + 1)
            : n.lane >= minL && n.lane <= maxL;
        if (overlapsTime && inLane) hitCount++;
      }
      this.drawFloatingPill(ctx, (x0 + x1) * 0.5, Math.max(20, y0 - 16), `Marquee · ${hitCount} Note`);
    }

    // 8. Playhead / Perfect Judgment Line
    ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
    ctx.fillRect(left, playY - 5, trackW, 10);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(left - 3, playY);
    ctx.lineTo(left + trackW + 3, playY);
    ctx.stroke();

    // Crisp playhead chevron marker in left gutter
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(left - 2, playY);
    ctx.lineTo(left - 10, playY - 5);
    ctx.lineTo(left - 10, playY + 5);
    ctx.closePath();
    ctx.fill();

    // Bottom lane labels strip
    ctx.fillStyle = 'rgba(9, 19, 31, 0.72)';
    ctx.fillRect(left, this.height - 22, trackW, 22);
    ctx.font = '700 10px "Outfit", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let l = 0; l < 4; l++) {
      ctx.fillStyle = l === 0 || l === 3 ? 'rgba(125, 211, 252, 0.72)' : 'rgba(253, 230, 138, 0.72)';
      ctx.fillText(`L${l + 1}`, this.laneCenterX(l), this.height - 11);
    }

    // 9. Right-side Exact 1:1 Quick Timeline Scrubber Rail
    this.drawScrubberRail(ctx, chart, minVisibleMs, maxVisibleMs);
  }

  private drawActiveRangeOverlay(
    ctx: CanvasRenderingContext2D,
    left: number,
    trackW: number,
    laneW: number,
    beatMs: number
  ): void {
    const activeRange = this.store.getRange();
    if (activeRange && activeRange.endMs > activeRange.startMs) {
      const yBot = this.timeToY(activeRange.startMs);
      const yTop = this.timeToY(activeRange.endMs);

      if (yBot >= -24 && yTop <= this.height + 24) {
        const drawTop = Math.max(-2, yTop);
        const drawBot = Math.min(this.height + 2, yBot);
        const bandH = Math.max(2, drawBot - drawTop);

        // Respect optional lane filter visually so users see exactly which lanes are targeted
        if (activeRange.lanes && activeRange.lanes.length > 0 && activeRange.lanes.length < 4) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
          for (const l of activeRange.lanes) {
            ctx.fillRect(left + l * laneW, drawTop, laneW, bandH);
          }
          ctx.fillStyle = 'rgba(7, 15, 25, 0.24)';
          for (let l = 0; l < 4; l++) {
            if (!activeRange.lanes.includes(l as LaneIndex)) {
              ctx.fillRect(left + l * laneW, drawTop, laneW, bandH);
            }
          }
        } else {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.13)';
          ctx.fillRect(left, drawTop, trackW, bandH);
        }

        // Subtle side glow brackets
        ctx.fillStyle = 'rgba(56, 189, 248, 0.55)';
        ctx.fillRect(left, drawTop, 2.5, bandH);
        ctx.fillRect(left + trackW - 2.5, drawTop, 2.5, bandH);

        // Bottom edge: A (Start) handle in emerald-cyan
        if (yBot >= -18 && yBot <= this.height + 18) {
          ctx.strokeStyle = '#2dd4bf';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(left, yBot);
          ctx.lineTo(left + trackW, yBot);
          ctx.stroke();

          ctx.fillStyle = '#0f766e';
          ctx.strokeStyle = '#5eead4';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(left + 4, yBot - 9, 44, 18, 5);
          ctx.fill();
          ctx.stroke();

          ctx.font = '800 9.5px "JetBrains Mono", monospace';
          ctx.fillStyle = '#f0fdfa';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('A ▾', left + 26, yBot + 0.5);
        }

        // Top edge: B (End) handle in amber-cyan
        if (yTop >= -18 && yTop <= this.height + 18) {
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(left, yTop);
          ctx.lineTo(left + trackW, yTop);
          ctx.stroke();

          ctx.fillStyle = '#92400e';
          ctx.strokeStyle = '#fde68a';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(left + 4, yTop - 9, 44, 18, 5);
          ctx.fill();
          ctx.stroke();

          ctx.font = '800 9.5px "JetBrains Mono", monospace';
          ctx.fillStyle = '#fffbeb';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('B ▴', left + 26, yTop + 0.5);
        }

        // Compact range summary pill near top boundary
        const selCount = this.store.getSelectedIds().size;
        const bars = (activeRange.endMs - activeRange.startMs) / (beatMs * 4);
        const pillY = Math.max(18, Math.min(this.height - 34, yTop >= 24 ? yTop - 16 : yTop + 20));
        this.drawFloatingPill(
          ctx,
          left + trackW * 0.5 + 16,
          pillY,
          `${this.store.formatBarBeat(activeRange.startMs)}–${this.store.formatBarBeat(activeRange.endMs)} · ${bars.toFixed(1)} Bar · ${selCount} Note`
        );
      }
    }

    // Pending 2-tap Range Anchor (A)
    if (this.pendingRangeAnchorMs !== null) {
      const ay = this.timeToY(this.pendingRangeAnchorMs);
      if (ay >= -16 && ay <= this.height + 16) {
        ctx.strokeStyle = '#2dd4bf';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(left, ay);
        ctx.lineTo(left + trackW, ay);
        ctx.stroke();
        ctx.setLineDash([]);
        this.drawFloatingPill(
          ctx,
          left + trackW * 0.5,
          Math.max(20, ay - 16),
          `AWAL (A) · ${this.store.formatBarBeat(this.pendingRangeAnchorMs)} — Ketuk titik B`
        );
      }
    }
  }

  private drawPasteGhostPreview(
    ctx: CanvasRenderingContext2D,
    left: number,
    trackW: number,
    laneW: number
  ): void {
    const preview = this.cb.getPastePreview?.();
    if (!preview || preview.clipboard.notes.length === 0) return;
    if (this.gestureMode === 'draw-hold' || this.gestureMode === 'draw-slide' || this.gestureMode === 'draw-range') {
      return;
    }

    const { clipboard, targetMs, mode } = preview;
    const dur = Math.max(1000, this.store.getChart().durationMs);
    const delta = Math.round(targetMs - clipboard.anchorMs);
    const isOverwrite = mode === 'overwrite-range';

    ctx.save();
    if (clipboard.spanMs > 0) {
      const yBot = this.timeToY(targetMs);
      const yTop = this.timeToY(Math.min(dur, targetMs + clipboard.spanMs));
      if (yBot >= -20 && yTop <= this.height + 20) {
        ctx.fillStyle = isOverwrite ? 'rgba(251, 113, 133, 0.08)' : 'rgba(56, 189, 248, 0.05)';
        ctx.fillRect(left, yTop, trackW, Math.max(2, yBot - yTop));
        ctx.strokeStyle = isOverwrite ? 'rgba(251, 113, 133, 0.45)' : 'rgba(125, 211, 252, 0.35)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(left + 1, yTop, trackW - 2, Math.max(2, yBot - yTop));
        ctx.setLineDash([]);
      }
    }

    ctx.globalAlpha = 0.28;
    const tint = isOverwrite ? '#fda4af' : '#7dd3fc';
    const maxPreview = Math.min(clipboard.notes.length, 48);
    for (let i = 0; i < maxPreview; i++) {
      const orig = clipboard.notes[i];
      const t = orig.timeMs + delta;
      if (t < 0 || t > dur) continue;
      const y0 = this.timeToY(t);
      if (y0 < -20 || y0 > this.height + 20) continue;
      const cx = this.laneCenterX(orig.lane);
      const w = laneW * 0.72;
      ctx.fillStyle = tint;
      if (orig.type === 'hold' && orig.endTimeMs !== undefined) {
        const y1 = this.timeToY(Math.min(dur, orig.endTimeMs + delta));
        ctx.fillRect(cx - w * 0.3, y1, w * 0.6, Math.max(6, y0 - y1));
      }
      ctx.beginPath();
      ctx.roundRect(cx - w * 0.5, y0 - 4.5, w, 9, 3);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawScrubberRail(
    ctx: CanvasRenderingContext2D,
    chart: { durationMs: number; notes: ChartNote[] },
    minVisibleMs: number,
    maxVisibleMs: number
  ): void {
    const railZoneX = this.width - this.gutterRight;
    const railCenterX = railZoneX + this.gutterRight * 0.5;
    const dur = Math.max(1000, chart.durationMs);
    const pad = RAIL_PAD_PX;
    const trackH = Math.max(1, this.height - pad * 2);

    // Rail gutter background
    ctx.fillStyle = 'rgba(7, 15, 25, 0.94)';
    ctx.fillRect(railZoneX, 0, this.gutterRight, this.height);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(railZoneX + 0.5, 0);
    ctx.lineTo(railZoneX + 0.5, this.height);
    ctx.stroke();

    // Inner track groove
    const grooveW = 8;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.beginPath();
    ctx.roundRect(railCenterX - grooveW * 0.5, pad, grooveW, trackH, 4);
    ctx.fill();

    // Minimap Active Range Band Indicator on Scrubber Rail
    const activeRange = this.store.getRange();
    if (activeRange && activeRange.endMs > activeRange.startMs) {
      const rTopY = scrubberTimeToY(Math.min(dur, activeRange.endMs), dur, this.height, pad);
      const rBotY = scrubberTimeToY(Math.max(0, activeRange.startMs), dur, this.height, pad);
      ctx.fillStyle = 'rgba(45, 212, 191, 0.38)';
      ctx.strokeStyle = 'rgba(94, 234, 212, 0.85)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(railCenterX - 6, rTopY, 12, Math.max(4, rBotY - rTopY), 3);
      ctx.fill();
      ctx.stroke();
    }

    // Active viewport window indicator on rail
    const visTopY = scrubberTimeToY(Math.min(dur, maxVisibleMs), dur, this.height, pad);
    const visBotY = scrubberTimeToY(Math.max(0, minVisibleMs), dur, this.height, pad);
    const visH = Math.max(8, visBotY - visTopY);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(railCenterX - 7, visTopY, 14, visH, 4);
    ctx.fill();
    ctx.stroke();

    // Mini color-coded note density ticks
    const step = Math.max(1, Math.floor(chart.notes.length / 220));
    for (let i = 0; i < chart.notes.length; i += step) {
      const n = chart.notes[i];
      const ny = scrubberTimeToY(n.timeMs, dur, this.height, pad);
      ctx.fillStyle =
        n.type === 'slide'
          ? 'rgba(251, 113, 133, 0.72)'
          : n.type === 'hold'
          ? 'rgba(52, 211, 153, 0.72)'
          : n.special
          ? 'rgba(56, 232, 255, 0.78)'
          : 'rgba(251, 191, 36, 0.62)';
      ctx.fillRect(railCenterX - 4.5, ny - 0.75, 9, 1.5);
    }

    // Playhead scrubber thumb (1:1 exact center at thumbY)
    const isScrubbing = this.gestureMode === 'scrub-rail';
    const thumbY = scrubberTimeToY(this.playheadMs, dur, this.height, pad);
    const thumbW = isScrubbing ? 18 : 14;
    const thumbH = isScrubbing ? 22 : 16;

    if (isScrubbing) {
      ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
      ctx.beginPath();
      ctx.roundRect(railCenterX - thumbW * 0.5 - 3, thumbY - thumbH * 0.5 - 3, thumbW + 6, thumbH + 6, 7);
      ctx.fill();
    }

    ctx.fillStyle = isScrubbing ? '#7dd3fc' : '#38bdf8';
    ctx.beginPath();
    ctx.roundRect(railCenterX - thumbW * 0.5, thumbY - thumbH * 0.5, thumbW, thumbH, 5);
    ctx.fill();

    // Crisp center alignment line inside thumb so the exact scrubbed position is unmistakable
    ctx.fillStyle = '#09131f';
    ctx.fillRect(railCenterX - thumbW * 0.34, thumbY - 0.8, thumbW * 0.68, 1.6);

    // Floating timecode + Bar.Beat tooltip right beside the rail while scrubbing
    if (isScrubbing) {
      const beatFloat = Math.max(0, this.store.msToBeat(this.playheadMs));
      const bar = Math.floor(beatFloat / 4) + 1;
      const beat = Math.floor(beatFloat % 4) + 1;
      const label = `${formatShortTime(this.playheadMs)} • B${bar}.${beat}`;
      const pillY = Math.max(18, Math.min(this.height - 18, this.scrubThumbY || thumbY));
      this.drawFloatingPill(ctx, railZoneX - 64, pillY, label);
    }
  }

  private drawFloatingPill(ctx: CanvasRenderingContext2D, centerX: number, centerY: number, text: string): void {
    ctx.save();
    ctx.font = '700 10.5px "JetBrains Mono", monospace';
    const textW = ctx.measureText(text).width;
    const pillW = textW + 16;
    const pillH = 22;
    const x = Math.max(this.gutterLeft + 4, Math.min(this.width - this.gutterRight - pillW - 6, centerX - pillW * 0.5));
    const y = Math.max(6, Math.min(this.height - pillH - 6, centerY - pillH * 0.5));

    ctx.fillStyle = 'rgba(7, 16, 28, 0.94)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(x, y, pillW, pillH, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f0f9ff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + pillW * 0.5, y + pillH * 0.5 + 0.5);
    ctx.restore();
  }

  private drawTapNote(
    ctx: CanvasRenderingContext2D,
    n: ChartNote,
    selected: boolean,
    conflict: boolean
  ): void {
    const laneW = this.getLaneWidth();
    const cx = this.laneCenterX(n.lane);
    const y = this.timeToY(n.timeMs);
    const w = laneW * 0.78;
    const h = 11;
    const isSpecial = n.special === true;

    ctx.fillStyle = isSpecial ? '#22d3ee' : LANE_COLORS[n.lane];
    ctx.beginPath();
    ctx.roundRect(cx - w * 0.5, y - h * 0.5, w, h, 4);
    ctx.fill();

    if (isSpecial) {
      // Crisp cyan chevron marker so Special/Flick notes are visually distinct in 2D Editor
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(cx - 5, y + 2);
      ctx.lineTo(cx, y - 3);
      ctx.lineTo(cx + 5, y + 2);
      ctx.stroke();
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - w * 0.34, y - 1.5, w * 0.68, 3);
    }

    if (conflict) {
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 2]);
      ctx.strokeRect(cx - w * 0.5 - 3, y - h * 0.5 - 3, w + 6, h + 6);
      ctx.setLineDash([]);
    }

    if (selected) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.strokeRect(cx - w * 0.5 - 3, y - h * 0.5 - 3, w + 6, h + 6);
    }
  }

  private drawHoldNote(
    ctx: CanvasRenderingContext2D,
    n: ChartNote,
    selected: boolean,
    conflict: boolean
  ): void {
    const laneW = this.getLaneWidth();
    const cx = this.laneCenterX(n.lane);
    const y0 = this.timeToY(n.timeMs);
    const y1 = this.timeToY(n.endTimeMs ?? n.timeMs + 300);
    const w = laneW * 0.78;

    // Sustained energy body
    ctx.fillStyle = 'rgba(16, 185, 129, 0.38)';
    ctx.fillRect(cx - w * 0.34, y1, w * 0.68, Math.max(4, y0 - y1));
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cx - w * 0.34, y1, w * 0.68, Math.max(4, y0 - y1));

    // Head cap (draggable start handle!)
    ctx.fillStyle = '#10b981';
    ctx.beginPath();
    ctx.roundRect(cx - w * 0.5, y0 - 6, w, 12, 4);
    ctx.fill();
    ctx.fillStyle = 'rgba(236, 253, 245, 0.85)';
    ctx.fillRect(cx - w * 0.24, y0 - 1, w * 0.48, 2);

    // Glowing Release Cap at tail end (draggable end handle!)
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.roundRect(cx - w * 0.46, y1 - 5.5, w * 0.92, 11, 4);
    ctx.fill();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.fillRect(cx - 8, y1 - 1, 16, 2);

    if (conflict) {
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 2]);
      ctx.strokeRect(cx - w * 0.5 - 3, y1 - 8, w + 6, y0 - y1 + 16);
      ctx.setLineDash([]);
    }

    if (selected) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - w * 0.5 - 3, y1 - 8, w + 6, y0 - y1 + 16);
    }
  }

  private drawSlideNote(
    ctx: CanvasRenderingContext2D,
    n: ChartNote,
    selected: boolean,
    conflict: boolean
  ): void {
    const pts =
      n.points && n.points.length >= 2
        ? n.points
        : [
            { timeMs: n.timeMs, lane: n.lane },
            { timeMs: n.endTimeMs ?? n.timeMs + 400, lane: n.lane },
          ];
    this.drawSlidePoints(ctx, pts, selected, conflict);
  }

  private drawSlidePoints(
    ctx: CanvasRenderingContext2D,
    pts: SlidePoint[],
    highlight: boolean,
    conflict: boolean
  ): void {
    const laneW = this.getLaneWidth();
    const halfW = laneW * 0.28;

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

    ctx.fillStyle = highlight ? 'rgba(253, 164, 175, 0.72)' : 'rgba(251, 113, 133, 0.5)';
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
    ctx.strokeStyle = conflict ? '#fb7185' : highlight ? '#ffffff' : '#fb7185';
    ctx.lineWidth = highlight || conflict ? 2.2 : 1.5;
    ctx.stroke();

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
        const tailY = this.timeToY(n.endTimeMs);
        if (Math.hypot(x - hx, y - tailY) <= 18) return { noteId: n.id, pointIdx: -1 };
        const headY = this.timeToY(n.timeMs);
        if (Math.hypot(x - hx, y - headY) <= 16) return { noteId: n.id, pointIdx: -2 };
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

  private hitTestRangeHandle(x: number, y: number): 'start' | 'end' | null {
    const range = this.store.getRange();
    if (!range || range.endMs <= range.startMs) return null;
    const left = this.getTrackLeft();
    const right = left + this.getTrackWidth();
    if (x < left - 4 || x > right + 4) return null;

    const yBot = this.timeToY(range.startMs);
    const yTop = this.timeToY(range.endMs);
    const hitPillX = x <= left + 56;
    const distBot = Math.abs(y - yBot);
    const distTop = Math.abs(y - yTop);
    const tolStart = hitPillX ? 18 : 10;
    const tolEnd = hitPillX ? 18 : 10;

    if (distBot <= tolStart && distBot <= distTop) return 'start';
    if (distTop <= tolEnd) return 'end';
    return null;
  }

  private startPinchPan(): void {
    const pts = Array.from(this.activePointers.values());
    if (pts.length < 2) return;
    // Cancel any single-finger edit draft cleanly
    if (this.gestureMode === 'drag-handle' || this.gestureMode === 'move-note') {
      this.store.endGestureUndo(this.dragMutated);
    }
    this.draftSlidePoints = [];
    this.dragNoteId = null;
    this.dragMutated = false;
    this.rangeDragged = false;
    this.marqueeDragged = false;

    this.gestureMode = 'pinch-pan';
    this.pinchStartDist = Math.max(24, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
    this.pinchStartZoomPct = this.zoomPct;
    this.pinchStartMidY = (pts[0].y + pts[1].y) * 0.5;
    this.pinchStartMs = this.playheadMs;
    this.cb.onScrubStart?.();
    this.render();
  }

  private onPointerDown = (e: PointerEvent): void => {
    e.preventDefault();
    const { x, y } = this.getLocalCoords(e);
    this.activePointers.set(e.pointerId, { x, y });

    // Second finger detected -> enter seamless 2-finger pinch-zoom + scroll in ANY tool!
    if (this.activePointers.size === 2) {
      this.startPinchPan();
      return;
    }
    if (this.activePointers.size > 2) return;

    this.activePointerId = e.pointerId;
    this.pointerDownX = x;
    this.pointerDownY = y;
    this.dragMutated = false;

    // 1. Right-side Exact 1:1 Quick Scrub Rail
    if (x >= this.width - this.gutterRight - 4) {
      this.gestureMode = 'scrub-rail';
      this.scrubThumbY = y;
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic/unsupported capture
      }
      this.cb.onScrubStart?.();
      this.scrubFromRailY(y);
      return;
    }

    // 2. Left bar-number gutter -> smooth vertical pan
    if (x < this.gutterLeft) {
      this.gestureMode = 'pan';
      this.panStartY = y;
      this.panStartMs = this.playheadMs;
      this.cb.onScrubStart?.();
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

    // 3.5 Active Range A/B handle resizing (always available when a range band is visible)
    if (this.tool === 'select') {
      const rangeEdge = this.hitTestRangeHandle(x, y);
      if (rangeEdge) {
        const range = this.store.getRange();
        if (range) {
          this.gestureMode = 'drag-range-handle';
          this.dragRangeEdge = rangeEdge;
          this.draftRangeStartMs = range.startMs;
          this.draftRangeCurrentMs = range.endMs;
          return;
        }
      }
    }

    // 4. Direct note handle resize (Hold head/tail or Slide waypoint)
    // Skip in range mode so dragging always sweeps the A–B range cleanly.
    if (
      this.tool === 'hold' ||
      this.tool === 'slide' ||
      this.tool === 'tap' ||
      (this.tool === 'select' && this.selectionMode !== 'range')
    ) {
      const handle = this.hitTestHandle(x, y);
      if (handle) {
        this.gestureMode = 'drag-handle';
        this.dragNoteId = handle.noteId;
        this.dragPointIdx = handle.pointIdx;
        this.store.beginGestureUndo();
        this.store.setSelection([handle.noteId]);
        return;
      }
    }

    // 5. Select tool: dispatch strictly by Single / Multi / Range selectionMode
    if (this.tool === 'select') {
      if (this.selectionMode === 'range') {
        this.gestureMode = 'draw-range';
        this.draftRangeStartMs = snappedMs;
        this.draftRangeCurrentMs = snappedMs;
        this.rangeDragged = false;
        this.render();
        return;
      }

      const hit = this.hitTestNote(x, y);
      const isMulti = this.selectionMode === 'multi' || e.shiftKey || e.ctrlKey || e.metaKey;

      if (hit) {
        if (isMulti) {
          this.store.toggleSelect(hit.id);
          if (!this.store.getSelectedIds().has(hit.id)) {
            this.gestureMode = 'none';
            return;
          }
        } else if (!this.store.getSelectedIds().has(hit.id)) {
          this.store.setSelection([hit.id]);
        }

        this.gestureMode = 'move-note';
        this.dragNoteId = hit.id;
        this.dragAnchorTimeMs = hit.timeMs;
        this.dragAnchorLane = hit.lane;
        this.panStartY = y;
        this.dragSnapshots.clear();
        for (const n of this.store.getSelectedNotes()) {
          this.dragSnapshots.set(n.id, {
            ...n,
            points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
          });
        }
        this.store.beginGestureUndo();
        return;
      }

      // Empty track area in Multi mode -> Marquee box selection (preserves existing selection)
      if (isMulti) {
        this.gestureMode = 'marquee';
        this.marqueeStartX = x;
        this.marqueeStartY = y;
        this.marqueeCurrentX = x;
        this.marqueeCurrentY = y;
        this.marqueeStartMs = snappedMs;
        this.marqueeCurrentMs = snappedMs;
        this.marqueeDragged = false;
        this.render();
        return;
      }

      // Empty track area in Single mode -> clear selection & pan timeline smoothly
      this.store.clearSelection();
      this.gestureMode = 'pan';
      this.panStartY = y;
      this.panStartMs = this.playheadMs;
      this.cb.onScrubStart?.();
      return;
    }

    // 6. Tap Tool: toggle tap note at snapped slot (tapping existing Hold/Slide selects it cleanly)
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

    // 7. Hold Tool: press & drag upward/downward (with 10px anti-micro-hold threshold; quick tap = clean 1 beat)
    if (this.tool === 'hold') {
      this.gestureMode = 'draw-hold';
      this.draftLane = lane;
      this.draftStartMs = snappedMs;
      this.draftCurrentMs = snappedMs + Math.round(this.store.getBeatMs());
      this.holdDragged = false;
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
    const { x, y } = this.getLocalCoords(e);

    // Update desktop hover ghost preview when idle
    if (this.gestureMode === 'none') {
      if (e.pointerType === 'mouse') {
        const lane = this.xToLane(x);
        if (lane !== null && y >= 0 && y <= this.height) {
          this.hoverPos = {
            x,
            y,
            lane,
            snappedMs: this.store.snapMs(this.yToTime(y), this.snap),
          };
          this.render();
        } else if (this.hoverPos) {
          this.hoverPos = null;
          this.render();
        }
      }
      return;
    }

    // Update tracked multi-touch pointer coordinates
    if (this.activePointers.has(e.pointerId)) {
      this.activePointers.set(e.pointerId, { x, y });
    }

    // Handle 2-finger pinch-to-zoom & scroll
    if (this.gestureMode === 'pinch-pan' && this.activePointers.size >= 2) {
      e.preventDefault();
      const pts = Array.from(this.activePointers.values());
      const dist = Math.max(24, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midY = (pts[0].y + pts[1].y) * 0.5;

      const scale = dist / this.pinchStartDist;
      const nextZoom = Math.max(
        TIMELINE_MIN_ZOOM_PCT,
        Math.min(TIMELINE_MAX_ZOOM_PCT, Math.round(this.pinchStartZoomPct * scale))
      );
      if (nextZoom !== this.zoomPct) {
        this.zoomPct = nextZoom;
        this.pxPerSec = zoomPctToPxPerSec(nextZoom);
        this.cb.onZoomChange?.(nextZoom);
      }

      const dy = midY - this.pinchStartMidY;
      const newMs = this.pinchStartMs + (dy / this.pxPerSec) * 1000;
      this.setPlayheadMs(newMs);
      this.cb.onPlayheadScrub(this.playheadMs);
      this.render();
      return;
    }

    if (this.activePointerId !== e.pointerId) return;
    e.preventDefault();

    if (this.gestureMode === 'scrub-rail') {
      this.scrubThumbY = y;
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

    if (this.gestureMode === 'drag-range-handle') {
      const existing = this.store.getRange();
      if (!existing) return;
      const minSpan = Math.max(40, Math.round(this.store.getBeatMs() / (this.snap === 0 ? 4 : this.snap)));
      if (this.dragRangeEdge === 'start') {
        const nextStart = Math.min(existing.endMs - minSpan, snappedMs);
        this.store.setRange(nextStart, existing.endMs, this.selectionFilter);
      } else {
        const nextEnd = Math.max(existing.startMs + minSpan, snappedMs);
        this.store.setRange(existing.startMs, nextEnd, this.selectionFilter);
      }
      this.render();
      return;
    }

    if (this.gestureMode === 'draw-range') {
      if (!this.rangeDragged && Math.abs(y - this.pointerDownY) >= 8) {
        this.rangeDragged = true;
      }
      if (this.rangeDragged) {
        this.draftRangeCurrentMs = snappedMs;
        this.render();
      }
      return;
    }

    if (this.gestureMode === 'marquee') {
      if (
        !this.marqueeDragged &&
        Math.hypot(x - this.pointerDownX, y - this.pointerDownY) >= 8
      ) {
        this.marqueeDragged = true;
      }
      if (this.marqueeDragged) {
        const left = this.getTrackLeft();
        const right = left + this.getTrackWidth();
        this.marqueeCurrentX = Math.max(left, Math.min(right, x));
        this.marqueeCurrentY = Math.max(0, Math.min(this.height, y));
        this.marqueeCurrentMs = this.store.snapMs(this.yToTime(this.marqueeCurrentY), this.snap);
        this.render();
      }
      return;
    }

    if (this.gestureMode === 'draw-hold') {
      if (!this.holdDragged && Math.abs(y - this.pointerDownY) >= 10) {
        this.holdDragged = true;
      }
      if (this.holdDragged) {
        this.draftCurrentMs = snappedMs;
        this.render();
      }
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
      this.dragMutated = true;
      this.store.updateNote(
        this.dragNoteId,
        (note) => {
          if (this.dragPointIdx === -1 && note.type === 'hold') {
            note.endTimeMs = Math.max(note.timeMs + 140, snappedMs);
          } else if (this.dragPointIdx === -2 && note.type === 'hold') {
            const maxStart = (note.endTimeMs ?? note.timeMs + 300) - 140;
            note.timeMs = Math.max(0, Math.min(maxStart, snappedMs));
            if (lane !== null) note.lane = lane;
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

    if (this.gestureMode === 'move-note' && this.dragSnapshots.size > 0) {
      const dy = this.panStartY - y;
      const newAnchorStart = this.store.snapMs(
        this.dragAnchorTimeMs + (dy / this.pxPerSec) * 1000,
        this.snap
      );
      const deltaMs = newAnchorStart - this.dragAnchorTimeMs;
      const deltaLane = lane !== null ? lane - this.dragAnchorLane : 0;
      if (deltaMs !== 0 || deltaLane !== 0) {
        this.dragMutated = true;
        this.store.moveNotesFromSnapshots(this.dragSnapshots, deltaMs, deltaLane);
        this.render();
      }
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.activePointers.delete(e.pointerId);

    if (this.gestureMode === 'pinch-pan') {
      if (this.activePointers.size === 0) {
        this.gestureMode = 'none';
        this.activePointerId = null;
        this.cb.onScrubEnd?.(this.playheadMs);
        this.render();
      }
      return;
    }

    if (this.activePointerId !== e.pointerId) return;

    if (this.gestureMode === 'scrub-rail') {
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      this.cb.onScrubEnd?.(this.playheadMs);
    } else if (this.gestureMode === 'pan') {
      this.cb.onScrubEnd?.(this.playheadMs);
    } else if (this.gestureMode === 'drag-handle' || this.gestureMode === 'move-note') {
      this.store.endGestureUndo(this.dragMutated);
      this.dragSnapshots.clear();
    } else if (this.gestureMode === 'draw-range') {
      if (this.rangeDragged && Math.abs(this.draftRangeCurrentMs - this.draftRangeStartMs) > 10) {
        this.pendingRangeAnchorMs = null;
        this.cb.onPendingAnchorChange?.(null);
        const count = this.store.setRange(
          this.draftRangeStartMs,
          this.draftRangeCurrentMs,
          this.selectionFilter
        );
        const s = Math.min(this.draftRangeStartMs, this.draftRangeCurrentMs);
        const en = Math.max(this.draftRangeStartMs, this.draftRangeCurrentMs);
        this.cb.onStatusHint(
          `Rentang ${this.store.formatBarBeat(s)}–${this.store.formatBarBeat(en)} (${count} Note) • Seret handle A/B untuk ubah`
        );
      } else {
        // 2-tap touch-friendly Range A -> B placement!
        if (this.pendingRangeAnchorMs === null) {
          this.pendingRangeAnchorMs = this.draftRangeStartMs;
          this.cb.onPendingAnchorChange?.(this.pendingRangeAnchorMs);
          this.cb.onStatusHint(
            `Titik Awal A di ${this.store.formatBarBeat(this.pendingRangeAnchorMs)} — Ketuk titik akhir B pada timeline`
          );
        } else {
          const a = this.pendingRangeAnchorMs;
          const b = this.draftRangeStartMs;
          this.pendingRangeAnchorMs = null;
          this.cb.onPendingAnchorChange?.(null);
          if (Math.abs(b - a) >= 20) {
            const count = this.store.setRange(a, b, this.selectionFilter);
            const s = Math.min(a, b);
            const en = Math.max(a, b);
            this.cb.onStatusHint(
              `Rentang ${this.store.formatBarBeat(s)}–${this.store.formatBarBeat(en)} (${count} Note)`
            );
          }
        }
      }
      this.rangeDragged = false;
    } else if (this.gestureMode === 'marquee') {
      if (this.marqueeDragged) {
        const left = this.getTrackLeft();
        const trackW = this.getTrackWidth();
        const x0 = Math.min(this.marqueeStartX, this.marqueeCurrentX);
        const x1 = Math.max(this.marqueeStartX, this.marqueeCurrentX);
        const minL = Math.max(0, Math.min(3, Math.floor(((x0 - left) / trackW) * 4))) as LaneIndex;
        const maxL = Math.max(0, Math.min(3, Math.floor(((x1 - left) / trackW) * 4))) as LaneIndex;
        this.store.selectInBox(
          this.marqueeStartMs,
          this.marqueeCurrentMs,
          minL,
          maxL,
          true,
          this.selectionFilter
        );
      }
      this.marqueeDragged = false;
    } else if (this.gestureMode === 'draw-hold') {
      const start = Math.min(this.draftStartMs, this.draftCurrentMs);
      const end = Math.max(this.draftStartMs, this.draftCurrentMs);
      this.store.addHoldNote(this.draftLane, start, end);
    } else if (this.gestureMode === 'draw-slide') {
      if (this.draftSlidePoints.length >= 2) {
        this.store.addSlideNote(this.draftSlidePoints);
      } else if (this.draftSlidePoints.length === 1) {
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
    this.dragMutated = false;
    this.render();
  };

  private onPointerLeave = (): void => {
    if (this.hoverPos) {
      this.hoverPos = null;
      this.render();
    }
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const dir: 1 | -1 = e.deltaY < 0 ? 1 : -1;
      this.setZoomPct(stepZoomPct(this.zoomPct, dir));
      return;
    }
    const deltaMs = (-e.deltaY / this.pxPerSec) * 1000;
    this.setPlayheadMs(this.playheadMs + deltaMs);
    this.cb.onPlayheadScrub(this.playheadMs);
    this.render();
  };

  private scrubFromRailY(y: number): void {
    const dur = Math.max(1000, this.store.getChart().durationMs);
    const nextMs = scrubberYToTime(y, dur, this.height, RAIL_PAD_PX);
    this.setPlayheadMs(nextMs);
    this.cb.onPlayheadScrub(this.playheadMs);
    this.render();
  }
}
