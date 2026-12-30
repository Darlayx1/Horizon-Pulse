import {
  computeTotalJudgments,
  findSimultaneousNoteIds,
  resolveNoteVisualKind,
  type ChartData,
  type ChartNote,
  type LaneIndex,
  type NoteVisualKind,
  type RankGrade,
  type SlidePoint,
} from '../types/chart';
import {
  TIMING_WINDOWS,
  type GameplayResult,
  type GameplayStats,
  type JudgmentEvent,
  type JudgmentGrade,
  type TimingBias,
} from '../types/gameplay';
import { evaluateSlideLane, type NoteVisualState } from '../engine3d/NoteRenderer3D';

export const RANK_THRESHOLDS = {
  C: 55,
  B: 70,
  A: 82,
  'A+': 90,
  S: 95,
  'S+': 98,
} as const;

export function computeRankGrade(
  accuracy: number,
  fullCombo = false,
  allPerfect = false
): RankGrade {
  if (allPerfect || (accuracy >= RANK_THRESHOLDS['S+'] && fullCombo)) return 'S+';
  if (accuracy >= RANK_THRESHOLDS.S) return 'S';
  if (accuracy >= RANK_THRESHOLDS['A+']) return 'A+';
  if (accuracy >= RANK_THRESHOLDS.A) return 'A';
  if (accuracy >= RANK_THRESHOLDS.B) return 'B';
  if (accuracy >= RANK_THRESHOLDS.C) return 'C';
  return 'D';
}

/**
 * Returns a non-destructive mirrored copy of `chart` with lanes flipped (0<->3, 1<->2).
 */
export function mirrorChartData(chart: ChartData): ChartData {
  const flip = (l: number): LaneIndex => (3 - l) as LaneIndex;
  return {
    ...chart,
    notes: chart.notes.map((n) => ({
      ...n,
      lane: flip(n.lane),
      points: n.points
        ? n.points.map((p) => ({
            timeMs: p.timeMs,
            lane: flip(p.lane),
          }))
        : undefined,
    })),
  };
}

/**
 * Filters, sanitizes, deduplicates IDs, and chronologically sorts chart notes for a given start
 * position (`startFromMs`). Shared between `JudgmentEngine` and `NoteRenderer3D` so 3D Playtest
 * never renders ghost notes prior to `startFromMs`, never suffers Map key collisions from duplicate
 * note IDs, and preserves identical visual kind indexing.
 */
export function filterChartNotesForStart(notes: readonly ChartNote[], startFromMs = 0): ChartNote[] {
  const seenIds = new Set<string>();
  const sanitized: ChartNote[] = [];

  for (let i = 0; i < notes.length; i++) {
    const raw = notes[i];
    if (!raw || !Number.isFinite(raw.timeMs)) continue;
    const lane = Math.max(0, Math.min(3, Math.round(raw.lane))) as LaneIndex;
    const baseTimeMs = Math.max(0, Math.round(raw.timeMs));

    let id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : `note-${i}-${baseTimeMs}`;
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${id}#${suffix}`)) suffix++;
      id = `${id}#${suffix}`;
    }

    if (raw.type === 'slide') {
      const pts: SlidePoint[] =
        raw.points && raw.points.length >= 2
          ? raw.points
              .map((p) => ({
                timeMs: Math.max(0, Math.round(p.timeMs)),
                lane: Math.max(0, Math.min(3, Math.round(p.lane))) as LaneIndex,
              }))
              .sort((a, b) => a.timeMs - b.timeMs)
          : [
              { timeMs: baseTimeMs, lane },
              {
                timeMs: Math.max(baseTimeMs + 120, Math.round(raw.endTimeMs ?? baseTimeMs + 500)),
                lane,
              },
            ];
      const slideStartMs = pts[0].timeMs;
      const slideEndMs = Math.max(slideStartMs + 80, pts[pts.length - 1].timeMs);
      pts[pts.length - 1] = { ...pts[pts.length - 1], timeMs: slideEndMs };
      if (slideStartMs < startFromMs - 20) continue;
      seenIds.add(id);
      sanitized.push({
        ...raw,
        id,
        lane: pts[0].lane,
        timeMs: slideStartMs,
        endTimeMs: slideEndMs,
        points: pts,
      });
    } else if (raw.type === 'hold') {
      if (baseTimeMs < startFromMs - 20) continue;
      seenIds.add(id);
      const endTimeMs = Math.max(baseTimeMs + 100, Math.round(raw.endTimeMs ?? baseTimeMs + 400));
      sanitized.push({
        ...raw,
        id,
        lane,
        timeMs: baseTimeMs,
        endTimeMs,
      });
    } else {
      if (baseTimeMs < startFromMs - 20) continue;
      seenIds.add(id);
      sanitized.push({
        ...raw,
        id,
        lane,
        timeMs: baseTimeMs,
      });
    }
  }

  return sanitized.sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
}

