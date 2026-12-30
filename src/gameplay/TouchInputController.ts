import type { LaneIndex } from '../types/chart';
import type { KeyBindings4, TouchMarginMode } from '../types/gameplay';
import { DEFAULT_KEY_BINDINGS } from '../storage/settings';

export interface TouchInputCallbacks {
  getHighwayBounds: () => { leftNorm: number; rightNorm: number };
  onDown: (pointerId: number, lane: LaneIndex, laneFloat: number, eventPerfMs: number) => void;
  onMove: (pointerId: number, lane: LaneIndex, laneFloat: number, eventPerfMs: number) => void;
  onUp: (pointerId: number, lane: LaneIndex, eventPerfMs: number) => void;
  onLanePressVisual: (lane: LaneIndex, pressed: boolean) => void;
}

/**
 * Validates a DOM `Event.timeStamp` against `performance.now()` and returns a trustworthy
 * high-resolution timestamp in the `performance.now()` domain. Falls back cleanly on synthetic
 * events or browsers where `timeStamp` uses epoch ms instead of monotonic ms.
 */
export function resolveEventPerfTimeMs(
  eventTimeStamp: number,
  perfNow: number = performance.now()
): number {
  if (
    typeof eventTimeStamp === 'number' &&
    Number.isFinite(eventTimeStamp) &&
    eventTimeStamp > 0 &&
    eventTimeStamp <= perfNow + 2 &&
    perfNow - eventTimeStamp <= 80
  ) {
    return Math.min(perfNow, eventTimeStamp);
  }
  return perfNow;
}

/**
 * Zero-Reflow Multi-Touch Pointer & Customizable Keyboard Input Controller (120–240Hz Touch Ready).
 * - Caches target bounding rect & 3D-projected highway bounds on attach and viewport resize,
 *   eliminating forced synchronous layout & Vector3 allocations on every pointerdown/pointermove event!
 * - Supports customizable 4-lane keyboard bindings and Normal (8%) / Wide (14%) outer thumb margins.
 */
export class TouchInputController {
  private target: HTMLElement;
  private cb: TouchInputCallbacks;
  private active = false;
  private pointerLane = new Map<number, LaneIndex>();
  private keyDown = new Set<string>();
  private laneRefCount = [0, 0, 0, 0];

  // Cached layout & projection bounds (refreshed only on attach / resize / orientationchange)
  private cachedRectLeft = 0;
  private cachedRectWidth = 1;
  private cachedLeftNorm = 0.16;
  private cachedRightNorm = 0.84;

