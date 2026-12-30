/**
 * Horizon Pulse — Intelligent Artistic AI Chart Architect (`AiChartComposer`).
 *
 * Transforms deep multi-band STFT audio features into full-song, musical, ergonomically
 * validated 4-lane rhythm charts from start to finish with human-charter artistry:
 * - Multi-scale beat-grid quantization + adaptive musical continuity pass (zero dead sections)
 * - 5 Difficulty Tiers (Easy / Normal / Hard / Expert / Master)
 * - 4 Artistic Choreography Styles (Balanced / Melodic / Technical / Dynamic)
 * - Pitch-contour lane choreography, anti-jack hand alternation, drum-fill staircases,
 *   expressive 2-point & 3-point S-curve pink slides, chorus motif mirroring,
 *   and Hard/Expert/Master hand independence (Hold + opposite-hand counter-taps)
 * - Strict post-pass ergonomic validator: 0 lane overlaps, max 2 simultaneous fingers
 */

import { computeTotalJudgments, type ChartNote, type LaneIndex, type SlidePoint } from '../types/chart';
import type {
  AiChartConfig,
  AiChartGenerationResult,
  AiChartStats,
  AiDifficulty,
  AiIntensityLevel,
  DeepAudioFeatures,
  MusicalOnsetEvent,
  MusicalSectionKind,
  SongSectionSegment,
} from '../types/editor';

interface DifficultyProfile {
  label: string;
  baseLevel: number;
  /** Finest beat grid subdivision (e.g. 2 = 1/2 beat, 4 = 1/4 beat, 8 = 1/8 beat) */
  gridDiv: number;
  /** Minimum beat separation between consecutive melodic events */
  minGapBeats: number;
  /** Target average notes-per-second (scaled gently by song BPM/energy) */
  targetNps: number;
  /** Maximum single-step lane jump in normal melodic passages */
  maxJump: number;
  /** Base minimum sustain duration (in beats) to promote a note into Hold */
  holdMinBeats: number;
  /** Base cooldown (in beats) between Pink Slides */
  slideCooldownBeats: number;
  /** Base cooldown (in beats) between Double Chords */
  doubleCooldownBeats: number;
  /** Allow 3-point S-curve slides */
  allow3PtSlide: boolean;
  /** Allow opposite-hand counter-taps while holding a golden Hold */
  defaultHandIndependence: boolean;
  /** Allow energetic 1/4-beat drum-fill staircases before Chorus drops */
  allowFillStaircases: boolean;
  /** Default intensity presets for UI quick-select */
  defaultHold: AiIntensityLevel;
  defaultSlide: AiIntensityLevel;
  defaultChord: AiIntensityLevel;
  defaultSpecial: AiIntensityLevel;
}

const DIFF_PROFILES: Record<AiDifficulty, DifficultyProfile> = {
  easy: {
    label: 'Easy',
    baseLevel: 3,
    gridDiv: 2,
    minGapBeats: 0.95,
    targetNps: 1.55,
    maxJump: 1,
    holdMinBeats: 1.35,
    slideCooldownBeats: 12.0,
    doubleCooldownBeats: 14.0,
    allow3PtSlide: false,
    defaultHandIndependence: false,
    allowFillStaircases: false,
    defaultHold: 'low',
    defaultSlide: 'low',
    defaultChord: 'off',
    defaultSpecial: 'low',
  },
  normal: {
    label: 'Normal',
    baseLevel: 6,
    gridDiv: 4,
    minGapBeats: 0.48,
    targetNps: 2.55,
    maxJump: 2,
    holdMinBeats: 1.15,
    slideCooldownBeats: 8.0,
    doubleCooldownBeats: 6.5,
    allow3PtSlide: false,
    defaultHandIndependence: false,
    allowFillStaircases: false,
    defaultHold: 'medium',
    defaultSlide: 'medium',
    defaultChord: 'low',
    defaultSpecial: 'low',
  },
  hard: {
    label: 'Hard',
    baseLevel: 9,
    gridDiv: 4,
    minGapBeats: 0.24,
    targetNps: 3.75,
    maxJump: 3,
    holdMinBeats: 0.95,
    slideCooldownBeats: 5.5,
    doubleCooldownBeats: 3.5,
    allow3PtSlide: true,
    defaultHandIndependence: true,
    allowFillStaircases: true,
    defaultHold: 'medium',
    defaultSlide: 'medium',
    defaultChord: 'medium',
    defaultSpecial: 'medium',
  },
  expert: {
    label: 'Expert',
    baseLevel: 12,
    gridDiv: 4,
    minGapBeats: 0.24,
    targetNps: 4.95,
    maxJump: 3,
    holdMinBeats: 0.85,
    slideCooldownBeats: 4.2,
    doubleCooldownBeats: 2.25,
    allow3PtSlide: true,
    defaultHandIndependence: true,
    allowFillStaircases: true,
    defaultHold: 'medium',
    defaultSlide: 'high',
    defaultChord: 'high',
    defaultSpecial: 'high',
  },
  master: {
    label: 'Master',
    baseLevel: 14,
    gridDiv: 8,
    minGapBeats: 0.12,
    targetNps: 6.35,
    maxJump: 3,
    holdMinBeats: 0.75,
    slideCooldownBeats: 3.5,
    doubleCooldownBeats: 1.5,
    allow3PtSlide: true,
    defaultHandIndependence: true,
    allowFillStaircases: true,
    defaultHold: 'high',
    defaultSlide: 'high',
    defaultChord: 'high',
    defaultSpecial: 'high',
  },
};

const INTENSITY_MUL: Record<AiIntensityLevel, number> = {
  off: 0,
  low: 0.55,
  medium: 1.0,
  high: 1.55,
};

export function createAiConfigForDifficulty(
  difficulty: AiDifficulty,
  overrides?: Partial<AiChartConfig>
): AiChartConfig {
  const p = DIFF_PROFILES[difficulty];
  return {
    difficulty,
    style: 'balanced',
    densityScale: 1.0,
    holdIntensity: p.defaultHold,
    slideIntensity: p.defaultSlide,
    chordIntensity: p.defaultChord,
    specialIntensity: p.defaultSpecial,
    scope: 'full',
    autoSyncTiming: false,
    motifMirroring: true,
    handIndependence: p.defaultHandIndependence,
    applyMetadata: true,
    seed: 1,
    ...overrides,
  };
}