interface ActiveHold {
  note: ChartNote;
  pointerId: number;
  endTimeMs: number;
}

interface ActiveSlide {
  note: ChartNote;
  pointerId: number;
  points: SlidePoint[];
  endTimeMs: number;
  nextCheckpointIdx: number;
  offTrackMs: number;
  lastPointerLane: number;
  lastUpdateMs: number;
}

/**
 * Pure, deterministic, O(1)-amortized JudgmentEngine for Horizon Pulse (120–240+ FPS ready).
 * - Monotonic `pendingCursor` eliminates per-frame O(N) full-chart scans on both `update()` and `handlePointerDown()`
 * - Precomputed `lastNoteEndMs` eliminates per-frame array `.reduce()` in `isFinished()`
 * - Zero-allocation scratch buffers during active hold/slide tracking
 */
export class JudgmentEngine {
  private chart: ChartData;
  private notes: ChartNote[];
  private totalJudgments: number;
  private lastNoteEndMs: number;
  private pendingCursor = 0;

  private visualStates = new Map<string, NoteVisualState>();
  private noteVisualKinds = new Map<string, NoteVisualKind>();

  private activeHolds = new Map<string, ActiveHold>();
  private activeSlides = new Map<string, ActiveSlide>();
  private pointerToActiveNote = new Map<number, { kind: 'hold' | 'slide'; noteId: string }>();

  // Reusable zero-GC scratch arrays
  private expiredIdsScratch: string[] = [];
  private sustainScratch: Array<{ laneFloat: number; kind: NoteVisualKind }> = [];

  private counts: Record<JudgmentGrade, number> = {
    PERFECT: 0,
    GREAT: 0,
    BAD: 0,
    MISS: 0,
  };
  private combo = 0;
  private maxCombo = 0;
  private judgedCount = 0;
  private fastCount = 0;
  private lateCount = 0;
  private weightedAccuracySum = 0;
  private comboScoreAccum = 0;
  private maxPossibleComboSum = 0;

  private onJudgment?: (ev: JudgmentEvent) => void;