  private marginRatio = 0.08;
  private keyToLane = new Map<string, LaneIndex>();
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    target: HTMLElement,
    callbacks: TouchInputCallbacks,
    touchMargin: TouchMarginMode = 'normal',
    keyBindings: KeyBindings4 = DEFAULT_KEY_BINDINGS
  ) {
    this.target = target;
    this.cb = callbacks;
    this.setConfig(touchMargin, keyBindings);
  }

  setConfig(touchMargin: TouchMarginMode, keyBindings: KeyBindings4): void {
    this.marginRatio = touchMargin === 'wide' ? 0.14 : 0.08;
    this.keyToLane.clear();
    for (let l = 0; l < 4; l++) {
      const code = keyBindings[l] || DEFAULT_KEY_BINDINGS[l];
      this.keyToLane.set(code, l as LaneIndex);
    }
  }

  /**
   * Refreshes cached DOM bounding rect and 3D-projected highway bounds.
   * Call on attach and whenever the viewport resizes or rotates.
   */
  refreshLayout(): void {
    const rect = this.target.getBoundingClientRect();
    if (rect.width > 10) {
      this.cachedRectLeft = rect.left;
      this.cachedRectWidth = rect.width;
    }
    const bounds = this.cb.getHighwayBounds();
    if (
      Number.isFinite(bounds.leftNorm) &&
      Number.isFinite(bounds.rightNorm) &&
      bounds.rightNorm - bounds.leftNorm >= 0.15
    ) {
      this.cachedLeftNorm = bounds.leftNorm;
      this.cachedRightNorm = bounds.rightNorm;
    }
  }

  attach(): void {
    if (this.active) return;
    this.active = true;
    this.refreshLayout();
    this.target.addEventListener('pointerdown', this.handlePointerDown, { passive: false });
    window.addEventListener('pointermove', this.handlePointerMove, { passive: false });
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('resize', this.handleViewportResize);
    window.addEventListener('orientationchange', this.handleViewportResize);
    window.addEventListener('blur', this.handleWindowBlur);
    window.visualViewport?.addEventListener('resize', this.handleViewportResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.refreshLayout());
      this.resizeObserver.observe(this.target);
    }
  }

  detach(): void {
    if (!this.active) return;
    this.active = false;
    this.target.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('resize', this.handleViewportResize);
    window.removeEventListener('orientationchange', this.handleViewportResize);
    window.removeEventListener('blur', this.handleWindowBlur);
    window.visualViewport?.removeEventListener('resize', this.handleViewportResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.releaseAllInputs(false);
  }

  /**
   * Releases all currently held pointers and keys so lanePressed visuals & bloom can never get stuck.
   */
  releaseAllInputs(notifyUp = true): void {
    if (notifyUp) {
      const nowPerf = performance.now();
      for (const [pid, lane] of this.pointerLane.entries()) {
        this.cb.onUp(pid, lane, nowPerf);
      }
      for (const code of this.keyDown) {
        const lane = this.keyToLane.get(code);
        if (lane !== undefined) {
          this.cb.onUp(10_000 + lane, lane, nowPerf);
        }
      }
    }
    this.pointerLane.clear();
    this.keyDown.clear();
    this.laneRefCount.fill(0);
    for (let l = 0; l < 4; l++) this.cb.onLanePressVisual(l as LaneIndex, false);
  }

  private handleWindowBlur = (): void => {
    this.releaseAllInputs(true);
  };

  private handleViewportResize = (): void => {
    this.refreshLayout();
  };

  /**
   * Returns the configured outer thumb capture margin in normalized viewport X units.
   */
  getOuterMarginNorm(): number {
    const span = Math.max(0.2, this.cachedRightNorm - this.cachedLeftNorm);
    return span * this.marginRatio;
  }

  /**
   * Pure arithmetic mapping from clientX to lane (0..3) — 0 DOM reads, 0 allocations!
   * Locks all 3 inner lane dividers (L0|L1 at 25%, L1|L2 at 50%, L2|L3 at 75%) 1:1 to the
   * 3D-projected highway width while outer thumb margins capture L0/L3 cleanly beyond the rails.
   */
  mapClientXToLane(clientX: number): { lane: LaneIndex; laneFloat: number } {
    const normX = (clientX - this.cachedRectLeft) / this.cachedRectWidth;
    const span = Math.max(0.2, this.cachedRightNorm - this.cachedLeftNorm);
    const t = (normX - this.cachedLeftNorm) / span;
    const raw = t * 4 - 0.5;
    const laneFloat = Math.max(0, Math.min(3, raw));
    const lane = Math.max(0, Math.min(3, Math.round(laneFloat))) as LaneIndex;
    return { lane, laneFloat };
  }

  private incLane(lane: LaneIndex): void {
    this.laneRefCount[lane] += 1;
    if (this.laneRefCount[lane] === 1) this.cb.onLanePressVisual(lane, true);
  }

  private decLane(lane: LaneIndex): void {
    this.laneRefCount[lane] = Math.max(0, this.laneRefCount[lane] - 1);
    if (this.laneRefCount[lane] === 0) this.cb.onLanePressVisual(lane, false);
  }

  private handlePointerDown = (e: PointerEvent): void => {
    if ((e.target as HTMLElement | null)?.closest('button, input, select, .hud-interactive')) {
      return;
    }
    e.preventDefault();
    const evPerfMs = resolveEventPerfTimeMs(e.timeStamp);
    const { lane, laneFloat } = this.mapClientXToLane(e.clientX);
    this.pointerLane.set(e.pointerId, lane);
    this.incLane(lane);
    this.cb.onDown(e.pointerId, lane, laneFloat, evPerfMs);
  };

  private handlePointerMove = (e: PointerEvent): void => {
    const prevLane = this.pointerLane.get(e.pointerId);
    if (prevLane === undefined) return;
    const evPerfMs = resolveEventPerfTimeMs(e.timeStamp);
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      this.pointerLane.delete(e.pointerId);
      this.decLane(prevLane);
      this.cb.onUp(e.pointerId, prevLane, evPerfMs);
      return;
    }
    e.preventDefault();
    const { lane, laneFloat } = this.mapClientXToLane(e.clientX);
    if (lane !== prevLane) {
      this.decLane(prevLane);
      this.incLane(lane);
      this.pointerLane.set(e.pointerId, lane);
    }
    this.cb.onMove(e.pointerId, lane, laneFloat, evPerfMs);
  };

  private handlePointerUp = (e: PointerEvent): void => {
    const prevLane = this.pointerLane.get(e.pointerId);
    if (prevLane === undefined) return;
    const evPerfMs = resolveEventPerfTimeMs(e.timeStamp);
    this.pointerLane.delete(e.pointerId);
    this.decLane(prevLane);
    this.cb.onUp(e.pointerId, prevLane, evPerfMs);
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    const lane = this.keyToLane.get(e.code);
    if (lane === undefined) return;
    if (this.keyDown.has(e.code)) return;
    const evPerfMs = resolveEventPerfTimeMs(e.timeStamp);
    this.keyDown.add(e.code);
    const virtualId = 10_000 + lane;
    this.incLane(lane);
    this.cb.onDown(virtualId, lane, lane, evPerfMs);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    const lane = this.keyToLane.get(e.code);
    if (lane === undefined) return;
    if (!this.keyDown.has(e.code)) return;
    const evPerfMs = resolveEventPerfTimeMs(e.timeStamp);
    this.keyDown.delete(e.code);
    const virtualId = 10_000 + lane;
    this.decLane(lane);
    this.cb.onUp(virtualId, lane, evPerfMs);
  };
}