export const DEFAULT_AI_CHART_CONFIG: AiChartConfig = createAiConfigForDifficulty('normal');

/**
 * Infers a natural difficulty tier from song BPM and spectral energy when the user
 * chooses to leave difficulty on "Auto / Abaikan".
 */
export function inferAutoDifficultyFromFeatures(features: DeepAudioFeatures): AiDifficulty {
  const bpm = features.estimatedBpm || 120;
  let meanEnergy = 0;
  if (features.energyCurve.length > 0) {
    let sum = 0;
    for (let i = 0; i < features.energyCurve.length; i++) sum += features.energyCurve[i];
    meanEnergy = sum / features.energyCurve.length;
  }
  const onsetRate = features.onsets.length / Math.max(1, features.durationMs / 1000);
  const intensityScore = bpm * 0.45 + meanEnergy * 55 + onsetRate * 8;
  if (intensityScore >= 142) return 'master';
  if (intensityScore >= 122) return 'expert';
  if (intensityScore >= 102) return 'hard';
  if (intensityScore >= 82) return 'normal';
  return 'easy';
}

function mulberry32(seed: number): () => number {
  let a = (seed >>> 0) + 0x6d2b79f5;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampLane(lane: number): LaneIndex {
  return Math.max(0, Math.min(3, Math.round(lane))) as LaneIndex;
}

function mirrorLane(lane: LaneIndex): LaneIndex {
  return (3 - lane) as LaneIndex;
}

interface CandidateBeatEvent {
  beat: number;
  timeMs: number;
  salience: number;
  strength: number;
  bassStrength: number;
  melodyStrength: number;
  highStrength: number;
  pitchNorm: number;
  sustainBeats: number;
  glideDelta: number;
  isCrash: boolean;
  energy: number;
  section: SongSectionSegment;
  isFill: boolean;
  isSyntheticAnchor: boolean;
}

interface ActiveSustainSpan {
  startBeat: number;
  endBeat: number;
  lanes: LaneIndex[];
}

export interface ComposeAiChartOptions {
  bpm: number;
  offsetMs: number;
  config: AiChartConfig;
  existingNotes?: ChartNote[];
  playheadMs?: number;
}

/**
 * Composes an intelligent, musically aligned, artistically choreographed full-song chart
 * from extracted multi-band STFT audio features.
 */
export function composeAiChartFromFeatures(
  features: DeepAudioFeatures,
  options: ComposeAiChartOptions
): AiChartGenerationResult {
  const { config } = options;
  const profile = DIFF_PROFILES[config.difficulty] ?? DIFF_PROFILES.normal;
  const bpm = Math.max(40, Math.min(300, config.autoSyncTiming ? features.estimatedBpm : options.bpm));
  const offsetMs = config.autoSyncTiming ? features.estimatedOffsetMs : options.offsetMs;
  const beatMs = 60_000 / bpm;
  const durationMs = Math.max(2000, features.durationMs);
  const densityScale = Math.max(0.7, Math.min(1.3, config.densityScale));
  const rand = mulberry32(Math.max(1, Math.round(config.seed * 7919 + bpm * 13)));

  const startBoundaryMs =
    config.scope === 'from-playhead'
      ? Math.max(250, Math.round(options.playheadMs ?? 0))
      : Math.max(250, Math.round(offsetMs));
  const endBoundaryMs = Math.max(startBoundaryMs + beatMs, durationMs - 320);

  // Align structural sections to the active BPM/offset
  const sections =
    features.sections.length > 0
      ? features.sections
      : [
          {
            startMs: 0,
            endMs: durationMs,
            kind: 'chorus' as MusicalSectionKind,
            energy: 0.65,
            brightness: 0.5,
            motifGroupId: 0,
            isRepeatClimax: false,
          },
        ];

  const findSectionAt = (ms: number): SongSectionSegment => {
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      if (ms >= s.startMs && ms <= s.endMs) return s;
    }
    return sections[sections.length - 1];
  };

  const sampleCurve = (curve: Float32Array, ms: number): number => {
    if (curve.length === 0) return 0.5;
    const f = Math.max(0, Math.min(curve.length - 1, Math.round((ms / 1000) * features.frameRate)));
    return curve[f];
  };

  // --- PHASE 1: Beat-Grid Quantization & Musical Salience Scoring ---
  const gridDiv = profile.gridDiv;
  const gridMap = new Map<number, CandidateBeatEvent>();

  const beatHierarchyBonus = (beat: number): number => {
    const mod4 = ((beat % 4) + 4) % 4;
    if (Math.min(mod4, 4 - mod4) < 0.04) return 0.34; // Bar downbeat
    const mod2 = ((beat % 2) + 2) % 2;
    if (Math.min(mod2, 2 - mod2) < 0.04) return 0.22; // Half-bar strong beat
    const mod1 = ((beat % 1) + 1) % 1;
    if (Math.min(mod1, 1 - mod1) < 0.04) return 0.14; // Quarter beat
    const modHalf = ((beat % 0.5) + 0.5) % 0.5;
    if (Math.min(modHalf, 0.5 - modHalf) < 0.04) return 0.06; // Eighth off-beat
    return 0;
  };

  const sectionEnergyMul = (kind: MusicalSectionKind): number => {
    switch (kind) {
      case 'chorus':
        return 1.24;
      case 'buildup':
        return 1.12;
      case 'verse':
        return 0.96;
      case 'bridge':
        return 0.88;
      case 'intro':
        return 0.82;
      case 'outro':
        return 0.8;
    }
  };

  const insertCandidate = (ev: CandidateBeatEvent, qIdx: number) => {
    const existing = gridMap.get(qIdx);
    if (!existing || ev.salience > existing.salience) {
      gridMap.set(qIdx, ev);
    }
  };

  for (let i = 0; i < features.onsets.length; i++) {
    const o: MusicalOnsetEvent = features.onsets[i];
    if (o.timeMs < startBoundaryMs - 20 || o.timeMs > endBoundaryMs) continue;

    const rawBeat = (o.timeMs - offsetMs) / beatMs;
    const qIdx = Math.round(rawBeat * gridDiv);
    const beat = qIdx / gridDiv;
    const snappedMs = Math.round(offsetMs + beat * beatMs);
    if (snappedMs < startBoundaryMs || snappedMs > endBoundaryMs) continue;

    const sec = findSectionAt(snappedMs);
    const styleBonus =
      config.style === 'melodic'
        ? o.melodyStrength * 0.22
        : config.style === 'dynamic'
        ? (o.bassStrength + o.highStrength) * 0.14
        : config.style === 'technical'
        ? o.strength * 0.12
        : (o.melodyStrength + o.bassStrength) * 0.1;

    const salience =
      (o.strength * 0.55 +
        o.melodyStrength * 0.22 +
        o.bassStrength * 0.18 +
        (o.isCrash ? 0.28 : 0) +
        beatHierarchyBonus(beat) +
        styleBonus) *
      sectionEnergyMul(sec.kind);

    insertCandidate(
      {
        beat,
        timeMs: snappedMs,
        salience,
        strength: o.strength,
        bassStrength: o.bassStrength,
        melodyStrength: o.melodyStrength,
        highStrength: o.highStrength,
        pitchNorm: o.pitchNorm,
        sustainBeats: o.sustainMs / beatMs,
        glideDelta: o.glideDelta,
        isCrash: o.isCrash,
        energy: o.energy,
        section: sec,
        isFill: false,
        isSyntheticAnchor: false,
      },
      qIdx
    );
  }

  // --- Musical Continuity Pass (Start-to-End Coverage on Soft/Sustained Passages) ---
  // Determine audible span of the track so true silence at very start/end stays clean
  let firstAudibleMs = startBoundaryMs;
  let lastAudibleMs = endBoundaryMs;
  if (features.energyCurve.length > 4) {
    const audibleThreshold = 0.055;
    for (let f = 0; f < features.energyCurve.length; f++) {
      const ms = (f / features.frameRate) * 1000;
      if (ms >= startBoundaryMs && features.energyCurve[f] >= audibleThreshold) {
        firstAudibleMs = ms;
        break;
      }
    }
    for (let f = features.energyCurve.length - 1; f >= 0; f--) {
      const ms = (f / features.frameRate) * 1000;
      if (ms <= endBoundaryMs && features.energyCurve[f] >= audibleThreshold) {
        lastAudibleMs = ms;
        break;
      }
    }
  }

  const anchorStepBeats =
    config.difficulty === 'easy'
      ? 2.0
      : config.difficulty === 'normal'
      ? 1.0
      : config.difficulty === 'hard'
      ? 0.5
      : 0.5;
  const firstAnchorBeat = Math.ceil((Math.max(startBoundaryMs, firstAudibleMs) - offsetMs) / beatMs);
  const lastAnchorBeat = Math.floor((Math.min(endBoundaryMs, lastAudibleMs) - offsetMs) / beatMs);

  for (let b = firstAnchorBeat; b <= lastAnchorBeat; b += anchorStepBeats) {
    const qIdx = Math.round(b * gridDiv);
    if (gridMap.has(qIdx)) continue;
    const ms = Math.round(offsetMs + b * beatMs);
    if (ms < startBoundaryMs || ms > endBoundaryMs) continue;
    const energy = sampleCurve(features.energyCurve, ms);
    if (energy < 0.075) continue; // Respect genuine quiet rests/silence

    const sec = findSectionAt(ms);
    const pitch = sampleCurve(features.pitchCurve, ms);
    const futurePitch = sampleCurve(features.pitchCurve, ms + beatMs * 1.2);
    const nextEnergy = sampleCurve(features.energyCurve, ms + beatMs * 0.8);
    const isDownbeat = Math.abs(((b % 4) + 4) % 4) < 0.04;
    const sustainBeats = nextEnergy >= energy * 0.55 ? (isDownbeat ? 1.5 : 1.0) : 0.4;

    insertCandidate(
      {
        beat: qIdx / gridDiv,
        timeMs: ms,
        salience: (0.28 + energy * 0.42 + beatHierarchyBonus(b)) * sectionEnergyMul(sec.kind),
        strength: Math.min(1, energy * 0.85),
        bassStrength: isDownbeat ? energy * 0.8 : energy * 0.4,
        melodyStrength: energy * 0.72,
        highStrength: sampleCurve(features.brightnessCurve, ms) * energy * 0.5,
        pitchNorm: pitch,
        sustainBeats,
        glideDelta: Math.max(-1, Math.min(1, futurePitch - pitch)),
        isCrash: false,
        energy,
        section: sec,
        isFill: false,
        isSyntheticAnchor: true,
      },
      qIdx
    );
  }

  // --- Drum-Fill Staircase Synthesis Before Chorus Transitions (Hard / Expert / Master) ---
  if (profile.allowFillStaircases) {
    for (let s = 1; s < sections.length; s++) {
      const sec = sections[s];
      if (sec.kind !== 'chorus') continue;
      const dropBeat = Math.round((sec.startMs - offsetMs) / beatMs);
      const step = config.difficulty === 'hard' ? 0.5 : 0.25;
      const fillCount = config.difficulty === 'hard' ? 3 : 4;
      const fillStartBeat = dropBeat - fillCount * step;

      for (let k = 0; k < fillCount; k++) {
        const fb = fillStartBeat + k * step;
        const ms = Math.round(offsetMs + fb * beatMs);
        if (ms < startBoundaryMs || ms > endBoundaryMs) continue;
        const energy = sampleCurve(features.energyCurve, ms);
        if (energy < 0.14) continue;
        const qIdx = Math.round(fb * gridDiv);
        insertCandidate(
          {
            beat: qIdx / gridDiv,
            timeMs: ms,
            salience: 1.05 + k * 0.04,
            strength: Math.max(0.7, energy),
            bassStrength: 0.65,
            melodyStrength: 0.75,
            highStrength: k === fillCount - 1 ? 0.9 : 0.5,
            pitchNorm: sampleCurve(features.pitchCurve, ms),
            sustainBeats: step,
            glideDelta: 0,
            isCrash: k === fillCount - 1,
            energy,
            section: sections[s - 1],
            isFill: true,
            isSyntheticAnchor: false,
          },
          qIdx
        );
      }
    }
  }

  // --- PHASE 2: Adaptive Section-Aware Density Selection ---
  const allCandidates = Array.from(gridMap.values()).sort((a, b) => a.beat - b.beat);
  const selectedEvents: CandidateBeatEvent[] = [];

  const minGapBeats = Math.max(
    1 / gridDiv - 0.005,
    profile.minGapBeats / Math.pow(densityScale, 0.45)
  );

  // Select per 4-bar section so each section hits its musical target density cleanly
  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const sec = sections[sIdx];
    const secCandidates = allCandidates.filter(
      (c) => c.timeMs >= sec.startMs && c.timeMs < (sIdx === sections.length - 1 ? sec.endMs + 1 : sec.endMs)
    );
    if (secCandidates.length === 0) continue;

    const secDurSec = Math.max(1, (sec.endMs - sec.startMs) / 1000);
    const sectionFactor =
      sec.kind === 'chorus'
        ? 1.24
        : sec.kind === 'buildup'
        ? 1.1
        : sec.kind === 'verse'
        ? 0.92
        : sec.kind === 'bridge'
        ? 0.78
        : 0.72;
    const styleDensityMul =
      config.style === 'technical'
        ? 1.1
        : config.style === 'melodic'
        ? 0.94
        : config.style === 'dynamic'
        ? 1.04
        : 1.0;

    const targetCount = Math.max(
      2,
      Math.round(secDurSec * profile.targetNps * densityScale * sectionFactor * styleDensityMul)
    );

    // Always prioritize musical fills & highest salience peaks while respecting minGapBeats
    const ranked = [...secCandidates].sort((a, b) => {
      const fa = a.isFill ? 2.0 : 0;
      const fb = b.isFill ? 2.0 : 0;
      return fb + b.salience - (fa + a.salience);
    });

    const chosen: CandidateBeatEvent[] = [];
    for (let i = 0; i < ranked.length && chosen.length < targetCount; i++) {
      const cand = ranked[i];
      const tooClose = chosen.some((ex) => {
        const gap = Math.abs(ex.beat - cand.beat);
        const effGap = cand.isFill && ex.isFill ? Math.min(minGapBeats, 0.24) : minGapBeats;
        return gap < effGap - 0.005;
      });
      if (tooClose) continue;
      chosen.push(cand);
    }

    // Guarantee continuity: if a > 3.5-beat gap exists inside an audible section, pull the best bridging candidate
    chosen.sort((a, b) => a.beat - b.beat);
    const maxAllowedGapBeats =
      config.difficulty === 'easy' ? 4.0 : config.difficulty === 'normal' ? 3.0 : 2.5;
    for (let pass = 0; pass < 2; pass++) {
      const extras: CandidateBeatEvent[] = [];
      for (let i = 0; i < chosen.length - 1; i++) {
        const a = chosen[i];
        const b = chosen[i + 1];
        if (b.beat - a.beat <= maxAllowedGapBeats) continue;
        const mid = secCandidates
          .filter(
            (c) =>
              c.beat > a.beat + minGapBeats &&
              c.beat < b.beat - minGapBeats &&
              c.energy >= 0.09
          )
          .sort((x, y) => y.salience - x.salience)[0];
        if (mid) extras.push(mid);
      }
      if (extras.length === 0) break;
      chosen.push(...extras);
      chosen.sort((a, b) => a.beat - b.beat);
    }

    selectedEvents.push(...chosen);
  }

  selectedEvents.sort((a, b) => a.beat - b.beat);

  // Deduplicate boundary collisions across adjacent sections
  const events: CandidateBeatEvent[] = [];
  for (const ev of selectedEvents) {
    const prev = events[events.length - 1];
    if (prev && ev.beat - prev.beat < minGapBeats - 0.005) {
      if (ev.salience > prev.salience) {
        events[events.length - 1] = ev;
      }
      continue;
    }
    events.push(ev);
  }

  // --- PHASE 3: Artistic Lane Choreography & Note Type Synthesis ---
  const holdMul = INTENSITY_MUL[config.holdIntensity];
  const slideMul = INTENSITY_MUL[config.slideIntensity];
  const chordMul = INTENSITY_MUL[config.chordIntensity];
  const specialMul = INTENSITY_MUL[config.specialIntensity];

  const styleHoldMul = config.style === 'melodic' ? 1.3 : config.style === 'technical' ? 0.85 : 1.0;
  const styleSlideMul = config.style === 'melodic' ? 1.35 : config.style === 'dynamic' ? 1.15 : 1.0;
  const styleChordMul = config.style === 'dynamic' ? 1.35 : config.style === 'melodic' ? 0.8 : 1.0;
  const styleSpecialMul = config.style === 'dynamic' ? 1.35 : 1.0;

  const laneBusyUntil = [0, 0, 0, 0];
  const activeSustains: ActiveSustainSpan[] = [];
  const timestampUsage = new Map<number, Set<LaneIndex>>();

  const countSustainsAt = (beat: number): number => {
    let c = 0;
    for (let i = 0; i < activeSustains.length; i++) {
      const s = activeSustains[i];
      if (beat >= s.startBeat - 0.02 && beat <= s.endBeat + 0.08) c++;
    }
    return c;
  };

  const isLaneBusy = (lane: LaneIndex, beat: number): boolean => laneBusyUntil[lane] > beat + 0.015;

  const reserveTimestamp = (beat: number, lane: LaneIndex) => {
    const q = Math.round(beat * 16);
    let set = timestampUsage.get(q);
    if (!set) {
      set = new Set();
      timestampUsage.set(q, set);
    }
    set.add(lane);
  };

  const countFingersAt = (beat: number): number => {
    const q = Math.round(beat * 16);
    return (timestampUsage.get(q)?.size ?? 0) + countSustainsAt(beat);
  };

  // Seed initial artistic state
  const generated: ChartNote[] = [];
  let idCounter = 1;
  const runTag = `${Date.now().toString(36).slice(-4)}${Math.floor(rand() * 1296)
    .toString(36)
    .padStart(2, '0')}`;
  const nextAiId = (): string => `ai-${runTag}-${idCounter++}`;
  let prevLane: LaneIndex = clampLane(Math.floor(rand() * 2) + 1);
  let prevPitch = events[0]?.pitchNorm ?? 0.5;
  let prevBeat = -8;
  let lastHand: 0 | 1 = prevLane < 2 ? 0 : 1;
  let sameLaneStreak = 0;
  let staircaseDir: -1 | 1 = rand() > 0.5 ? 1 : -1;
  let slideCooldownBeat = -16;
  let doubleCooldownBeat = -12;
  let holdCooldownBeat = -8;

  // Motif memory: `${motifGroupId}:${relStepIn4Bars}` -> LaneIndex
  const motifLaneMemory = new Map<string, LaneIndex>();

  const chooseArtisticLane = (ev: CandidateBeatEvent): LaneIndex | -1 => {
    const relStep = Math.round((((ev.beat % 16) + 16) % 16) * 4);
    const motifKey = `${ev.section.motifGroupId}:${relStep}`;
    const dtBeat = ev.beat - prevBeat;
    const pitchDiff = ev.pitchNorm - prevPitch;

    let target: LaneIndex;

    // 1. Artistic Motif Mirroring on Repeat Chorus Climaxes
    if (
      config.motifMirroring &&
      ev.section.isRepeatClimax &&
      motifLaneMemory.has(motifKey)
    ) {
      target = mirrorLane(motifLaneMemory.get(motifKey)!);
    }
    // 2. Smooth Staircase Sweep on Pre-Chorus Drum Fills
    else if (ev.isFill) {
      let nextL = prevLane + staircaseDir;
      if (nextL < 0 || nextL > 3) {
        staircaseDir = (staircaseDir === 1 ? -1 : 1) as -1 | 1;
        nextL = prevLane + staircaseDir;
      }
      target = clampLane(nextL);
    }
    // 3. Technical Fast Streams: Crisp Hand-Alternating Trills & Runs (Anti-Jack!)
    else if (
      (config.style === 'technical' && dtBeat <= 0.52) ||
      dtBeat <= 0.28
    ) {
      const nextHand: 0 | 1 = lastHand === 0 ? 1 : 0;
      if (nextHand === 0) {
        target = ev.pitchNorm >= prevPitch ? 1 : 0;
      } else {
        target = ev.pitchNorm >= prevPitch ? 3 : 2;
      }
      // Occasional sweeping staircase variation on 16th runs
      if (Math.abs(pitchDiff) > 0.16) {
        const dir = pitchDiff > 0 ? 1 : -1;
        const stepped = prevLane + dir;
        if (stepped >= 0 && stepped <= 3) {
          target = stepped as LaneIndex;
        }
      }
    }
    // 4. Musical Pitch-Contour Choreography
    else {
      // Map pitchNorm [0..1] smoothly across L1..L4 with slight seeded phrase inflection
      const inflection = (rand() - 0.5) * (config.style === 'melodic' ? 0.08 : 0.16);
      const mapped = clampLane(Math.floor(Math.max(0, Math.min(0.999, ev.pitchNorm + inflection)) * 4));
      target = mapped;

      // Follow melodic direction cleanly
      if (pitchDiff >= 0.09 && target <= prevLane && prevLane < 3) {
        target = (prevLane + 1) as LaneIndex;
      } else if (pitchDiff <= -0.09 && target >= prevLane && prevLane > 0) {
        target = (prevLane - 1) as LaneIndex;
      } else if (Math.abs(pitchDiff) < 0.05 && dtBeat <= 0.65) {
        // Prevent monotonous jacks on repeated notes
        if (sameLaneStreak >= 1 || config.difficulty === 'hard' || config.difficulty === 'expert' || config.difficulty === 'master') {
          if (config.style === 'dynamic' || config.style === 'technical') {
            target = prevLane < 2 ? (prevLane === 0 ? 2 : 3) : prevLane === 3 ? 1 : 0;
          } else {
            target = (prevLane < 3 ? prevLane + 1 : prevLane - 1) as LaneIndex;
          }
        }
      }

      // Dynamic style favors bolder outer-lane accents on strong bass/crashes
      if (config.style === 'dynamic' && (ev.isCrash || ev.bassStrength > 0.78)) {
        target = lastHand === 0 ? 3 : 0;
      }

      // Enforce ergonomic maxJump per difficulty
      const maxJump =
        config.style === 'melodic' ? Math.max(1, Math.min(2, profile.maxJump)) : profile.maxJump;
      if (Math.abs(target - prevLane) > maxJump) {
        target = clampLane(prevLane + Math.sign(target - prevLane) * maxJump);
      }
    }

    // Hard anti-jack safety: never place 3+ consecutive notes on the same lane
    if (target === prevLane && sameLaneStreak >= 1 && dtBeat < 1.25) {
      const alt = prevLane < 2 ? ((prevLane + 1) as LaneIndex) : ((prevLane - 1) as LaneIndex);
      target = alt;
    }

    // Route gracefully to closest free lane if busy by an active Hold/Slide
    if (isLaneBusy(target, ev.beat)) {
      const free = ([0, 1, 2, 3] as LaneIndex[])
        .filter((l) => !isLaneBusy(l, ev.beat))
        .sort((a, b) => Math.abs(a - target) - Math.abs(b - target));
      if (free.length === 0) return -1;
      target = free[0];
    }

    // Record first Chorus motif for later mirrored payoff
    if (ev.section.kind === 'chorus' && !ev.section.isRepeatClimax && !motifLaneMemory.has(motifKey)) {
      motifLaneMemory.set(motifKey, target);
    }

    return target;
  };

  const effSlideCooldown =
    slideMul > 0 ? profile.slideCooldownBeats / (slideMul * styleSlideMul) : Infinity;
  const effDoubleCooldown =
    chordMul > 0 ? profile.doubleCooldownBeats / (chordMul * styleChordMul) : Infinity;
  const effHoldCooldown = holdMul > 0 ? 2.2 / (holdMul * styleHoldMul) : Infinity;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const next = events[i + 1];
    const nextBeat = next ? next.beat : (endBoundaryMs - offsetMs) / beatMs;
    const availGap = Math.max(0, nextBeat - ev.beat);

    // Ergonomic invariant: max 2 simultaneous active fingers
    if (countFingersAt(ev.beat) >= 2) continue;

    const lane = chooseArtisticLane(ev);
    if (lane === -1) continue;

    const activeSustainsNow = countSustainsAt(ev.beat);
    const isStrongSection =
      ev.section.kind === 'chorus' || ev.section.kind === 'buildup' || ev.section.kind === 'bridge';
    const isBarDownbeat = Math.min(((ev.beat % 4) + 4) % 4, 4 - (((ev.beat % 4) + 4) % 4)) < 0.05;

    // 1. Expressive Pink Slide Note (Sweeps, Glides, Risers & Phrase Climaxes)
    const glideQualifies =
      Math.abs(ev.glideDelta) >= 0.055 ||
      (isStrongSection && ev.sustainBeats >= 1.0) ||
      (isBarDownbeat && ev.sustainBeats >= 0.9);
    const minSlideGap =
      config.difficulty === 'easy' ? 1.1 : config.difficulty === 'normal' ? 0.85 : 0.45;
    const wantSlide =
      slideMul > 0 &&
      !ev.isFill &&
      activeSustainsNow === 0 &&
      ev.beat - slideCooldownBeat >= effSlideCooldown &&
      availGap >= minSlideGap &&
      ev.sustainBeats >= 0.75 &&
      (glideQualifies || (slideMul > 1.2 && isBarDownbeat));

    if (wantSlide) {
      const maxSpanBeats =
        config.difficulty === 'easy' || config.difficulty === 'normal'
          ? Math.min(ev.sustainBeats, Math.max(0.75, availGap - 0.25))
          : Math.min(ev.sustainBeats, 2.0);
      const slideBeats = Math.min(2.25, Math.max(0.75, Math.round(maxSpanBeats * 4) / 4));
      if (slideBeats >= 0.75) {
        const dir =
          Math.abs(ev.glideDelta) >= 0.04
            ? ev.glideDelta > 0
              ? 1
              : -1
            : next && next.pitchNorm !== ev.pitchNorm
            ? next.pitchNorm > ev.pitchNorm
              ? 1
              : -1
            : lane < 2
            ? 1
            : -1;
        const span =
          config.difficulty === 'easy'
            ? 1
            : config.difficulty === 'normal'
            ? 1
            : slideBeats >= 1.5 && (config.style === 'melodic' || config.style === 'dynamic')
            ? 2
            : 1 + (rand() > 0.55 ? 1 : 0);

        let endLane = lane + dir * span;
        if (endLane < 0 || endLane > 3) endLane = lane - dir * span;
        let clampedEnd = clampLane(endLane);
        if (clampedEnd === lane) clampedEnd = (lane < 2 ? lane + 1 : lane - 1) as LaneIndex;

        const useSCurve =
          profile.allow3PtSlide &&
          slideBeats >= 1.5 &&
          (ev.section.kind === 'chorus' || ev.section.kind === 'buildup' || config.style === 'melodic');

        const endTimeMs = Math.min(endBoundaryMs, Math.round(offsetMs + (ev.beat + slideBeats) * beatMs));
        if (endTimeMs > ev.timeMs + 220) {
          const points: SlidePoint[] = [];
          if (useSCurve) {
            const midLane = clampLane(lane + dir);
            const finalLane =
              midLane === clampedEnd
                ? ((clampedEnd > 1 ? clampedEnd - 1 : clampedEnd + 1) as LaneIndex)
                : clampedEnd;
            const midTimeMs = Math.round((ev.timeMs + endTimeMs) * 0.5);
            points.push(
              { timeMs: ev.timeMs, lane },
              { timeMs: midTimeMs, lane: midLane },
              { timeMs: endTimeMs, lane: finalLane }
            );
            clampedEnd = finalLane;
          } else {
            points.push(
              { timeMs: ev.timeMs, lane },
              { timeMs: endTimeMs, lane: clampedEnd }
            );
          }

          const minL = Math.min(...points.map((p) => p.lane));
          const maxL = Math.max(...points.map((p) => p.lane));
          let clear = true;
          for (let l = minL; l <= maxL; l++) {
            if (isLaneBusy(l as LaneIndex, ev.beat)) clear = false;
          }

          if (clear) {
            const endBeat = (endTimeMs - offsetMs) / beatMs;
            generated.push({
              id: nextAiId(),
              type: 'slide',
              lane,
              timeMs: ev.timeMs,
              endTimeMs,
              points,
            });
            for (let l = minL; l <= maxL; l++) {
              laneBusyUntil[l] = Math.max(laneBusyUntil[l], endBeat + 0.25);
            }
            activeSustains.push({
              startBeat: ev.beat,
              endBeat,
              lanes: [lane, clampedEnd],
            });
            reserveTimestamp(ev.beat, lane);
            slideCooldownBeat = ev.beat;
            sameLaneStreak = 0;
            prevLane = clampedEnd;
            prevPitch = ev.pitchNorm;
            prevBeat = ev.beat;
            lastHand = clampedEnd < 2 ? 0 : 1;
            continue;
          }
        }
      }
    }

    // 2. Expressive Golden Hold Note (Sustained Vocal/Pad/Harmony Notes)
    const allowCounterTap = config.handIndependence && config.difficulty !== 'easy' && config.difficulty !== 'normal';
    const minHoldSustain = profile.holdMinBeats / Math.max(0.5, Math.sqrt(holdMul * styleHoldMul));
    const wantHold =
      holdMul > 0 &&
      !ev.isFill &&
      activeSustainsNow === 0 &&
      ev.beat - holdCooldownBeat >= effHoldCooldown &&
      ev.sustainBeats >= minHoldSustain &&
      (allowCounterTap ? ev.sustainBeats >= 0.85 : availGap >= 0.85);

    if (wantHold) {
      const rawHoldBeats = allowCounterTap
        ? Math.min(ev.sustainBeats, 2.75)
        : Math.min(ev.sustainBeats, availGap - 0.25, 2.5);
      const holdBeats = Math.round(rawHoldBeats * 4) / 4;
      const endTimeMs = Math.min(endBoundaryMs, Math.round(offsetMs + (ev.beat + holdBeats) * beatMs));

      if (holdBeats >= 0.5 && endTimeMs >= ev.timeMs + 220) {
        const endBeat = (endTimeMs - offsetMs) / beatMs;
        generated.push({
          id: nextAiId(),
          type: 'hold',
          lane,
          timeMs: ev.timeMs,
          endTimeMs,
        });

        laneBusyUntil[lane] = Math.max(laneBusyUntil[lane], endBeat + 0.24);
        if (!allowCounterTap) {
          for (let l = 0; l < 4; l++) {
            laneBusyUntil[l] = Math.max(laneBusyUntil[l], endBeat + 0.2);
          }
        } else {
          // Lock same-hand sibling lane so counter-taps cleanly go to the opposite hand!
          const sibling: LaneIndex = lane === 0 ? 1 : lane === 1 ? 0 : lane === 2 ? 3 : 2;
          laneBusyUntil[sibling] = Math.max(laneBusyUntil[sibling], endBeat + 0.12);
        }
        activeSustains.push({ startBeat: ev.beat, endBeat, lanes: [lane] });
        reserveTimestamp(ev.beat, lane);
        holdCooldownBeat = ev.beat;

        // Pair Hold head with an opposite-hand accent Tap on major Chorus crashes
        if (
          chordMul > 0 &&
          (ev.isCrash || (isBarDownbeat && ev.section.kind === 'chorus')) &&
          ev.beat - doubleCooldownBeat >= effDoubleCooldown &&
          countFingersAt(ev.beat) < 2
        ) {
          const oppLanes: LaneIndex[] = lane < 2 ? [3, 2] : [0, 1];
          const pairLane = oppLanes.find((l) => !isLaneBusy(l, ev.beat));
          if (pairLane !== undefined) {
            generated.push({
              id: nextAiId(),
              type: 'tap',
              lane: pairLane,
              timeMs: ev.timeMs,
              special: specialMul > 0 && ev.isCrash,
            });
            laneBusyUntil[pairLane] = Math.max(laneBusyUntil[pairLane], ev.beat + 0.24);
            reserveTimestamp(ev.beat, pairLane);
            doubleCooldownBeat = ev.beat;
          }
        }

        sameLaneStreak = 0;
        prevLane = lane;
        prevPitch = ev.pitchNorm;
        prevBeat = ev.beat;
        lastHand = lane < 2 ? 0 : 1;
        continue;
      }
    }

    // 3. Purposeful Cyan Special Accent vs Golden Tap Note
    const specialThreshold =
      specialMul <= 0
        ? Infinity
        : Math.max(0.55, 0.92 - 0.18 * specialMul * styleSpecialMul);
    const isSpecial =
      specialMul > 0 &&
      (ev.isCrash ||
        (ev.isFill && ev.highStrength > 0.7) ||
        (isStrongSection && ev.strength >= specialThreshold && (lane === 0 || lane === 3 || config.difficulty === 'expert' || config.difficulty === 'master')));

    generated.push({
      id: nextAiId(),
      type: 'tap',
      lane,
      timeMs: ev.timeMs,
      special: isSpecial,
    });
    laneBusyUntil[lane] = Math.max(laneBusyUntil[lane], ev.beat + Math.min(0.2, minGapBeats * 0.85));
    reserveTimestamp(ev.beat, lane);

    // 4. Musical Ergonomic Double Chords (Opposite-Hand Horizontal Connector Bar)
    const chordTrigger =
      ev.isCrash ||
      (isBarDownbeat && ev.energy >= 0.48) ||
      (ev.section.kind === 'chorus' &&
        ev.bassStrength >= 0.62 &&
        (config.difficulty === 'hard' || config.difficulty === 'expert' || config.difficulty === 'master')) ||
      (chordMul > 1.2 && ev.strength >= 0.72);

    if (
      chordMul > 0 &&
      !ev.isFill &&
      activeSustainsNow === 0 &&
      countFingersAt(ev.beat) < 2 &&
      ev.beat - doubleCooldownBeat >= effDoubleCooldown &&
      chordTrigger
    ) {
      const oppLanes: LaneIndex[] = lane < 2 ? (lane === 0 ? [3, 2] : [2, 3]) : lane === 3 ? [0, 1] : [1, 0];
      const pairLane = oppLanes.find((l) => !isLaneBusy(l, ev.beat));
      if (pairLane !== undefined) {
        generated.push({
          id: nextAiId(),
          type: 'tap',
          lane: pairLane,
          timeMs: ev.timeMs,
          special: Boolean(isSpecial && ev.isCrash),
        });
        laneBusyUntil[pairLane] = Math.max(laneBusyUntil[pairLane], ev.beat + 0.2);
        reserveTimestamp(ev.beat, pairLane);
        doubleCooldownBeat = ev.beat;
      }
    }

    sameLaneStreak = lane === prevLane ? sameLaneStreak + 1 : 0;
    prevLane = lane;
    prevPitch = ev.pitchNorm;
    prevBeat = ev.beat;
    lastHand = lane < 2 ? 0 : 1;
  }

  // --- PHASE 4: Strict Ergonomic Playability Validator & Scope Merge ---
  const validatedNew = enforceErgonomicInvariants(generated, durationMs);

  let finalNotes: ChartNote[];
  if (config.scope === 'from-playhead' && options.existingNotes && options.existingNotes.length > 0) {
    const kept = options.existingNotes
      .filter((n) => (n.endTimeMs ?? n.timeMs) < startBoundaryMs - 25)
      .map((n) => ({
        ...n,
        points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
      }));
    finalNotes = enforceErgonomicInvariants([...kept, ...validatedNew], durationMs);
  } else {
    finalNotes = validatedNew;
  }

  // --- PHASE 5: Stats & Calibrated Level Recommendation (1..15) ---
  const stats = computeAiChartStats(finalNotes, durationMs);
  const suggestedLevel = estimateChartLevel(stats, config.difficulty, profile.baseLevel);

  return {
    notes: finalNotes,
    suggestedLevel,
    suggestedDifficulty: profile.label,
    suggestedBpm: bpm,
    suggestedOffsetMs: offsetMs,
    sections,
    stats,
  };
}