  constructor(chart: ChartData, startFromMs = 0, onJudgment?: (ev: JudgmentEvent) => void) {
    this.chart = chart;
    // In Playtest mode starting mid-song, filter to notes starting at/after startFromMs
    this.notes = filterChartNotesForStart(chart.notes, startFromMs);
    this.totalJudgments = Math.max(1, computeTotalJudgments(this.notes));
    this.maxPossibleComboSum = (this.totalJudgments * (this.totalJudgments + 1)) / 2;
    this.onJudgment = onJudgment;

    let maxEnd = 0;
    const simIds = findSimultaneousNoteIds(this.notes);
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      const end = n.endTimeMs ?? n.timeMs;
      if (end > maxEnd) maxEnd = end;
      this.visualStates.set(n.id, { status: 'pending' });
      this.noteVisualKinds.set(n.id, resolveNoteVisualKind(n, simIds.has(n.id), i));
    }
    this.lastNoteEndMs = maxEnd;
  }

  getActiveNotes(): readonly ChartNote[] {
    return this.notes;
  }

  getVisualStates(): Map<string, NoteVisualState> {
    return this.visualStates;
  }

  /**
   * Returns active hold / slide lanes for continuous 3D sustain sparks while held (zero-GC buffer reuse).
   */
  getActiveSustainLanes(): Array<{ laneFloat: number; kind: NoteVisualKind }> {
    this.sustainScratch.length = 0;
    if (this.activeHolds.size > 0) {
      for (const h of this.activeHolds.values()) {
        this.sustainScratch.push({ laneFloat: h.note.lane, kind: 'hold' });
      }
    }
    if (this.activeSlides.size > 0) {
      for (const [id, s] of this.activeSlides.entries()) {
        const vis = this.visualStates.get(id);
        this.sustainScratch.push({ laneFloat: vis?.currentGuideLane ?? s.note.lane, kind: 'slide' });
      }
    }
    return this.sustainScratch;
  }

  /**
   * Populates a pre-allocated GameplayStats object with zero heap allocations per frame.
   */
  fillStats(out: GameplayStats): GameplayStats {
    const accuracy =
      this.judgedCount > 0 ? (this.weightedAccuracySum / this.judgedCount) * 100 : 100;
    const accScore = (this.weightedAccuracySum / this.totalJudgments) * 900_000;
    const comboBonus =
      this.maxPossibleComboSum > 0
        ? (this.comboScoreAccum / this.maxPossibleComboSum) * 100_000
        : 0;
    const score = Math.round(accScore + comboBonus);
    const gameProgressPct = Math.min(100, (this.weightedAccuracySum / this.totalJudgments) * 100);
    const noBreaksYet = this.counts.BAD === 0 && this.counts.MISS === 0;
    const liveGrade = computeRankGrade(
      accuracy,
      noBreaksYet && this.judgedCount > 0,
      noBreaksYet && this.counts.GREAT === 0 && this.judgedCount > 0
    );

    out.score = score;
    out.combo = this.combo;
    out.maxCombo = this.maxCombo;
    out.totalJudgments = this.totalJudgments;
    out.judgedCount = this.judgedCount;
    out.comboProgressPct = Math.min(100, (this.maxCombo / this.totalJudgments) * 100);
    out.currentComboPct = Math.min(100, (this.combo / this.totalJudgments) * 100);
    out.gameProgressPct = gameProgressPct;
    out.liveGrade = liveGrade;
    out.accuracy = accuracy;
    out.counts.PERFECT = this.counts.PERFECT;
    out.counts.GREAT = this.counts.GREAT;
    out.counts.BAD = this.counts.BAD;
    out.counts.MISS = this.counts.MISS;
    out.fastCount = this.fastCount;
    out.lateCount = this.lateCount;
    return out;
  }

  getStats(): GameplayStats {
    return this.fillStats({
      score: 0,
      combo: 0,
      maxCombo: 0,
      totalJudgments: 0,
      judgedCount: 0,
      comboProgressPct: 0,
      currentComboPct: 0,
      gameProgressPct: 0,
      liveGrade: 'D',
      accuracy: 100,
      counts: { PERFECT: 0, GREAT: 0, BAD: 0, MISS: 0 },
      fastCount: 0,
      lateCount: 0,
    });
  }

  buildResult(isNewBest = false): GameplayResult {
    const stats = this.getStats();
    const fullCombo =
      stats.counts.BAD === 0 && stats.counts.MISS === 0 && stats.maxCombo >= this.totalJudgments;
    const allPerfect = fullCombo && stats.counts.GREAT === 0;
    const grade = computeRankGrade(stats.accuracy, fullCombo, allPerfect);

    return {
      ...stats,
      chartId: this.chart.id,
      songId: this.chart.songId,
      title: this.chart.title,
      artist: this.chart.artist,
      difficulty: this.chart.difficulty,
      level: this.chart.level,
      grade,
      fullCombo,
      allPerfect,
      isNewBest,
    };
  }

  private advancePendingCursor(): void {
    const len = this.notes.length;
    while (this.pendingCursor < len) {
      const st = this.visualStates.get(this.notes[this.pendingCursor].id);
      if (st && st.status !== 'pending') {
        this.pendingCursor++;
      } else {
        break;
      }
    }
  }

  /**
   * Handle finger/key press on a lane at `songTimeMs` (O(1) amortized using `pendingCursor`).
   * - Always selects the EARLIEST pending note inside the ±BAD timing window on the pressed lane,
   *   preventing a closely following note from stealing input and causing an earlier note to MISS.
   * - If no note is in-window on the primary lane and the touch landed near a lane seam
   *   (`|laneFloat - adjLane| <= 0.68`), falls back gracefully to the adjacent lane so mobile
   *   thumb hits on lane borders never phantom-miss.
   */
  handlePointerDown(
    pointerId: number,
    lane: LaneIndex,
    laneFloat: number,
    songTimeMs: number
  ): JudgmentEvent | null {
    this.advancePendingCursor();

    const findEarliestOnLane = (targetLane: LaneIndex): { note: ChartNote; delta: number } | null => {
      const len = this.notes.length;
      for (let i = this.pendingCursor; i < len; i++) {
        const n = this.notes[i];
        const delta = songTimeMs - n.timeMs;
        if (delta < -TIMING_WINDOWS.TAP.BAD) break; // sorted by timeMs -> no later note can be in window
        if (n.lane !== targetLane) continue;
        const st = this.visualStates.get(n.id);
        if (!st || st.status !== 'pending') continue;
        if (Math.abs(delta) <= TIMING_WINDOWS.TAP.BAD) {
          return { note: n, delta };
        }
      }
      return null;
    };

    let matched = findEarliestOnLane(lane);
    let resolvedLane: LaneIndex = lane;

    // Controlled border-seam forgiveness: only when primary lane has no in-window candidate
    // AND touch is genuinely close to a neighbor lane border (never triggers on exact integer keys).
    if (!matched && Number.isFinite(laneFloat)) {
      const borderDelta = laneFloat - lane;
      if (Math.abs(borderDelta) >= 0.32) {
        const adj = (borderDelta > 0 ? lane + 1 : lane - 1) as number;
        if (adj >= 0 && adj <= 3 && Math.abs(laneFloat - adj) <= 0.68) {
          const adjMatch = findEarliestOnLane(adj as LaneIndex);
          if (adjMatch) {
            matched = adjMatch;
            resolvedLane = adj as LaneIndex;
          }
        }
      }
    }

    if (!matched) return null;

    const candidate = matched.note;
    const bestDelta = matched.delta;
    const absD = Math.abs(bestDelta);
    const grade: JudgmentGrade =
      absD <= TIMING_WINDOWS.TAP.PERFECT
        ? 'PERFECT'
        : absD <= TIMING_WINDOWS.TAP.GREAT
        ? 'GREAT'
        : 'BAD';

    if (candidate.type === 'tap') {
      this.visualStates.set(candidate.id, { status: 'done' });
      this.advancePendingCursor();
      return this.recordJudgment(grade, bestDelta, resolvedLane, candidate, 'tap', songTimeMs);
    }

    // Guard against browser pointerId reuse while a prior hold/slide is still bound to the same ID
    if (this.pointerToActiveNote.has(pointerId)) {
      this.handlePointerUp(pointerId, songTimeMs);
    }

    if (candidate.type === 'hold') {
      const endTimeMs = candidate.endTimeMs ?? candidate.timeMs + 400;
      this.visualStates.set(candidate.id, { status: 'active' });
      this.activeHolds.set(candidate.id, { note: candidate, pointerId, endTimeMs });
      this.pointerToActiveNote.set(pointerId, { kind: 'hold', noteId: candidate.id });
      this.advancePendingCursor();
      return this.recordJudgment(grade, bestDelta, resolvedLane, candidate, 'hold-start', songTimeMs);
    }

    if (candidate.type === 'slide') {
      const points: SlidePoint[] =
        candidate.points && candidate.points.length >= 2
          ? candidate.points
          : [
              { timeMs: candidate.timeMs, lane: candidate.lane },
              { timeMs: candidate.endTimeMs ?? candidate.timeMs + 500, lane: candidate.lane },
            ];
      const endTimeMs = points[points.length - 1].timeMs;
      this.visualStates.set(candidate.id, {
        status: 'active',
        currentGuideLane: evaluateSlideLane(points, songTimeMs),
      });
      this.activeSlides.set(candidate.id, {
        note: candidate,
        pointerId,
        points,
        endTimeMs,
        nextCheckpointIdx: 1,
        offTrackMs: 0,
        lastPointerLane: laneFloat,
        lastUpdateMs: songTimeMs,
      });
      this.pointerToActiveNote.set(pointerId, { kind: 'slide', noteId: candidate.id });
      this.advancePendingCursor();
      return this.recordJudgment(grade, bestDelta, resolvedLane, candidate, 'slide-start', songTimeMs);
    }

    return null;
  }

  /**
   * Handle finger glide across lanes for active Slide notes.
   */
  handlePointerMove(pointerId: number, laneFloat: number, _songTimeMs: number): void {
    const bound = this.pointerToActiveNote.get(pointerId);
    if (!bound || bound.kind !== 'slide') return;
    const slide = this.activeSlides.get(bound.noteId);
    if (slide) {
      slide.lastPointerLane = laneFloat;
    }
  }

  /**
   * Handle finger/key release — evaluates Hold exact-release timing AND Slide early/end release!
   */
  handlePointerUp(pointerId: number, songTimeMs: number): JudgmentEvent | null {
    const bound = this.pointerToActiveNote.get(pointerId);
    if (!bound) return null;
    this.pointerToActiveNote.delete(pointerId);

    if (bound.kind === 'hold') {
      const hold = this.activeHolds.get(bound.noteId);
      if (!hold) return null;
      this.activeHolds.delete(bound.noteId);

      const delta = songTimeMs - hold.endTimeMs;
      const absD = Math.abs(delta);
      let grade: JudgmentGrade;
      if (absD <= TIMING_WINDOWS.HOLD_RELEASE.PERFECT) grade = 'PERFECT';
      else if (absD <= TIMING_WINDOWS.HOLD_RELEASE.GREAT) grade = 'GREAT';
      else if (absD <= TIMING_WINDOWS.HOLD_RELEASE.BAD) grade = 'BAD';
      else grade = 'MISS';

      this.visualStates.set(hold.note.id, { status: grade === 'MISS' ? 'missed' : 'done' });
      return this.recordJudgment(grade, delta, hold.note.lane, hold.note, 'hold-release', songTimeMs);
    }

    if (bound.kind === 'slide') {
      const slide = this.activeSlides.get(bound.noteId);
      if (!slide) return null;
      this.activeSlides.delete(bound.noteId);

      const delta = songTimeMs - slide.endTimeMs;
      const endLane = slide.points[slide.points.length - 1].lane;
      const dist = Math.abs(slide.lastPointerLane - endLane);

      if (Math.abs(delta) <= TIMING_WINDOWS.SLIDE_END.GREAT && dist <= 0.92) {
        while (slide.nextCheckpointIdx < slide.points.length - 1) {
          const cp = slide.points[slide.nextCheckpointIdx++];
          this.recordJudgment('PERFECT', 0, cp.lane, slide.note, 'slide-checkpoint', songTimeMs);
        }
        const grade: JudgmentGrade =
          Math.abs(delta) <= TIMING_WINDOWS.SLIDE_END.PERFECT && dist <= 0.65
            ? 'PERFECT'
            : 'GREAT';
        this.visualStates.set(slide.note.id, { status: 'done' });
        return this.recordJudgment(grade, delta, endLane, slide.note, 'slide-end', songTimeMs);
      }

      this.visualStates.set(slide.note.id, { status: 'missed' });
      let lastEv: JudgmentEvent | null = null;
      while (slide.nextCheckpointIdx < slide.points.length) {
        const pt = slide.points[slide.nextCheckpointIdx++];
        const phase =
          slide.nextCheckpointIdx === slide.points.length ? 'slide-end' : 'slide-checkpoint';
        lastEv = this.recordJudgment('MISS', delta, pt.lane, slide.note, phase, songTimeMs);
      }
      return lastEv;
    }

    return null;
  }

  /**
   * Per-frame O(1)-amortized update:
   * 1. Auto-miss unpressed pending notes that passed +BAD window
   * 2. Auto-miss active Hold notes held TOO LONG past endTimeMs + HOLD_RELEASE.BAD
   * 3. Track active Slide ribbon position, trigger checkpoints, complete smoothly at endTimeMs
   */
  update(songTimeMs: number): JudgmentEvent[] {
    const emitted: JudgmentEvent[] = [];
    this.updateInternal(songTimeMs, emitted);
    return emitted;
  }

  /**
   * Zero-allocation per-frame tick for the 120-240 FPS gameplay loop (callbacks fire via onJudgment).
   */
  updateTick(songTimeMs: number): void {
    this.updateInternal(songTimeMs, null);
  }

  private updateInternal(songTimeMs: number, emitted: JudgmentEvent[] | null): void {
    this.advancePendingCursor();

    // 1. Check overdue pending notes starting from monotonic pendingCursor (breaks immediately on future notes!)
    const len = this.notes.length;
    for (let i = this.pendingCursor; i < len; i++) {
      const n = this.notes[i];
      if (songTimeMs - n.timeMs <= TIMING_WINDOWS.TAP.BAD) {
        break;
      }
      const st = this.visualStates.get(n.id);
      if (!st || st.status !== 'pending') continue;

      this.visualStates.set(n.id, { status: 'missed' });
      if (n.type === 'tap') {
        const ev = this.recordJudgment('MISS', TIMING_WINDOWS.TAP.BAD + 1, n.lane, n, 'tap', songTimeMs);
        if (emitted) emitted.push(ev);
      } else if (n.type === 'hold') {
        const e1 = this.recordJudgment('MISS', TIMING_WINDOWS.TAP.BAD + 1, n.lane, n, 'hold-start', songTimeMs);
        const e2 = this.recordJudgment(
          'MISS',
          TIMING_WINDOWS.HOLD_RELEASE.BAD + 1,
          n.lane,
          n,
          'hold-release',
          songTimeMs
        );
        if (emitted) {
          emitted.push(e1, e2);
        }
      } else if (n.type === 'slide') {
        const pts =
          n.points && n.points.length >= 2
            ? n.points
            : [
                { timeMs: n.timeMs, lane: n.lane },
                { timeMs: n.endTimeMs ?? n.timeMs + 500, lane: n.lane },
              ];
        for (let p = 0; p < pts.length; p++) {
          const phase =
            p === 0 ? 'slide-start' : p === pts.length - 1 ? 'slide-end' : 'slide-checkpoint';
          const ev = this.recordJudgment('MISS', TIMING_WINDOWS.TAP.BAD + 1, pts[p].lane, n, phase, songTimeMs);
          if (emitted) emitted.push(ev);
        }
      }
    }
    this.advancePendingCursor();

    // 2. Check active Hold notes held too long past their release window (zero alloc when empty)
    if (this.activeHolds.size > 0) {
      this.expiredIdsScratch.length = 0;
      for (const [id, hold] of this.activeHolds.entries()) {
        if (songTimeMs > hold.endTimeMs + TIMING_WINDOWS.HOLD_RELEASE.BAD) {
          this.expiredIdsScratch.push(id);
        }
      }
      for (let i = 0; i < this.expiredIdsScratch.length; i++) {
        const id = this.expiredIdsScratch[i];
        const hold = this.activeHolds.get(id);
        if (!hold) continue;
        this.activeHolds.delete(id);
        this.pointerToActiveNote.delete(hold.pointerId);
        this.visualStates.set(id, { status: 'missed' });
        const ev = this.recordJudgment(
          'MISS',
          songTimeMs - hold.endTimeMs,
          hold.note.lane,
          hold.note,
          'hold-release',
          songTimeMs
        );
        if (emitted) emitted.push(ev);
      }
    }

    // 3. Track active Slide notes (zero alloc when empty)
    if (this.activeSlides.size > 0) {
      this.expiredIdsScratch.length = 0;
      for (const [id, slide] of this.activeSlides.entries()) {
        const dtMs = Math.max(0, songTimeMs - slide.lastUpdateMs);
        slide.lastUpdateMs = songTimeMs;

        const targetLane = evaluateSlideLane(slide.points, songTimeMs);
        const vis = this.visualStates.get(id);
        if (vis) vis.currentGuideLane = targetLane;

        const dist = Math.abs(slide.lastPointerLane - targetLane);
        if (dist > 0.92) {
          slide.offTrackMs += dtMs;
        } else {
          slide.offTrackMs = Math.max(0, slide.offTrackMs - dtMs * 1.5);
        }

        while (
          slide.nextCheckpointIdx < slide.points.length - 1 &&
          songTimeMs >= slide.points[slide.nextCheckpointIdx].timeMs
        ) {
          const cp = slide.points[slide.nextCheckpointIdx++];
          const cpDist = Math.abs(slide.lastPointerLane - cp.lane);
          const cpGrade: JudgmentGrade = cpDist <= 0.72 ? 'PERFECT' : cpDist <= 1.05 ? 'GREAT' : 'BAD';
          const ev = this.recordJudgment(cpGrade, 0, cp.lane, slide.note, 'slide-checkpoint', songTimeMs);
          if (emitted) emitted.push(ev);
        }

        if (slide.offTrackMs > 150 || songTimeMs >= slide.endTimeMs) {
          this.expiredIdsScratch.push(id);
        }
      }

      for (let i = 0; i < this.expiredIdsScratch.length; i++) {
        const id = this.expiredIdsScratch[i];
        const slide = this.activeSlides.get(id);
        if (!slide) continue;
        this.activeSlides.delete(id);
        this.pointerToActiveNote.delete(slide.pointerId);

        if (slide.offTrackMs > 150) {
          this.visualStates.set(id, { status: 'missed' });
          while (slide.nextCheckpointIdx < slide.points.length) {
            const pt = slide.points[slide.nextCheckpointIdx++];
            const phase =
              slide.nextCheckpointIdx === slide.points.length ? 'slide-end' : 'slide-checkpoint';
            const ev = this.recordJudgment('MISS', 0, pt.lane, slide.note, phase, songTimeMs);
            if (emitted) emitted.push(ev);
          }
        } else {
          const endLane = slide.points[slide.points.length - 1].lane;
          const endDist = Math.abs(slide.lastPointerLane - endLane);
          const grade: JudgmentGrade =
            endDist <= 0.72 ? 'PERFECT' : endDist <= 1.05 ? 'GREAT' : 'BAD';
          this.visualStates.set(id, { status: 'done' });
          const ev = this.recordJudgment(grade, 0, endLane, slide.note, 'slide-end', songTimeMs);
          if (emitted) emitted.push(ev);
        }
      }
    }
  }

  isFinished(songTimeMs: number, songDurationMs: number): boolean {
    if (this.activeHolds.size > 0 || this.activeSlides.size > 0) return false;
    const allJudged = this.judgedCount >= this.totalJudgments;
    if (allJudged && songTimeMs >= this.lastNoteEndMs + 900) return true;
    return songTimeMs >= songDurationMs + 800;
  }

  private recordJudgment(
    grade: JudgmentGrade,
    deltaMs: number,
    lane: LaneIndex,
    note: ChartNote,
    phase: JudgmentEvent['phase'],
    timestamp: number
  ): JudgmentEvent {
    this.counts[grade] += 1;
    this.judgedCount += 1;

    if (grade === 'PERFECT') this.weightedAccuracySum += 1.0;
    else if (grade === 'GREAT') this.weightedAccuracySum += 0.75;
    else if (grade === 'BAD') this.weightedAccuracySum += 0.35;

    if (grade === 'PERFECT' || grade === 'GREAT') {
      this.combo += 1;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.comboScoreAccum += this.combo;
    } else {
      this.combo = 0;
    }

    let bias: TimingBias = 'EXACT';
    if (grade !== 'PERFECT' && grade !== 'MISS' && Math.abs(deltaMs) > 15) {
      bias = deltaMs < 0 ? 'FAST' : 'LATE';
      if (bias === 'FAST') this.fastCount += 1;
      else this.lateCount += 1;
    }

    const ev: JudgmentEvent = {
      grade,
      bias,
      deltaMs,
      lane,
      noteId: note.id,
      noteType: note.type,
      noteVisualKind:
        this.noteVisualKinds.get(note.id) ??
        (note.type === 'hold' ? 'hold' : note.type === 'slide' ? 'slide' : 'tap'),
      phase,
      combo: this.combo,
      maxCombo: this.maxCombo,
      progressPct: Math.min(100, (this.maxCombo / this.totalJudgments) * 100),
      timestamp,
    };

    this.onJudgment?.(ev);
    return ev;
  }
}
