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
 * Pure, deterministic JudgmentEngine for Horizon Pulse.
 * - Tap: judge press against PERFECT / GREAT / BAD / MISS
 * - Hold: judge head press AND require accurate release right at endTimeMs to earn combo again!
 *   - Releasing too early or holding past +155ms after endTimeMs causes MISS & resets combo.
 * - Slide (Geser Lajur): judge start press, smoothly track finger across lanes following Hermite curve,
 *   judge intermediate checkpoints + final lane arrival.
 * - Game Progress: Cumulative performance progress (0..100%) crossing Rank thresholds C / B / A / A+ / S.
 */
export class JudgmentEngine {
  private chart: ChartData;
  private notes: ChartNote[];
  private totalJudgments: number;
  private visualStates = new Map<string, NoteVisualState>();
  private noteVisualKinds = new Map<string, NoteVisualKind>();

  private activeHolds = new Map<string, ActiveHold>();
  private activeSlides = new Map<string, ActiveSlide>();
  private pointerToActiveNote = new Map<number, { kind: 'hold' | 'slide'; noteId: string }>();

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
    this.notes = chart.notes
      .filter((n) => n.timeMs >= startFromMs - 20)
      .sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
    this.totalJudgments = Math.max(1, computeTotalJudgments(this.notes));
    this.maxPossibleComboSum = (this.totalJudgments * (this.totalJudgments + 1)) / 2;
    this.onJudgment = onJudgment;