/**
 * Post-pass sanitizer enforcing ironclad Horizon Pulse chart invariants:
 * 1. Strictly sorted chronologically then left-to-right
 * 2. Valid lanes (0..3) and timestamps within [0, durationMs]
 * 3. Slide points sorted and synchronized with `lane`, `timeMs`, and `endTimeMs`
 * 4. Zero same-lane overlaps (respecting active Hold/Slide tails)
 * 5. Maximum 2 simultaneous active fingers at any timestamp
 */
export function enforceErgonomicInvariants(notes: ChartNote[], durationMs: number): ChartNote[] {
  const sorted: ChartNote[] = notes
    .map((n): ChartNote => {
      const lane = clampLane(n.lane);
      const timeMs = Math.max(0, Math.min(durationMs - 100, Math.round(n.timeMs)));
      if (n.type === 'slide') {
        const pts: SlidePoint[] =
          n.points && n.points.length >= 2
            ? n.points
                .map((p) => ({
                  timeMs: Math.max(0, Math.min(durationMs - 80, Math.round(p.timeMs))),
                  lane: clampLane(p.lane),
                }))
                .sort((a, b) => a.timeMs - b.timeMs)
            : [
                { timeMs, lane },
                {
                  timeMs: Math.min(durationMs - 80, Math.max(timeMs + 220, Math.round(n.endTimeMs ?? timeMs + 400))),
                  lane: (lane < 2 ? lane + 1 : lane - 1) as LaneIndex,
                },
              ];
        // Ensure strictly increasing point times
        for (let i = 1; i < pts.length; i++) {
          if (pts[i].timeMs <= pts[i - 1].timeMs + 60) {
            pts[i].timeMs = Math.min(durationMs - 80, pts[i - 1].timeMs + 80);
          }
        }
        return {
          ...n,
          lane: pts[0].lane,
          timeMs: pts[0].timeMs,
          endTimeMs: pts[pts.length - 1].timeMs,
          points: pts,
        };
      }
      if (n.type === 'hold') {
        const endTimeMs = Math.min(
          durationMs - 80,
          Math.max(timeMs + 160, Math.round(n.endTimeMs ?? timeMs + 350))
        );
        return { ...n, lane, timeMs, endTimeMs };
      }
      return { ...n, lane, timeMs, endTimeMs: undefined, points: undefined };
    })
    .sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);

  const accepted: ChartNote[] = [];
  const laneFreeAt = [-1000, -1000, -1000, -1000];
  const activeEnds: number[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const n = sorted[i];
    // Prune expired holds/slides
    for (let k = activeEnds.length - 1; k >= 0; k--) {
      if (activeEnds[k] + 40 <= n.timeMs) activeEnds.splice(k, 1);
    }

    // Count notes already placed at this exact timestamp (<= 2ms)
    let simCount = 0;
    let dupLane = false;
    for (let j = accepted.length - 1; j >= 0; j--) {
      const prev = accepted[j];
      if (n.timeMs - prev.timeMs > 2) break;
      simCount++;
      if (prev.lane === n.lane) dupLane = true;
    }
    if (dupLane) continue;
    if (simCount + activeEnds.length >= 2) continue;

    // Check lane busy status
    if (n.timeMs < laneFreeAt[n.lane]) continue;
    if (n.type === 'slide' && n.points) {
      const minL = Math.min(...n.points.map((p) => p.lane));
      const maxL = Math.max(...n.points.map((p) => p.lane));
      let blocked = false;
      for (let l = minL; l <= maxL; l++) {
        if (n.timeMs < laneFreeAt[l]) blocked = true;
      }
      if (blocked) continue;
      for (let l = minL; l <= maxL; l++) {
        laneFreeAt[l] = (n.endTimeMs ?? n.timeMs) + 75;
      }
      activeEnds.push(n.endTimeMs ?? n.timeMs);
    } else if (n.type === 'hold') {
      laneFreeAt[n.lane] = (n.endTimeMs ?? n.timeMs) + 75;
      activeEnds.push(n.endTimeMs ?? n.timeMs);
    } else {
      laneFreeAt[n.lane] = n.timeMs + 45;
    }

    accepted.push(n);
  }

  const seenIds = new Set<string>();
  const deduped = accepted
    .sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane)
    .map((n, idx) => {
      let id = typeof n.id === 'string' && n.id.length > 0 ? n.id : `ai-fix-${idx}-${n.timeMs}`;
      if (seenIds.has(id)) {
        let s = 2;
        while (seenIds.has(`${id}#${s}`)) s++;
        id = `${id}#${s}`;
      }
      seenIds.add(id);
      return id === n.id ? n : { ...n, id };
    });

  return deduped;
}

