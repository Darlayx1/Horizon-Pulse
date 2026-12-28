import type { LaneIndex, SlidePoint } from '../types/chart';
import type { SnapDivision } from '../types/editor';
import type { EditorStateStore } from './EditorStateStore';

interface ActiveTouchRecord {
  startMs: number;
  startLane: LaneIndex;
  points: SlidePoint[];
}

/**
 * Real-time Tap-to-Chart Live Recorder for Mobile Track Editor!
 * While the song plays, players tap, hold, or slide across the 4 live pads at the bottom
 * of the editor — automatically committing snapped Tap, Hold, or Slide notes straight to the chart.
 */
export class LiveRecorder {
  private store: EditorStateStore;
  private activeTouches = new Map<number, ActiveTouchRecord>();
  private snap: SnapDivision = 4;

  constructor(store: EditorStateStore) {
    this.store = store;
  }

  setSnap(snap: SnapDivision): void {
    this.snap = snap;
  }

  pointerDown(pointerId: number, lane: LaneIndex, currentTimeMs: number): void {
    const snapped = this.store.snapMs(currentTimeMs, this.snap);
    this.activeTouches.set(pointerId, {
      startMs: snapped,
      startLane: lane,
      points: [{ timeMs: snapped, lane }],
    });
  }

  pointerMove(pointerId: number, lane: LaneIndex, currentTimeMs: number): void {
    const rec = this.activeTouches.get(pointerId);
    if (!rec) return;
    const last = rec.points[rec.points.length - 1];
    if (lane !== last.lane) {
      const snapped = this.store.snapMs(currentTimeMs, this.snap);
      if (snapped > last.timeMs + 40) {
        rec.points.push({ timeMs: snapped, lane });
      }
    }
  }

  pointerUp(pointerId: number, currentTimeMs: number): 'tap' | 'hold' | 'slide' | null {
    const rec = this.activeTouches.get(pointerId);
    if (!rec) return null;
    this.activeTouches.delete(pointerId);

    const endMs = this.store.snapMs(currentTimeMs, this.snap);
    const durMs = endMs - rec.startMs;

    // Moved across lanes -> Slide note!
    if (rec.points.length >= 2) {
      const last = rec.points[rec.points.length - 1];
      if (endMs > last.timeMs + 60) {
        rec.points.push({ timeMs: endMs, lane: last.lane });
      }
      this.store.addSlideNote(rec.points);
      return 'slide';
    }

    // Held longer than ~240ms -> Hold note!
    if (durMs >= Math.max(240, this.store.getBeatMs() * 0.45)) {
      this.store.addHoldNote(rec.startLane, rec.startMs, endMs);
      return 'hold';
    }

    // Quick touch -> Tap note!
    this.store.addTapNote(rec.startLane, rec.startMs);
    return 'tap';
  }

  clear(): void {
    this.activeTouches.clear();
  }
}
