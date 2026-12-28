import type { LaneIndex } from '../types/chart';

export interface TouchInputCallbacks {
  getHighwayBounds: () => { leftNorm: number; rightNorm: number };
  onDown: (pointerId: number, lane: LaneIndex, laneFloat: number) => void;
  onMove: (pointerId: number, lane: LaneIndex, laneFloat: number) => void;
  onUp: (pointerId: number, lane: LaneIndex) => void;
  onLanePressVisual: (lane: LaneIndex, pressed: boolean) => void;
}

const KEY_TO_LANE: Record<string, LaneIndex> = {
  KeyD: 0,
  KeyF: 1,
  KeyJ: 2,
  KeyK: 3,
};

/**
 * Multi-touch Pointer & Keyboard Input Controller tailored for Landscape Mobile/Tablet play.
 * Maps touchscreen X coordinates directly against the 3D-projected 4-lane highway with generous
 * outer thumb margins so players never miss edge taps.
 */
export class TouchInputController {
  private target: HTMLElement;
  private cb: TouchInputCallbacks;
  private active = false;
  private pointerLane = new Map<number, LaneIndex>();
  private keyDown = new Set<string>();
  private laneRefCount = [0, 0, 0, 0];

  constructor(target: HTMLElement, callbacks: TouchInputCallbacks) {
    this.target = target;
    this.cb = callbacks;
  }

  attach(): void {
    if (this.active) return;
    this.active = true;
    this.target.addEventListener('pointerdown', this.handlePointerDown, { passive: false });
    window.addEventListener('pointermove', this.handlePointerMove, { passive: false });
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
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
    this.pointerLane.clear();
    this.keyDown.clear();
    this.laneRefCount.fill(0);
    for (let l = 0; l < 4; l++) this.cb.onLanePressVisual(l as LaneIndex, false);
  }

  private mapClientXToLane(clientX: number): { lane: LaneIndex; laneFloat: number } {
    const rect = this.target.getBoundingClientRect();
    const normX = (clientX - rect.left) / Math.max(1, rect.width);
    const { leftNorm, rightNorm } = this.cb.getHighwayBounds();
    const span = Math.max(0.2, rightNorm - leftNorm);
    // Slightly widen outer hit regions by 8% of highway width for ergonomic mobile thumbs
    const pad = span * 0.08;
    const t = (normX - (leftNorm - pad)) / (span + pad * 2);
    const raw = t * 4 - 0.5; // maps [0..1] -> [-0.5..3.5] where lane centers are 0, 1, 2, 3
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
    // Do not hijack clicks on HUD buttons (pause, etc.)
    if ((e.target as HTMLElement | null)?.closest('button, input, select, .hud-interactive')) {
      return;
    }
    e.preventDefault();
    const { lane, laneFloat } = this.mapClientXToLane(e.clientX);
    this.pointerLane.set(e.pointerId, lane);
    this.incLane(lane);
    this.cb.onDown(e.pointerId, lane, laneFloat);
  };

  private handlePointerMove = (e: PointerEvent): void => {
    const prevLane = this.pointerLane.get(e.pointerId);
    if (prevLane === undefined) return;
    e.preventDefault();
    const { lane, laneFloat } = this.mapClientXToLane(e.clientX);
    if (lane !== prevLane) {
      this.decLane(prevLane);
      this.incLane(lane);
      this.pointerLane.set(e.pointerId, lane);
    }
    this.cb.onMove(e.pointerId, lane, laneFloat);
  };

  private handlePointerUp = (e: PointerEvent): void => {
    const prevLane = this.pointerLane.get(e.pointerId);
    if (prevLane === undefined) return;
    this.pointerLane.delete(e.pointerId);
    this.decLane(prevLane);
    this.cb.onUp(e.pointerId, prevLane);
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    const lane = KEY_TO_LANE[e.code];
    if (lane === undefined) return;
    if (this.keyDown.has(e.code)) return;
    this.keyDown.add(e.code);
    const virtualId = 10_000 + lane;
    this.incLane(lane);
    this.cb.onDown(virtualId, lane, lane);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    const lane = KEY_TO_LANE[e.code];
    if (lane === undefined) return;
    if (!this.keyDown.has(e.code)) return;
    this.keyDown.delete(e.code);
    const virtualId = 10_000 + lane;
    this.decLane(lane);
    this.cb.onUp(virtualId, lane);
  };
}