export function computeAiChartStats(notes: ChartNote[], durationMs: number): AiChartStats {
  let tapCount = 0;
  let specialCount = 0;
  let holdCount = 0;
  let slideCount = 0;
  let doubleCount = 0;

  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    if (n.type === 'hold') holdCount++;
    else if (n.type === 'slide') slideCount++;
    else {
      tapCount++;
      if (n.special) specialCount++;
    }
    if (i > 0 && Math.abs(n.timeMs - notes[i - 1].timeMs) <= 1.5) {
      doubleCount++;
    }
  }

  const totalJudgments = computeTotalJudgments(notes);
  const coverageStartMs = notes.length > 0 ? notes[0].timeMs : 0;
  const coverageEndMs =
    notes.length > 0 ? Math.max(...notes.map((n) => n.endTimeMs ?? n.timeMs)) : 0;
  const activeSpanSec = Math.max(1, (coverageEndMs - coverageStartMs) / 1000 || durationMs / 1000);
  const avgNps = Math.round((notes.length / activeSpanSec) * 10) / 10;

  // Sliding 4-second peak NPS window
  let peakWindow = 0;
  let left = 0;
  for (let right = 0; right < notes.length; right++) {
    while (notes[right].timeMs - notes[left].timeMs > 4000) left++;
    const count = right - left + 1;
    if (count > peakWindow) peakWindow = count;
  }
  const peakNps = Math.round((peakWindow / 4) * 10) / 10;

  return {
    totalNotes: notes.length,
    totalJudgments,
    tapCount,
    specialCount,
    holdCount,
    slideCount,
    doubleCount,
    avgNps,
    peakNps,
    coverageStartMs,
    coverageEndMs,
  };
}

function estimateChartLevel(
  stats: AiChartStats,
  difficulty: AiDifficulty,
  baseLevel: number
): number {
  const npsScore = stats.avgNps * 1.45 + stats.peakNps * 0.45;
  const complexityBonus =
    (stats.slideCount > 8 ? 0.6 : 0) +
    (stats.doubleCount > 16 ? 0.8 : 0) +
    (stats.holdCount > 14 ? 0.4 : 0);
  const raw = npsScore * 0.55 + baseLevel * 0.55 + complexityBonus * 0.4;
  const minByDiff: Record<AiDifficulty, number> = {
    easy: 1,
    normal: 4,
    hard: 7,
    expert: 10,
    master: 13,
  };
  const maxByDiff: Record<AiDifficulty, number> = {
    easy: 5,
    normal: 8,
    hard: 11,
    expert: 14,
    master: 15,
  };
  return Math.max(minByDiff[difficulty], Math.min(maxByDiff[difficulty], Math.round(raw)));
}
