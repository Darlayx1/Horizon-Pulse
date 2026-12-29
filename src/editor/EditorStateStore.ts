import {
  computeTotalJudgments,
  type BiomeId,
  type ChartData,
  type ChartNote,
  type LaneIndex,
  type SlidePoint,
} from '../types/chart';
import type { SnapDivision } from '../types/editor';

function cloneChart(c: ChartData): ChartData {
  return {
    ...c,
    notes: c.notes.map((n) => ({
      ...n,
      points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
    })),
  };
}

function uid(): string {
  return `ed-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Pure, testable state store for the Horizon Pulse Track Editor.
 * Handles BPM/Offset grid snapping, 50-step Undo/Redo, multi-select, Copy/Paste,
 * Mirror Lanes, Quantize, Shift, and Chart JSON serialization.
 */
export class EditorStateStore {
  private chart: ChartData;
  private undoStack: ChartData[] = [];
  private redoStack: ChartData[] = [];
  private selectedIds = new Set<string>();
  private clipboard: ChartNote[] = [];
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

  private normalizeChart(): void {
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
    this.dirty = true;
    this.emit();
    return true;
  }

  // --- Timing & Grid Math ---

  getBeatMs(): number {
    return 60_000 / Math.max(30, this.chart.bpm);
  }

  msToBeat(timeMs: number): number {
    return (timeMs - this.chart.offsetMs) / this.getBeatMs();
  }

  beatToMs(beat: number): number {
    return Math.round(this.chart.offsetMs + beat * this.getBeatMs());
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

  // --- Note Mutations ---

  addTapNote(lane: LaneIndex, timeMs: number): ChartNote {
    this.pushUndo();
    // Avoid exact duplicate on same lane within 25ms
    this.chart.notes = this.chart.notes.filter(
      (n) => !(n.lane === lane && Math.abs(n.timeMs - timeMs) < 25)
    );
    const note: ChartNote = { id: uid(), type: 'tap', lane, timeMs: Math.round(timeMs) };
    this.chart.notes.push(note);
    this.normalizeChart();
    this.selectedIds = new Set([note.id]);
    this.emit();
    return note;
  }

  addHoldNote(lane: LaneIndex, timeMs: number, endTimeMs: number): ChartNote {
    const start = Math.round(Math.min(timeMs, endTimeMs));
    const minLen = Math.max(140, Math.round(this.getBeatMs() * 0.25));
    const end = Math.round(Math.max(start + minLen, Math.max(timeMs, endTimeMs)));
    this.pushUndo();
    const note: ChartNote = {
      id: uid(),
      type: 'hold',
      lane,
      timeMs: start,
      endTimeMs: Math.min(this.chart.durationMs, end),
    };
    this.chart.notes.push(note);
    this.normalizeChart();
    this.selectedIds = new Set([note.id]);
    this.emit();
    return note;
  }

  addSlideNote(points: SlidePoint[]): ChartNote {
    const sorted = [...points]
      .sort((a, b) => a.timeMs - b.timeMs)
      .map((p) => ({ timeMs: Math.round(p.timeMs), lane: p.lane }));
    if (sorted.length < 2) {
      const p0 = sorted[0] ?? { timeMs: 0, lane: 0 as LaneIndex };
      sorted.push({
        timeMs: Math.min(this.chart.durationMs, p0.timeMs + Math.round(this.getBeatMs())),
        lane: (p0.lane < 3 ? p0.lane + 1 : p0.lane - 1) as LaneIndex,
      });
    }
    this.pushUndo();
    const note: ChartNote = {
      id: uid(),
      type: 'slide',
      lane: sorted[0].lane,
      timeMs: sorted[0].timeMs,
      endTimeMs: sorted[sorted.length - 1].timeMs,
      points: sorted,
    };
    this.chart.notes.push(note);
    this.normalizeChart();
    this.selectedIds = new Set([note.id]);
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

  removeNote(id: string): void {
    if (!this.chart.notes.some((n) => n.id === id)) return;
    this.pushUndo();
    this.chart.notes = this.chart.notes.filter((n) => n.id !== id);
    this.selectedIds.delete(id);
    this.normalizeChart();
    this.emit();
  }

  removeSelected(): void {
    if (this.selectedIds.size === 0) return;
    this.pushUndo();
    this.chart.notes = this.chart.notes.filter((n) => !this.selectedIds.has(n.id));
    this.selectedIds.clear();
    this.normalizeChart();
    this.emit();
  }

  replaceAllNotes(notes: ChartNote[]): void {
    this.pushUndo();
    this.chart.notes = notes.map((n) => ({
      ...n,
      id: n.id || uid(),
      points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
    }));
    this.selectedIds.clear();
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
    this.normalizeChart();
    this.emit();
  }

  // --- Selection & Bulk Power Tools ---

  getSelectedIds(): ReadonlySet<string> {
    return this.selectedIds;
  }

  setSelection(ids: string[]): void {
    this.selectedIds = new Set(ids);
    this.emit();
  }

  toggleSelect(id: string): void {
    if (this.selectedIds.has(id)) this.selectedIds.delete(id);
    else this.selectedIds.add(id);
    this.emit();
  }

  selectAll(): void {
    this.selectedIds = new Set(this.chart.notes.map((n) => n.id));
    this.emit();
  }

  clearSelection(): void {
    if (this.selectedIds.size === 0) return;
    this.selectedIds.clear();
    this.emit();
  }

  copySelected(): number {
    const targets = this.chart.notes.filter((n) => this.selectedIds.has(n.id));
    if (targets.length === 0) return 0;
    this.clipboard = targets.map((n) => ({
      ...n,
      points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
    }));
    return this.clipboard.length;
  }

  pasteAt(targetTimeMs: number): number {
    if (this.clipboard.length === 0) return 0;
    const minTime = Math.min(...this.clipboard.map((n) => n.timeMs));
    const delta = Math.round(targetTimeMs - minTime);
    this.pushUndo();
    const newIds: string[] = [];
    for (const orig of this.clipboard) {
      const shiftedStart = Math.max(0, Math.min(this.chart.durationMs, orig.timeMs + delta));
      const id = uid();
      const copy: ChartNote = {
        ...orig,
        id,
        timeMs: shiftedStart,
        endTimeMs:
          orig.endTimeMs !== undefined
            ? Math.max(shiftedStart + 100, Math.min(this.chart.durationMs, orig.endTimeMs + delta))
            : undefined,
        points: orig.points
          ? orig.points.map((p) => ({
              lane: p.lane,
              timeMs: Math.max(0, Math.min(this.chart.durationMs, p.timeMs + delta)),
            }))
          : undefined,
      };
      this.chart.notes.push(copy);
      newIds.push(id);
    }
    this.selectedIds = new Set(newIds);
    this.normalizeChart();
    this.emit();
    return newIds.length;
  }

  /**
   * Mirrors lanes horizontally (0 <-> 3, 1 <-> 2) for selected notes, or all notes if none selected.
   */
  mirrorLanes(): void {
    const useAll = this.selectedIds.size === 0;
    if (this.chart.notes.length === 0) return;
    this.pushUndo();
    for (const n of this.chart.notes) {
      if (!useAll && !this.selectedIds.has(n.id)) continue;
      n.lane = (3 - n.lane) as LaneIndex;
      if (n.points) {
        for (const p of n.points) p.lane = (3 - p.lane) as LaneIndex;
      }
    }
    this.normalizeChart();
    this.emit();
  }

  /**
   * Quantizes selected notes (or all notes) cleanly to the active snap division.
   */
  quantize(snap: SnapDivision): void {
    if (snap === 0 || this.chart.notes.length === 0) return;
    const useAll = this.selectedIds.size === 0;
    this.pushUndo();
    for (const n of this.chart.notes) {
      if (!useAll && !this.selectedIds.has(n.id)) continue;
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
  }

  shiftTime(deltaMs: number): void {
    if (deltaMs === 0 || this.chart.notes.length === 0) return;
    const useAll = this.selectedIds.size === 0;
    this.pushUndo();
    for (const n of this.chart.notes) {
      if (!useAll && !this.selectedIds.has(n.id)) continue;
      n.timeMs = Math.max(0, Math.min(this.chart.durationMs, Math.round(n.timeMs + deltaMs)));
      if (n.endTimeMs !== undefined) {
        n.endTimeMs = Math.max(n.timeMs + 100, Math.min(this.chart.durationMs, Math.round(n.endTimeMs + deltaMs)));
      }
      if (n.points) {
        for (const p of n.points) {
          p.timeMs = Math.max(0, Math.min(this.chart.durationMs, Math.round(p.timeMs + deltaMs)));
        }
      }
    }
    this.normalizeChart();
    this.emit();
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
      this.normalizeChart();
      this.emit();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Gagal membaca file JSON chart.' };
    }
  }
}
