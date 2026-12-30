import {
  computeTotalJudgments,
  type BiomeId,
  type ChartData,
  type ChartNote,
  type LaneIndex,
  type SlidePoint,
} from '../types/chart';
import type {
  ClipboardPayload,
  NoteTypeFilter,
  PasteMode,
  SelectionFilter,
  SelectionSummary,
  SnapDivision,
  TimeRange,
} from '../types/editor';

function cloneNote(n: ChartNote): ChartNote {
  return {
    ...n,
    points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
  };
}

function cloneChart(c: ChartData): ChartData {
  return {
    ...c,
    notes: c.notes.map(cloneNote),
  };
}

let uidSeq = 0;
function uid(): string {
  uidSeq = (uidSeq + 1) & 0xffff;
  return `ed-${Date.now().toString(36)}-${uidSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function clampLane(lane: number): LaneIndex {
  return Math.max(0, Math.min(3, Math.round(lane))) as LaneIndex;
}

function normalizeLanes(lanes?: LaneIndex[]): LaneIndex[] | undefined {
  if (!lanes || lanes.length === 0) return undefined;
  const unique = Array.from(new Set(lanes.map(clampLane))).sort((a, b) => a - b);
  return unique.length === 4 ? undefined : unique;
}

function cloneRange(range: TimeRange | null): TimeRange | null {
  if (!range) return null;
  return {
    startMs: range.startMs,
    endMs: range.endMs,
    lanes: range.lanes ? [...range.lanes] : undefined,
  };
}

function noteMatchesFilter(note: ChartNote, filter?: SelectionFilter): boolean {
  if (!filter) return true;
  if (filter.noteType && filter.noteType !== 'all' && note.type !== filter.noteType) {
    return false;
  }
  const lanes = normalizeLanes(filter.lanes);
  if (lanes && !lanes.includes(note.lane)) {
    return false;
  }
  return true;
}

function notesConflictSameLane(a: ChartNote, b: ChartNote): boolean {
  if (a.type === 'slide' && a.points && a.points.length >= 2) {
    const aStart = a.points[0];
    const aEnd = a.points[a.points.length - 1];
    if (b.lane === aStart.lane && Math.abs(b.timeMs - aStart.timeMs) < 25) return true;
    if (b.lane === aEnd.lane && Math.abs(b.timeMs - aEnd.timeMs) < 25) return true;
    if (b.type === 'slide' && b.points && b.points.length >= 2) {
      const bStart = b.points[0];
      const bEnd = b.points[b.points.length - 1];
      if (aStart.lane === bStart.lane && Math.abs(aStart.timeMs - bStart.timeMs) < 25) return true;
      if (aEnd.lane === bEnd.lane && Math.abs(aEnd.timeMs - bEnd.timeMs) < 25) return true;
    }
    if (b.type === 'hold' && b.endTimeMs !== undefined && b.lane === aStart.lane) {
      if (aStart.timeMs >= b.timeMs - 25 && aStart.timeMs <= b.endTimeMs + 25) return true;
    }
    return false;
  }

  if (b.type === 'slide' && b.points && b.points.length >= 2) {
    return notesConflictSameLane(b, a);
  }

  if (a.lane !== b.lane) return false;
  const aEnd = a.type === 'hold' ? (a.endTimeMs ?? a.timeMs) : a.timeMs;
  const bEnd = b.type === 'hold' ? (b.endTimeMs ?? b.timeMs) : b.timeMs;
  return !(aEnd < b.timeMs - 25 || a.timeMs > bEnd + 25);
}

/**
 * Pure, testable state store for the Horizon Pulse Track Editor.
 * Handles BPM/Offset grid snapping, 50-step Undo/Redo (including atomic gesture undo for drags),
 * Single/Multi/Range selection with lane & type filtering, range-anchored Cut/Copy/Paste
 * (safe-merge & overwrite-range), range-aligned Duplicate, strict-scope transforms (Mirror Lanes,
 * Lane Shift, Special toggle, Quantize, Time Shift), Same-Lane Overlap Detection/Cleanup,
 * and Chart JSON serialization.
 */
export class EditorStateStore {
  private chart: ChartData;
  private undoStack: ChartData[] = [];
  private redoStack: ChartData[] = [];
  private gestureUndoSnapshot: ChartData | null = null;
  private selectedIds = new Set<string>();
  private activeRange: TimeRange | null = null;
  private clipboardData: ClipboardPayload | null = null;
  private dirty = false;
  private listeners = new Set<() => void>();

  constructor(initialChart: ChartData) {
    this.chart = cloneChart(initialChart);
    this.normalizeChart();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private pushUndo(): void {
    this.undoStack.push(cloneChart(this.chart));
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack = [];
    this.dirty = true;
  }

  /**
   * Captures a single Undo snapshot before a continuous drag/resize gesture begins.
   * Call `endGestureUndo(didMutate)` on pointerup to commit it atomically.
   */
  beginGestureUndo(): void {
    this.gestureUndoSnapshot = cloneChart(this.chart);
  }

  endGestureUndo(didMutate: boolean): void {
    if (didMutate && this.gestureUndoSnapshot) {
      this.undoStack.push(this.gestureUndoSnapshot);
      if (this.undoStack.length > 50) this.undoStack.shift();
      this.redoStack = [];
      this.dirty = true;
      this.emit();
    }
    this.gestureUndoSnapshot = null;
  }

  private normalizeChart(): void {
    const dur = Math.max(1000, this.chart.durationMs || 60000);
    const seenIds = new Set<string>();

    for (let i = 0; i < this.chart.notes.length; i++) {
      const n = this.chart.notes[i];
      if (!n.id || seenIds.has(n.id)) {
        n.id = uid();
      }
      seenIds.add(n.id);
      n.lane = clampLane(n.lane);
      n.timeMs = Math.max(0, Math.min(dur, Math.round(n.timeMs)));

      if (n.type === 'hold') {
        const minEnd = Math.min(dur, n.timeMs + 100);
        const rawEnd = n.endTimeMs ?? n.timeMs + 300;
        n.endTimeMs = Math.max(minEnd, Math.min(dur, Math.round(rawEnd)));
      } else if (n.type === 'slide') {
        if (!n.points || n.points.length < 2) {
          n.points = [
            { timeMs: n.timeMs, lane: n.lane },
            {
              timeMs: Math.min(dur, Math.max(n.timeMs + 160, Math.round(n.endTimeMs ?? n.timeMs + 400))),
              lane: (n.lane < 3 ? n.lane + 1 : n.lane - 1) as LaneIndex,
            },
          ];
        } else {
          for (const p of n.points) {
            p.lane = clampLane(p.lane);
            p.timeMs = Math.max(0, Math.min(dur, Math.round(p.timeMs)));
          }
          n.points.sort((a, b) => a.timeMs - b.timeMs);
          for (let k = 1; k < n.points.length; k++) {
            if (n.points[k].timeMs <= n.points[k - 1].timeMs + 40) {
              n.points[k].timeMs = Math.min(dur, n.points[k - 1].timeMs + 60);
            }
          }
        }
        n.lane = n.points[0].lane;
        n.timeMs = n.points[0].timeMs;
        n.endTimeMs = n.points[n.points.length - 1].timeMs;
      } else {
        n.endTimeMs = undefined;
        n.points = undefined;
      }
    }

    this.chart.notes.sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
    this.chart.totalJudgments = computeTotalJudgments(this.chart.notes);
  }

  getChart(): ChartData {
    return this.chart;
  }

  getSnapshot(): ChartData {
    return cloneChart(this.chart);
  }

  isDirty(): boolean {
    return this.dirty;
  }

  markSaved(): void {
    this.dirty = false;
    this.emit();
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(cloneChart(this.chart));
    this.chart = prev;
    this.selectedIds.clear();
    this.activeRange = null;
    this.dirty = true;
    this.emit();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(cloneChart(this.chart));
    this.chart = next;
    this.selectedIds.clear();
    this.activeRange = null;
    this.dirty = true;
    this.emit();
    return true;
  }

  // --- Timing & Grid Math ---

  getBeatMs(): number {
    return 60_000 / Math.max(30, this.chart.bpm);
  }

  getBarMs(): number {
    return this.getBeatMs() * 4;
  }

  msToBeat(timeMs: number): number {
    return (timeMs - this.chart.offsetMs) / this.getBeatMs();
  }

  beatToMs(beat: number): number {
    return Math.round(this.chart.offsetMs + beat * this.getBeatMs());
  }

  /**
   * Converts timeMs to 1-indexed musical bar position (e.g. Beat 1 of Bar 1 = 1.0, Bar 5.1 = 5.0).
   */
  msToBarFloat(timeMs: number): number {
    return 1 + this.msToBeat(timeMs) / 4;
  }

  /**
   * Converts 1-indexed bar position (supports decimals, e.g. 5.5 = Bar 5 beat 3) to clamped timeMs.
   */
  barToMs(barFloat: number): number {
    const dur = Math.max(1000, this.chart.durationMs);
    const beat = (barFloat - 1) * 4;
    return Math.max(0, Math.min(dur, this.beatToMs(beat)));
  }

  /**
   * Formats a timestamp into a compact studio bar.beat string (e.g. "B05.1").
   */
  formatBarBeat(timeMs: number): string {
    const beatFloat = Math.max(0, this.msToBeat(timeMs));
    // Tiny epsilon prevents 3.999999 floating rounding from displaying B01.4 instead of B02.1
    const safeBeat = beatFloat + 1e-4;
    const bar = Math.floor(safeBeat / 4) + 1;
    const beat = Math.floor(safeBeat % 4) + 1;
    return `B${String(bar).padStart(2, '0')}.${beat}`;
  }

  snapMs(rawMs: number, snap: SnapDivision): number {
    const clamped = Math.max(0, Math.min(this.chart.durationMs, rawMs));
    if (snap === 0) return Math.round(clamped);
    const stepMs = this.getBeatMs() / snap;
    const idx = Math.round((clamped - this.chart.offsetMs) / stepMs);
    return Math.max(0, Math.min(this.chart.durationMs, Math.round(this.chart.offsetMs + idx * stepMs)));
  }

  // --- Metadata / Timing Mutations ---

  setBpm(bpm: number): void {
    const clamped = Math.max(40, Math.min(300, Math.round(bpm * 10) / 10));
    if (clamped === this.chart.bpm) return;
    this.pushUndo();
    this.chart.bpm = clamped;
    this.emit();
  }

  setOffsetMs(offsetMs: number, shiftNotes = false): void {
    const clamped = Math.max(-5000, Math.min(10000, Math.round(offsetMs)));
    if (clamped === this.chart.offsetMs) return;
    const delta = clamped - this.chart.offsetMs;
    this.pushUndo();
    this.chart.offsetMs = clamped;
    if (shiftNotes && delta !== 0 && this.chart.notes.length > 0) {
      for (const n of this.chart.notes) {
        n.timeMs = Math.max(0, Math.min(this.chart.durationMs, Math.round(n.timeMs + delta)));
        if (n.endTimeMs !== undefined) {
          n.endTimeMs = Math.max(
            n.timeMs + 100,
            Math.min(this.chart.durationMs, Math.round(n.endTimeMs + delta))
          );
        }
        if (n.points) {
          for (const p of n.points) {
            p.timeMs = Math.max(0, Math.min(this.chart.durationMs, Math.round(p.timeMs + delta)));
          }
        }
      }
      this.normalizeChart();
    }
    this.emit();
  }

  /**
   * Aligns chart duration to the actual decoded AudioBuffer duration without polluting Undo history.
   */
  syncDurationMs(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const rounded = Math.round(durationMs);
    if (Math.abs(this.chart.durationMs - rounded) > 10) {
      this.chart.durationMs = rounded;
      this.emit();
    }
  }

  setMetadata(patch: Partial<Pick<ChartData, 'title' | 'artist' | 'difficulty' | 'level' | 'biome'>>): void {
    this.pushUndo();
    if (patch.title !== undefined) this.chart.title = patch.title;
    if (patch.artist !== undefined) this.chart.artist = patch.artist;
    if (patch.difficulty !== undefined) this.chart.difficulty = patch.difficulty;
    if (patch.level !== undefined) this.chart.level = Math.max(1, Math.min(15, Math.round(patch.level)));
    if (patch.biome !== undefined) this.chart.biome = patch.biome as BiomeId;
    this.emit();
  }

  // --- Note Mutations (with automatic same-lane overlap protection) ---

  addTapNote(lane: LaneIndex, timeMs: number, special?: boolean): ChartNote {
    const t = Math.max(0, Math.min(this.chart.durationMs, Math.round(timeMs)));
    this.pushUndo();
    // Prevent phantom overlaps: remove any note on the same lane within ±25ms
    // or any Hold note whose sustain body spans across `t` on this same lane.
    this.chart.notes = this.chart.notes.filter((n) => {
      if (n.lane !== lane) return true;
      if (Math.abs(n.timeMs - t) < 25) return false;
      if (n.type === 'hold' && n.endTimeMs !== undefined && t >= n.timeMs - 25 && t <= n.endTimeMs + 25) {
        return false;
      }
      return true;
    });
    const note: ChartNote = {
      id: uid(),
      type: 'tap',
      lane,
      timeMs: t,
      ...(special !== undefined ? { special } : {}),
    };
    this.chart.notes.push(note);
    this.normalizeChart();
    this.selectedIds = new Set([note.id]);
    this.activeRange = null;
    this.emit();
    return note;
  }

  addHoldNote(lane: LaneIndex, timeMs: number, endTimeMs: number): ChartNote {
    const start = Math.max(0, Math.min(this.chart.durationMs, Math.round(Math.min(timeMs, endTimeMs))));
    const minLen = Math.max(140, Math.round(this.getBeatMs() * 0.25));
    const end = Math.min(
      this.chart.durationMs,
      Math.round(Math.max(start + minLen, Math.max(timeMs, endTimeMs)))
    );
    this.pushUndo();
    // Clear any same-lane notes overlapping [start - 25 .. end + 25] so holds are always cleanly hittable
    this.chart.notes = this.chart.notes.filter((n) => {
      if (n.lane !== lane) return true;
      const nEnd = n.endTimeMs ?? n.timeMs;
      return nEnd < start - 25 || n.timeMs > end + 25;
    });
    const note: ChartNote = {
      id: uid(),
      type: 'hold',
      lane,
      timeMs: start,
      endTimeMs: end,
    };
    this.chart.notes.push(note);
    this.normalizeChart();
    this.selectedIds = new Set([note.id]);
    this.activeRange = null;
    this.emit();
    return note;
  }

  addSlideNote(points: SlidePoint[]): ChartNote {
    const sorted = [...points]
      .sort((a, b) => a.timeMs - b.timeMs)
      .map((p) => ({
        timeMs: Math.max(0, Math.min(this.chart.durationMs, Math.round(p.timeMs))),
        lane: clampLane(p.lane),
      }));
    if (sorted.length < 2) {
      const p0 = sorted[0] ?? { timeMs: 0, lane: 0 as LaneIndex };
      sorted.push({
        timeMs: Math.min(this.chart.durationMs, p0.timeMs + Math.round(this.getBeatMs())),
        lane: (p0.lane < 3 ? p0.lane + 1 : p0.lane - 1) as LaneIndex,
      });
    }
    const startPt = sorted[0];
    const endPt = sorted[sorted.length - 1];
    this.pushUndo();
    // Clear exact start/end same-lane collisions so slide head is never blocked
    this.chart.notes = this.chart.notes.filter((n) => {
      if (n.lane === startPt.lane && Math.abs(n.timeMs - startPt.timeMs) < 25) return false;
      if (n.lane === endPt.lane && Math.abs(n.timeMs - endPt.timeMs) < 25) return false;
      return true;
    });
    const note: ChartNote = {
      id: uid(),
      type: 'slide',
      lane: startPt.lane,
      timeMs: startPt.timeMs,
      endTimeMs: endPt.timeMs,
      points: sorted,
    };
    this.chart.notes.push(note);
    this.normalizeChart();
    this.selectedIds = new Set([note.id]);
    this.activeRange = null;
    this.emit();
    return note;
  }

  updateNote(id: string, mutator: (note: ChartNote) => void, recordUndo = true): void {
    const target = this.chart.notes.find((n) => n.id === id);
    if (!target) return;
    if (recordUndo) this.pushUndo();
    const current = this.chart.notes.find((n) => n.id === id);
    if (!current) return;
    mutator(current);
    if (current.type === 'slide' && current.points && current.points.length >= 2) {
      current.points.sort((a, b) => a.timeMs - b.timeMs);
      current.lane = current.points[0].lane;
      current.timeMs = current.points[0].timeMs;
      current.endTimeMs = current.points[current.points.length - 1].timeMs;
    } else if (current.type === 'hold') {
      const end = Math.max(current.timeMs + 120, current.endTimeMs ?? current.timeMs + 250);
      current.endTimeMs = Math.min(this.chart.durationMs, end);
    }
    this.normalizeChart();
    this.emit();
  }

  /**
   * Moves multiple selected notes smoothly from their drag-start snapshots without rounding drift.
   */
  moveNotesFromSnapshots(
    snapshots: ReadonlyMap<string, ChartNote>,
    deltaMs: number,
    deltaLane: number
  ): void {
    if (snapshots.size === 0) return;
    const dur = Math.max(1000, this.chart.durationMs);
    for (const n of this.chart.notes) {
      const orig = snapshots.get(n.id);
      if (!orig) continue;

      if (orig.type === 'slide' && orig.points && orig.points.length >= 2) {
        const minL = Math.min(...orig.points.map((p) => p.lane));
        const maxL = Math.max(...orig.points.map((p) => p.lane));
        const clampedLaneShift = Math.max(-minL, Math.min(3 - maxL, deltaLane));
        const origDur = orig.points[orig.points.length - 1].timeMs - orig.points[0].timeMs;
        const newStart = Math.max(0, Math.min(dur - Math.max(60, origDur), Math.round(orig.timeMs + deltaMs)));
        const actualShift = newStart - orig.timeMs;
        n.points = orig.points.map((p) => ({
          timeMs: Math.max(0, Math.min(dur, Math.round(p.timeMs + actualShift))),
          lane: clampLane(p.lane + clampedLaneShift),
        }));
        n.lane = n.points[0].lane;
        n.timeMs = n.points[0].timeMs;
        n.endTimeMs = n.points[n.points.length - 1].timeMs;
      } else if (orig.type === 'hold') {
        const holdDur = Math.max(120, (orig.endTimeMs ?? orig.timeMs + 250) - orig.timeMs);
        const newStart = Math.max(0, Math.min(dur - holdDur, Math.round(orig.timeMs + deltaMs)));
        n.timeMs = newStart;
        n.endTimeMs = Math.min(dur, newStart + holdDur);
        n.lane = clampLane(orig.lane + deltaLane);
      } else {
        n.timeMs = Math.max(0, Math.min(dur, Math.round(orig.timeMs + deltaMs)));
        n.lane = clampLane(orig.lane + deltaLane);
      }
    }
    this.normalizeChart();
    this.emit();
  }

  removeNote(id: string): void {
    if (!this.chart.notes.some((n) => n.id === id)) return;
    this.pushUndo();
    this.chart.notes = this.chart.notes.filter((n) => n.id !== id);
    this.selectedIds.delete(id);
    this.normalizeChart();
    this.emit();
  }

  removeSelected(): number {
    if (this.selectedIds.size === 0) return 0;
    const targets = this.chart.notes.filter((n) => this.selectedIds.has(n.id));
    if (targets.length === 0) {
      this.selectedIds.clear();
      this.activeRange = null;
      this.emit();
      return 0;
    }
    this.pushUndo();
    const removeSet = new Set(targets.map((n) => n.id));
    this.chart.notes = this.chart.notes.filter((n) => !removeSet.has(n.id));
    this.selectedIds.clear();
    this.activeRange = null;
    this.normalizeChart();
    this.emit();
    return targets.length;
  }

  deleteRange(startMs: number, endMs: number, filter?: SelectionFilter): number {
    const dur = Math.max(1000, this.chart.durationMs);
    const s = Math.max(0, Math.min(dur, Math.round(Math.min(startMs, endMs))));
    const e = Math.max(0, Math.min(dur, Math.round(Math.max(startMs, endMs))));
    if (e <= s) return 0;
    const range: TimeRange = { startMs: s, endMs: e, lanes: normalizeLanes(filter?.lanes) };
    const targets = this.getNotesInRange(range, filter?.noteType ?? 'all');
    if (targets.length === 0) return 0;
    this.pushUndo();
    const removeSet = new Set(targets.map((n) => n.id));
    this.chart.notes = this.chart.notes.filter((n) => !removeSet.has(n.id));
    this.selectedIds.clear();
    this.activeRange = null;
    this.normalizeChart();
    this.emit();
    return targets.length;
  }

  replaceAllNotes(notes: ChartNote[]): void {
    this.pushUndo();
    this.chart.notes = notes.map((n) => ({
      ...n,
      id: n.id || uid(),
      points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
    }));
    this.selectedIds.clear();
    this.activeRange = null;
    this.normalizeChart();
    this.emit();
  }

  /**
   * Atomically applies an AI-generated chart (notes + optional BPM/Offset + optional Level/Difficulty)
   * as a single Undo/Redo snapshot so the user can effortlessly revert or compare variations.
   */
  applyAiGeneration(payload: {
    notes: ChartNote[];
    bpm?: number;
    offsetMs?: number;
    difficulty?: string;
    level?: number;
  }): void {
    this.pushUndo();
    if (typeof payload.bpm === 'number' && payload.bpm >= 40 && payload.bpm <= 300) {
      this.chart.bpm = Math.round(payload.bpm * 10) / 10;
    }
    if (typeof payload.offsetMs === 'number') {
      this.chart.offsetMs = Math.max(-5000, Math.min(10000, Math.round(payload.offsetMs)));
    }
    if (typeof payload.difficulty === 'string' && payload.difficulty.trim()) {
      this.chart.difficulty = payload.difficulty.trim();
    }
    if (typeof payload.level === 'number') {
      this.chart.level = Math.max(1, Math.min(15, Math.round(payload.level)));
    }
    this.chart.notes = payload.notes.map((n) => ({
      ...n,
      id: n.id || uid(),
      points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
    }));
    this.selectedIds.clear();
    this.activeRange = null;
    this.normalizeChart();
    this.emit();
  }

  // --- Selection, Range (A–B) & Bulk Power Tools ---

  getSelectedIds(): ReadonlySet<string> {
    return this.selectedIds;
  }

  getSelectedNotes(): ChartNote[] {
    if (this.selectedIds.size === 0) return [];
    return this.chart.notes.filter((n) => this.selectedIds.has(n.id));
  }

  getRange(): TimeRange | null {
    return cloneRange(this.activeRange);
  }

  getClipboard(): ClipboardPayload | null {
    if (!this.clipboardData) return null;
    return {
      ...this.clipboardData,
      notes: this.clipboardData.notes.map(cloneNote),
      lanes: this.clipboardData.lanes ? [...this.clipboardData.lanes] : undefined,
    };
  }

  getClipboardCount(): number {
    return this.clipboardData?.notes.length ?? 0;
  }

  clearClipboard(): void {
    if (!this.clipboardData) return;
    this.clipboardData = null;
    this.emit();
  }

  getSelectionSummary(): SelectionSummary {
    const selected = this.getSelectedNotes();
    let tapCount = 0;
    let holdCount = 0;
    let slideCount = 0;
    let minMs: number | null = null;
    let maxMs: number | null = null;

    for (const n of selected) {
      if (n.type === 'tap') tapCount++;
      else if (n.type === 'hold') holdCount++;
      else slideCount++;
      const end = n.endTimeMs ?? n.timeMs;
      if (minMs === null || n.timeMs < minMs) minMs = n.timeMs;
      if (maxMs === null || end > maxMs) maxMs = end;
    }

    const total = this.chart.notes.length;
    return {
      count: selected.length,
      tapCount,
      holdCount,
      slideCount,
      minMs,
      maxMs,
      range: cloneRange(this.activeRange),
      isAll: total > 0 && selected.length === total && this.activeRange === null,
    };
  }

  /**
   * Returns notes inside half-open musical interval [startMs, endMs).
   * Inclusive at endMs when endMs reaches the end of the chart so the final note isn't dropped.
   */
  getNotesInRange(range: TimeRange, noteType: NoteTypeFilter = 'all'): ChartNote[] {
    const dur = Math.max(1000, this.chart.durationMs);
    const s = Math.min(range.startMs, range.endMs);
    const e = Math.max(range.startMs, range.endMs);
    if (e <= s) return [];
    const includeEnd = e >= dur - 1;
    const filter: SelectionFilter = { lanes: range.lanes, noteType };

    return this.chart.notes.filter((n) => {
      const inTime = includeEnd ? n.timeMs >= s - 1 && n.timeMs <= e + 1 : n.timeMs >= s - 1 && n.timeMs < e - 1;
      return inTime && noteMatchesFilter(n, filter);
    });
  }

  setRange(startMs: number, endMs: number, filter?: SelectionFilter): number {
    const dur = Math.max(1000, this.chart.durationMs);
    const s = Math.max(0, Math.min(dur, Math.round(Math.min(startMs, endMs))));
    const e = Math.max(0, Math.min(dur, Math.round(Math.max(startMs, endMs))));
    if (e <= s) {
      this.activeRange = null;
      this.selectedIds.clear();
      this.emit();
      return 0;
    }
    const lanes = normalizeLanes(filter?.lanes);
    this.activeRange = { startMs: s, endMs: e, lanes };
    const matched = this.getNotesInRange(this.activeRange, filter?.noteType ?? 'all');
    this.selectedIds = new Set(matched.map((n) => n.id));
    this.emit();
    return matched.length;
  }

  clearRange(clearSelectionAlso = false): void {
    if (!this.activeRange && (!clearSelectionAlso || this.selectedIds.size === 0)) return;
    this.activeRange = null;
    if (clearSelectionAlso) this.selectedIds.clear();
    this.emit();
  }

  setSelection(ids: string[], opts?: { keepRange?: boolean }): void {
    this.selectedIds = new Set(ids);
    if (!opts?.keepRange) this.activeRange = null;
    this.emit();
  }

  toggleSelect(id: string): void {
    this.activeRange = null;
    if (this.selectedIds.has(id)) this.selectedIds.delete(id);
    else this.selectedIds.add(id);
    this.emit();
  }

  selectAll(filter?: SelectionFilter): number {
    this.activeRange = null;
    const matched = this.chart.notes.filter((n) => noteMatchesFilter(n, filter));
    this.selectedIds = new Set(matched.map((n) => n.id));
    this.emit();
    return matched.length;
  }

  /**
   * Selects notes falling within a canvas marquee box (time × lane).
   */
  selectInBox(
    minMs: number,
    maxMs: number,
    minLane: LaneIndex,
    maxLane: LaneIndex,
    additive = false,
    filter?: SelectionFilter
  ): number {
    const s = Math.min(minMs, maxMs);
    const e = Math.max(minMs, maxMs);
    const l0 = Math.min(minLane, maxLane);
    const l1 = Math.max(minLane, maxLane);

    this.activeRange = null;
    const next = additive ? new Set(this.selectedIds) : new Set<string>();
    for (const n of this.chart.notes) {
      const noteEnd = n.endTimeMs ?? n.timeMs;
      const overlapsTime = noteEnd >= s - 1 && n.timeMs <= e + 1;
      const inLane =
        n.type === 'slide' && n.points && n.points.length >= 2
          ? n.points.some((p) => p.lane >= l0 && p.lane <= l1 && p.timeMs >= s - 1 && p.timeMs <= e + 1)
          : n.lane >= l0 && n.lane <= l1;
      if (overlapsTime && inLane && noteMatchesFilter(n, filter)) {
        next.add(n.id);
      }
    }
    this.selectedIds = next;
    this.emit();
    return this.selectedIds.size;
  }

  /**
   * Selects one or more complete musical bars containing `playheadMs` aligned to offset & BPM.
   */
  selectCurrentBar(playheadMs: number, barCount = 1, filter?: SelectionFilter): number {
    const beatFloat = Math.max(0, this.msToBeat(playheadMs));
    const barIdx = Math.floor((beatFloat + 1e-4) / 4);
    const startMs = Math.max(0, this.beatToMs(barIdx * 4));
    const endMs = this.beatToMs((barIdx + Math.max(1, Math.round(barCount))) * 4);
    return this.setRange(startMs, endMs, filter);
  }

  selectFromPlayhead(
    playheadMs: number,
    direction: 'from-start' | 'to-end',
    filter?: SelectionFilter
  ): number {
    const dur = Math.max(1000, this.chart.durationMs);
    const ph = Math.max(0, Math.min(dur, Math.round(playheadMs)));
    if (direction === 'from-start') {
      return this.setRange(0, ph, filter);
    }
    return this.setRange(ph, dur, filter);
  }

  selectVisibleWindow(minMs: number, maxMs: number, filter?: SelectionFilter): number {
    return this.setRange(minMs, maxMs, filter);
  }

  invertSelection(filter?: SelectionFilter): number {
    const prev = this.selectedIds;
    this.activeRange = null;
    const next = new Set<string>();
    for (const n of this.chart.notes) {
      if (!prev.has(n.id) && noteMatchesFilter(n, filter)) {
        next.add(n.id);
      }
    }
    this.selectedIds = next;
    this.emit();
    return next.size;
  }

  /**
   * Re-applies lane/type filter onto the active range (if any) or current selection.
   */
  filterSelection(filter: SelectionFilter): number {
    const lanes = normalizeLanes(filter.lanes);
    if (this.activeRange) {
      this.activeRange = {
        ...this.activeRange,
        lanes,
      };
      const matched = this.getNotesInRange(this.activeRange, filter.noteType ?? 'all');
      this.selectedIds = new Set(matched.map((n) => n.id));
      this.emit();
      return matched.length;
    }
    if (this.selectedIds.size === 0) return 0;
    const matched = this.chart.notes.filter(
      (n) => this.selectedIds.has(n.id) && noteMatchesFilter(n, filter)
    );
    this.selectedIds = new Set(matched.map((n) => n.id));
    this.emit();
    return matched.length;
  }

  clearSelection(): void {
    if (this.selectedIds.size === 0 && !this.activeRange) return;
    this.selectedIds.clear();
    this.activeRange = null;
    this.emit();
  }

  private buildClipboardPayload(
    targets: ChartNote[],
    sourceKind: 'copy' | 'cut',
    sourceLabel?: string
  ): ClipboardPayload {
    const minNoteStart = Math.min(...targets.map((n) => n.timeMs));
    const maxNoteEnd = Math.max(...targets.map((n) => n.endTimeMs ?? n.timeMs));
    const hasRange = this.activeRange !== null && this.activeRange.endMs > this.activeRange.startMs;

    const anchorMs = hasRange ? this.activeRange!.startMs : minNoteStart;
    const spanMs = hasRange
      ? Math.max(0, this.activeRange!.endMs - this.activeRange!.startMs)
      : Math.max(0, maxNoteEnd - minNoteStart);
    const label =
      sourceLabel ??
      (hasRange
        ? `Rentang ${this.formatBarBeat(this.activeRange!.startMs)}–${this.formatBarBeat(this.activeRange!.endMs)}`
        : `${targets.length} Note`);

    return {
      notes: targets.map(cloneNote),
      anchorMs,
      spanMs,
      sourceLabel: label,
      sourceKind,
      lanes: hasRange && this.activeRange!.lanes ? [...this.activeRange!.lanes] : undefined,
    };
  }

  copySelected(sourceLabel?: string): number {
    const targets = this.getSelectedNotes();
    if (targets.length === 0) return 0;
    this.clipboardData = this.buildClipboardPayload(targets, 'copy', sourceLabel);
    this.emit();
    return this.clipboardData.notes.length;
  }

  cutSelected(sourceLabel?: string): number {
    const targets = this.getSelectedNotes();
    if (targets.length === 0) return 0;
    this.clipboardData = this.buildClipboardPayload(targets, 'cut', sourceLabel);
    this.pushUndo();
    const cutIds = new Set(targets.map((n) => n.id));
    this.chart.notes = this.chart.notes.filter((n) => !cutIds.has(n.id));
    this.selectedIds.clear();
    this.activeRange = null;
    this.normalizeChart();
    this.emit();
    return this.clipboardData.notes.length;
  }

  pasteAt(
    targetTimeMs: number,
    options?: { mode?: PasteMode; snap?: SnapDivision }
  ): number {
    if (!this.clipboardData || this.clipboardData.notes.length === 0) return 0;
    const mode: PasteMode = options?.mode ?? 'safe-merge';
    const dur = Math.max(1000, this.chart.durationMs);
    const resolvedTarget =
      options?.snap !== undefined
        ? this.snapMs(targetTimeMs, options.snap)
        : Math.max(0, Math.min(dur, Math.round(targetTimeMs)));
    const delta = Math.round(resolvedTarget - this.clipboardData.anchorMs);

    const newNotes: ChartNote[] = [];
    for (const orig of this.clipboardData.notes) {
      const shiftedStart = Math.round(orig.timeMs + delta);
      if (shiftedStart < 0 || shiftedStart > dur) continue;
      if (shiftedStart >= dur && orig.timeMs < dur) continue;
      const id = uid();
      const copy: ChartNote = {
        ...orig,
        id,
        timeMs: shiftedStart,
        endTimeMs:
          orig.endTimeMs !== undefined
            ? Math.max(shiftedStart + 100, Math.min(dur, Math.round(orig.endTimeMs + delta)))
            : undefined,
        points: orig.points
          ? orig.points.map((p) => ({
              lane: p.lane,
              timeMs: Math.max(0, Math.min(dur, Math.round(p.timeMs + delta))),
            }))
          : undefined,
      };
      newNotes.push(copy);
    }

    if (newNotes.length === 0) return 0;

    this.pushUndo();

    if (mode === 'overwrite-range') {
      const rangeStart = resolvedTarget;
      const rangeEnd = Math.min(dur, resolvedTarget + Math.max(0, this.clipboardData.spanMs));
      const includeEnd = rangeEnd >= dur - 1;
      const laneFilter = normalizeLanes(this.clipboardData.lanes);

      this.chart.notes = this.chart.notes.filter((existing) => {
        if (laneFilter && !laneFilter.includes(existing.lane)) return true;
        if (this.clipboardData!.spanMs <= 0) {
          return Math.abs(existing.timeMs - resolvedTarget) >= 25;
        }
        const inside = includeEnd
          ? existing.timeMs >= rangeStart - 1 && existing.timeMs <= rangeEnd + 1
          : existing.timeMs >= rangeStart - 1 && existing.timeMs < rangeEnd - 1;
        return !inside;
      });
    } else {
      // safe-merge: remove only existing notes on the same lane that actually overlap incoming notes
      this.chart.notes = this.chart.notes.filter(
        (existing) => !newNotes.some((incoming) => notesConflictSameLane(incoming, existing))
      );
    }

    const newIds: string[] = [];
    for (const n of newNotes) {
      this.chart.notes.push(n);
      newIds.push(n.id);
    }

    this.selectedIds = new Set(newIds);
    if (this.clipboardData.spanMs > 0) {
      this.activeRange = {
        startMs: resolvedTarget,
        endMs: Math.min(dur, resolvedTarget + this.clipboardData.spanMs),
        lanes: this.clipboardData.lanes ? [...this.clipboardData.lanes] : undefined,
      };
    } else {
      this.activeRange = null;
    }

    this.normalizeChart();
    this.emit();
    return newIds.length;
  }

  /**
   * Duplicates selected notes immediately after the selection span without overlapping.
   * When an active Range [A..B) exists, shifts cleanly by exactly (B - A) to preserve musical bar alignment.
   */
  duplicateSelected(gapMs?: number): number {
    const targets = this.getSelectedNotes();
    if (targets.length === 0) return 0;
    const dur = Math.max(1000, this.chart.durationMs);
    const hasRange = this.activeRange !== null && this.activeRange.endMs > this.activeRange.startMs;

    let delta: number;
    let nextRange: TimeRange | null = null;

    if (hasRange) {
      const span = this.activeRange!.endMs - this.activeRange!.startMs;
      delta = Math.round(span);
      const nextStart = this.activeRange!.endMs;
      if (nextStart >= dur) return 0;
      nextRange = {
        startMs: nextStart,
        endMs: Math.min(dur, nextStart + span),
        lanes: this.activeRange!.lanes ? [...this.activeRange!.lanes] : undefined,
      };
    } else {
      const minStart = Math.min(...targets.map((n) => n.timeMs));
      const maxEnd = Math.max(...targets.map((n) => n.endTimeMs ?? n.timeMs));
      const step = Math.max(60, Math.round(gapMs ?? this.getBeatMs()));
      delta = Math.round(maxEnd - minStart + step);
    }

    const copies: ChartNote[] = [];
    for (const orig of targets) {
      const shiftedStart = Math.round(orig.timeMs + delta);
      if (shiftedStart >= dur && orig.timeMs < dur) continue;
      if (shiftedStart > dur) continue;
      const id = uid();
      copies.push({
        ...orig,
        id,
        timeMs: Math.max(0, shiftedStart),
        endTimeMs:
          orig.endTimeMs !== undefined
            ? Math.max(shiftedStart + 100, Math.min(dur, Math.round(orig.endTimeMs + delta)))
            : undefined,
        points: orig.points
          ? orig.points.map((p) => ({
              lane: p.lane,
              timeMs: Math.max(0, Math.min(dur, Math.round(p.timeMs + delta))),
            }))
          : undefined,
      });
    }

    if (copies.length === 0) return 0;

    this.pushUndo();
    // Safe anti-overlap against existing notes on destination lanes
    this.chart.notes = this.chart.notes.filter(
      (existing) => !copies.some((incoming) => notesConflictSameLane(incoming, existing))
    );
    const newIds: string[] = [];
    for (const c of copies) {
      this.chart.notes.push(c);
      newIds.push(c.id);
    }

    this.selectedIds = new Set(newIds);
    this.activeRange = nextRange;
    this.normalizeChart();
    this.emit();
    return newIds.length;
  }

  /**
   * Mirrors lanes horizontally (0 <-> 3, 1 <-> 2) strictly for selected notes.
   * Returns 0 without pushing Undo when nothing is selected.
   */
  mirrorLanes(): number {
    if (this.selectedIds.size === 0 || this.chart.notes.length === 0) return 0;
    const targets = this.chart.notes.filter((n) => this.selectedIds.has(n.id));
    if (targets.length === 0) return 0;
    this.pushUndo();
    for (const n of targets) {
      n.lane = (3 - n.lane) as LaneIndex;
      if (n.points) {
        for (const p of n.points) p.lane = (3 - p.lane) as LaneIndex;
      }
    }
    if (this.activeRange?.lanes) {
      this.activeRange = {
        ...this.activeRange,
        lanes: normalizeLanes(this.activeRange.lanes.map((l) => (3 - l) as LaneIndex)),
      };
    }
    this.normalizeChart();
    this.emit();
    return targets.length;
  }

  /**
   * Shifts lanes left (-1) or right (+1) strictly for selected notes.
   * Preserves curved slide geometry when shifting against highway edges.
   */
  shiftLanes(deltaLane: -1 | 1): number {
    if (this.selectedIds.size === 0 || this.chart.notes.length === 0) return 0;
    const targets = this.chart.notes.filter((n) => this.selectedIds.has(n.id));
    if (targets.length === 0) return 0;
    this.pushUndo();
    let moved = 0;
    for (const n of targets) {
      if (n.type === 'slide' && n.points && n.points.length >= 2) {
        const minL = Math.min(...n.points.map((p) => p.lane));
        const maxL = Math.max(...n.points.map((p) => p.lane));
        if (minL + deltaLane >= 0 && maxL + deltaLane <= 3) {
          for (const p of n.points) p.lane = clampLane(p.lane + deltaLane);
          n.lane = n.points[0].lane;
          moved++;
        }
      } else {
        const next = clampLane(n.lane + deltaLane);
        if (next !== n.lane) {
          n.lane = next;
          moved++;
        }
      }
    }
    this.normalizeChart();
    this.emit();
    return moved;
  }

  /**
   * Toggles the Cyan Special accent flag on selected Tap notes.
   */
  toggleSpecialSelected(): number {
    const selectedTaps = this.chart.notes.filter(
      (n) => this.selectedIds.has(n.id) && n.type === 'tap'
    );
    if (selectedTaps.length === 0) return 0;
    const allSpecial = selectedTaps.every((n) => n.special === true);
    const nextVal = !allSpecial;
    this.pushUndo();
    for (const n of this.chart.notes) {
      if (this.selectedIds.has(n.id) && n.type === 'tap') {
        n.special = nextVal;
      }
    }
    this.emit();
    return selectedTaps.length;
  }

  /**
   * Quantizes strictly selected notes cleanly to the active snap division.
   * Returns 0 without pushing Undo when nothing is selected.
   */
  quantize(snap: SnapDivision): number {
    if (snap === 0 || this.selectedIds.size === 0 || this.chart.notes.length === 0) return 0;
    const targets = this.chart.notes.filter((n) => this.selectedIds.has(n.id));
    if (targets.length === 0) return 0;
    this.pushUndo();
    for (const n of targets) {
      n.timeMs = this.snapMs(n.timeMs, snap);
      if (n.endTimeMs !== undefined) {
        const snappedEnd = this.snapMs(n.endTimeMs, snap);
        n.endTimeMs = Math.max(n.timeMs + Math.round(this.getBeatMs() / snap), snappedEnd);
      }
      if (n.points) {
        for (const p of n.points) p.timeMs = this.snapMs(p.timeMs, snap);
        n.points.sort((a, b) => a.timeMs - b.timeMs);
        n.timeMs = n.points[0].timeMs;
        n.endTimeMs = n.points[n.points.length - 1].timeMs;
      }
    }
    this.normalizeChart();
    this.emit();
    return targets.length;
  }

  /**
   * Shifts timestamps strictly for selected notes.
   * Returns 0 without pushing Undo when nothing is selected.
   */
  shiftTime(deltaMs: number): number {
    if (deltaMs === 0 || this.selectedIds.size === 0 || this.chart.notes.length === 0) return 0;
    const targets = this.chart.notes.filter((n) => this.selectedIds.has(n.id));
    if (targets.length === 0) return 0;
    this.pushUndo();
    for (const n of targets) {
      n.timeMs = Math.max(0, Math.min(this.chart.durationMs, Math.round(n.timeMs + deltaMs)));
      if (n.endTimeMs !== undefined) {
        n.endTimeMs = Math.max(
          n.timeMs + 100,
          Math.min(this.chart.durationMs, Math.round(n.endTimeMs + deltaMs))
        );
      }
      if (n.points) {
        for (const p of n.points) {
          p.timeMs = Math.max(0, Math.min(this.chart.durationMs, Math.round(p.timeMs + deltaMs)));
        }
      }
    }
    this.normalizeChart();
    this.emit();
    return targets.length;
  }

  /**
   * Finds notes that conflict/overlap on the same lane (within 35ms or inside an active Hold/Slide),
   * which would cause missed/unhittable notes in Gameplay/Test 3D.
   */
  findConflictNoteIds(): Set<string> {
    const conflicts = new Set<string>();
    const laneBusyUntil = [-1000, -1000, -1000, -1000];
    const laneOwner: Array<ChartNote | null> = [null, null, null, null];

    for (const n of this.chart.notes) {
      if (n.timeMs < laneBusyUntil[n.lane]) {
        conflicts.add(n.id);
        const owner = laneOwner[n.lane];
        if (owner) conflicts.add(owner.id);
      }
      const endMs = n.endTimeMs ?? n.timeMs;
      const busyEnd = n.type === 'tap' ? n.timeMs + 35 : endMs + 25;
      if (busyEnd > laneBusyUntil[n.lane]) {
        laneBusyUntil[n.lane] = busyEnd;
        laneOwner[n.lane] = n;
      }
    }
    return conflicts;
  }

  /**
   * Removes conflicting same-lane overlapping notes cleanly in a single Undoable action.
   * Returns the number of removed conflict notes.
   */
  cleanupOverlaps(): number {
    const kept: ChartNote[] = [];
    const laneBusyUntil = [-1000, -1000, -1000, -1000];
    let removed = 0;

    for (const n of this.chart.notes) {
      if (n.timeMs < laneBusyUntil[n.lane]) {
        removed++;
        continue;
      }
      kept.push(n);
      const endMs = n.endTimeMs ?? n.timeMs;
      laneBusyUntil[n.lane] = n.type === 'tap' ? n.timeMs + 35 : endMs + 25;
    }

    if (removed === 0) return 0;
    this.pushUndo();
    this.chart.notes = kept;
    for (const id of [...this.selectedIds]) {
      if (!kept.some((n) => n.id === id)) this.selectedIds.delete(id);
    }
    this.normalizeChart();
    this.emit();
    return removed;
  }

  exportJson(): string {
    return JSON.stringify(this.getSnapshot(), null, 2);
  }

  importJson(rawJson: string): { ok: boolean; error?: string } {
    try {
      const parsed = JSON.parse(rawJson) as Partial<ChartData>;
      if (!Array.isArray(parsed.notes)) {
        return { ok: false, error: 'Format file chart tidak valid (daftar note tidak ditemukan).' };
      }
      this.pushUndo();
      if (typeof parsed.bpm === 'number' && parsed.bpm >= 40 && parsed.bpm <= 300) {
        this.chart.bpm = parsed.bpm;
      }
      if (typeof parsed.offsetMs === 'number') {
        this.chart.offsetMs = Math.round(parsed.offsetMs);
      }
      if (typeof parsed.difficulty === 'string' && parsed.difficulty.trim()) {
        this.chart.difficulty = parsed.difficulty.trim();
      }
      if (typeof parsed.level === 'number') {
        this.chart.level = Math.max(1, Math.min(15, Math.round(parsed.level)));
      }
      this.chart.notes = parsed.notes
        .filter(
          (n) =>
            n &&
            (n.type === 'tap' || n.type === 'hold' || n.type === 'slide') &&
            typeof n.timeMs === 'number' &&
            typeof n.lane === 'number' &&
            n.lane >= 0 &&
            n.lane <= 3
        )
        .map((n) => ({
          ...n,
          id: n.id || uid(),
          lane: Math.round(n.lane) as LaneIndex,
          timeMs: Math.max(0, Math.round(n.timeMs)),
        }));
      this.selectedIds.clear();
      this.activeRange = null;
      this.normalizeChart();
      this.emit();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Gagal membaca file JSON chart.' };
    }
  }
}