    const simIds = findSimultaneousNoteIds(this.notes);
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      this.visualStates.set(n.id, { status: 'pending' });
      this.noteVisualKinds.set(n.id, resolveNoteVisualKind(n, simIds.has(n.id), i));
    }
  }

  getVisualStates(): Map<string, NoteVisualState> {
    return this.visualStates;
  }

  /**
   * Returns active hold / slide lanes for continuous 3D sustain sparks while held.
   */
  getActiveSustainLanes(): Array<{ laneFloat: number; kind: NoteVisualKind }> {
    const out: Array<{ laneFloat: number; kind: NoteVisualKind }> = [];
    for (const h of this.activeHolds.values()) {
      out.push({ laneFloat: h.note.lane, kind: 'hold' });
    }
    for (const [id, s] of this.activeSlides.entries()) {
      const vis = this.visualStates.get(id);
      out.push({ laneFloat: vis?.currentGuideLane ?? s.note.lane, kind: 'slide' });
    }
    return out;
  }

  getStats(): GameplayStats {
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

    return {
      score,
      combo: this.combo,
      maxCombo: this.maxCombo,
      totalJudgments: this.totalJudgments,
      judgedCount: this.judgedCount,
      comboProgressPct: Math.min(100, (this.maxCombo / this.totalJudgments) * 100),
      currentComboPct: Math.min(100, (this.combo / this.totalJudgments) * 100),
      gameProgressPct,
      liveGrade,
      accuracy,
      counts: { ...this.counts },
      fastCount: this.fastCount,
      lateCount: this.lateCount,
    };
  }

  buildResult(isNewBest = false): GameplayResult {
    const stats = this.getStats();
    const fullCombo = stats.counts.BAD === 0 && stats.counts.MISS === 0 && stats.maxCombo >= this.totalJudgments;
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

  /**
   * Handle finger/key press on a lane at `songTimeMs`.
   */
  handlePointerDown(
    pointerId: number,
    lane: LaneIndex,
    laneFloat: number,
    songTimeMs: number
  ): JudgmentEvent | null {
    // Find earliest pending note on this lane within the BAD window
    let candidate: ChartNote | null = null;
    let bestDelta = Infinity;

    for (const n of this.notes) {
      const st = this.visualStates.get(n.id);
      if (!st || st.status !== 'pending') continue;
      if (n.lane !== lane) continue;
      const delta = songTimeMs - n.timeMs;
      if (delta < -TIMING_WINDOWS.TAP.BAD) break; // sorted by timeMs -> no later note can be closer
      if (Math.abs(delta) <= TIMING_WINDOWS.TAP.BAD && Math.abs(delta) < Math.abs(bestDelta)) {
        candidate = n;
        bestDelta = delta;
      }
    }

    if (!candidate) return null;

    const absD = Math.abs(bestDelta);
    const grade: JudgmentGrade =
      absD <= TIMING_WINDOWS.TAP.PERFECT
        ? 'PERFECT'
        : absD <= TIMING_WINDOWS.TAP.GREAT
        ? 'GREAT'
        : 'BAD';

    if (candidate.type === 'tap') {
      this.visualStates.set(candidate.id, { status: 'done' });
      return this.recordJudgment(grade, bestDelta, lane, candidate, 'tap', songTimeMs);
    }

    if (candidate.type === 'hold') {
      const endTimeMs = candidate.endTimeMs ?? candidate.timeMs + 400;
      this.visualStates.set(candidate.id, { status: 'active' });
      this.activeHolds.set(candidate.id, { note: candidate, pointerId, endTimeMs });
      this.pointerToActiveNote.set(pointerId, { kind: 'hold', noteId: candidate.id });
      return this.recordJudgment(grade, bestDelta, lane, candidate, 'hold-start', songTimeMs);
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
      return this.recordJudgment(grade, bestDelta, lane, candidate, 'slide-start', songTimeMs);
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

      // Hold release precision evaluation!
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

      // If released right at the slide tail window while on target lane -> complete cleanly!
      if (Math.abs(delta) <= TIMING_WINDOWS.SLIDE_END.GREAT && dist <= 0.92) {
        // Award any remaining intermediate checkpoints before final judgment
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

      // Lifted too early -> MISS all remaining slide judgments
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
   * Per-frame update:
   * 1. Auto-miss unpressed pending notes that passed +BAD window
   * 2. Auto-miss active Hold notes held TOO LONG past endTimeMs + HOLD_RELEASE.BAD
   * 3. Track active Slide ribbon position, trigger checkpoints, complete smoothly at endTimeMs
   */
  update(songTimeMs: number): JudgmentEvent[] {
    const emitted: JudgmentEvent[] = [];

    // 1. Check overdue pending notes
    for (const n of this.notes) {
      const st = this.visualStates.get(n.id);
      if (!st || st.status !== 'pending') continue;
      if (songTimeMs - n.timeMs > TIMING_WINDOWS.TAP.BAD) {
        this.visualStates.set(n.id, { status: 'missed' });
        if (n.type === 'tap') {
          emitted.push(this.recordJudgment('MISS', TIMING_WINDOWS.TAP.BAD + 1, n.lane, n, 'tap', songTimeMs));
        } else if (n.type === 'hold') {
          // Missed head -> miss both head & release
          emitted.push(this.recordJudgment('MISS', TIMING_WINDOWS.TAP.BAD + 1, n.lane, n, 'hold-start', songTimeMs));
          emitted.push(this.recordJudgment('MISS', TIMING_WINDOWS.HOLD_RELEASE.BAD + 1, n.lane, n, 'hold-release', songTimeMs));
        } else if (n.type === 'slide') {
          const pts = n.points && n.points.length >= 2 ? n.points : [{ timeMs: n.timeMs, lane: n.lane }, { timeMs: n.endTimeMs ?? n.timeMs + 500, lane: n.lane }];
          for (let i = 0; i < pts.length; i++) {
            const phase = i === 0 ? 'slide-start' : i === pts.length - 1 ? 'slide-end' : 'slide-checkpoint';
            emitted.push(this.recordJudgment('MISS', TIMING_WINDOWS.TAP.BAD + 1, pts[i].lane, n, phase, songTimeMs));
          }
        }
      }
    }

    // 2. Check active Hold notes held too long past their release window!
    for (const [id, hold] of Array.from(this.activeHolds.entries())) {
      if (songTimeMs > hold.endTimeMs + TIMING_WINDOWS.HOLD_RELEASE.BAD) {
        this.activeHolds.delete(id);
        this.pointerToActiveNote.delete(hold.pointerId);
        this.visualStates.set(id, { status: 'missed' });
        emitted.push(
          this.recordJudgment(
            'MISS',
            songTimeMs - hold.endTimeMs,
            hold.note.lane,
            hold.note,
            'hold-release',
            songTimeMs
          )
        );
      }
    }

    // 3. Track active Slide notes
    for (const [id, slide] of Array.from(this.activeSlides.entries())) {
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

      // Trigger intermediate checkpoints if finger is following the path
      while (
        slide.nextCheckpointIdx < slide.points.length - 1 &&
        songTimeMs >= slide.points[slide.nextCheckpointIdx].timeMs
      ) {
        const cp = slide.points[slide.nextCheckpointIdx++];
        const cpDist = Math.abs(slide.lastPointerLane - cp.lane);
        const cpGrade: JudgmentGrade = cpDist <= 0.72 ? 'PERFECT' : cpDist <= 1.05 ? 'GREAT' : 'BAD';
        emitted.push(this.recordJudgment(cpGrade, 0, cp.lane, slide.note, 'slide-checkpoint', songTimeMs));
      }

      // Drifted off-track too long -> fail slide
      if (slide.offTrackMs > 150) {
        this.activeSlides.delete(id);
        this.pointerToActiveNote.delete(slide.pointerId);
        this.visualStates.set(id, { status: 'missed' });
        while (slide.nextCheckpointIdx < slide.points.length) {
          const pt = slide.points[slide.nextCheckpointIdx++];
          const phase = slide.nextCheckpointIdx === slide.points.length ? 'slide-end' : 'slide-checkpoint';
          emitted.push(this.recordJudgment('MISS', 0, pt.lane, slide.note, phase, songTimeMs));
        }
        continue;
      }

      // Smooth arrival at slide end!
      if (songTimeMs >= slide.endTimeMs) {
        this.activeSlides.delete(id);
        this.pointerToActiveNote.delete(slide.pointerId);
        const endLane = slide.points[slide.points.length - 1].lane;
        const endDist = Math.abs(slide.lastPointerLane - endLane);
        const grade: JudgmentGrade =
          endDist <= 0.72 ? 'PERFECT' : endDist <= 1.05 ? 'GREAT' : 'BAD';
        this.visualStates.set(id, { status: 'done' });
        emitted.push(this.recordJudgment(grade, 0, endLane, slide.note, 'slide-end', songTimeMs));
      }
    }

    return emitted;
  }

  isFinished(songTimeMs: number, songDurationMs: number): boolean {
    if (this.activeHolds.size > 0 || this.activeSlides.size > 0) return false;
    const lastNoteEnd = this.notes.reduce(
      (max, n) => Math.max(max, n.endTimeMs ?? n.timeMs),
      0
    );
    const allJudged = this.judgedCount >= this.totalJudgments;
    if (allJudged && songTimeMs >= lastNoteEnd + 900) return true;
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

    // Weight for accuracy & score
    if (grade === 'PERFECT') this.weightedAccuracySum += 1.0;
    else if (grade === 'GREAT') this.weightedAccuracySum += 0.75;
    else if (grade === 'BAD') this.weightedAccuracySum += 0.35;

    // Combo rule: PERFECT and GREAT continue combo; BAD and MISS reset combo!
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
