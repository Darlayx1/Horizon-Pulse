import type { LaneIndex, NoteType, NoteVisualKind, RankGrade } from './chart';

export type JudgmentGrade = 'PERFECT' | 'GREAT' | 'BAD' | 'MISS';

export type TimingBias = 'FAST' | 'LATE' | 'EXACT';

export interface JudgmentEvent {
  grade: JudgmentGrade;
  bias: TimingBias;
  deltaMs: number;
  lane: LaneIndex;
  noteId: string;
  noteType: NoteType;
  noteVisualKind: NoteVisualKind;
  phase: 'tap' | 'hold-start' | 'hold-release' | 'slide-start' | 'slide-checkpoint' | 'slide-end';
  combo: number;
  maxCombo: number;
  progressPct: number;
  timestamp: number;
}

export interface GameplayStats {
  score: number;
  combo: number;
  maxCombo: number;
  totalJudgments: number;
  judgedCount: number;
  /** Max combo reached divided by total judgable notes (0..100, 100% = Full Combo) */
  comboProgressPct: number;
  /** Live current combo divided by total judgable notes (0..100) */
  currentComboPct: number;
  /** Cumulative performance progress (0..100), crossing Rank tier lines C / B / A / A+ / S */
  gameProgressPct: number;
  /** Live dynamic Rank grade computed from current gameplay performance */
  liveGrade: RankGrade;
  accuracy: number;
  counts: Record<JudgmentGrade, number>;
  fastCount: number;
  lateCount: number;
}

export interface GameplayResult extends GameplayStats {
  chartId: string;
  songId: string;
  title: string;
  artist: string;
  difficulty: string;
  level: number;
  grade: RankGrade;
  fullCombo: boolean;
  allPerfect: boolean;
  isNewBest: boolean;
}

export type GraphicsQuality = 'high' | 'balanced' | 'battery' | 'esports';

export type TargetFpsOption = 'auto' | 60 | 90 | 120 | 144 | 165 | 240 | 'unlimited';

export type FeatureOverride = 'auto' | 'on' | 'off';

export type ParticleDensity = 'off' | 'low' | 'normal' | 'high';

export type HitsoundPack = 'crystal' | 'arcade' | 'soft';

export type TouchMarginMode = 'normal' | 'wide';

export type KeyBindings4 = [string, string, string, string];

export interface UserSettings {
  audioOffsetMs: number;
  noteSpeed: number; // 2.0 .. 12.0 (default 6.5)
  musicVolume: number; // 0 .. 1
  sfxVolume: number; // 0 .. 1
  hitsoundEnabled: boolean;
  showFastLate: boolean;
  hapticsEnabled: boolean;
  graphicsQuality: GraphicsQuality;
  laneGlowIntensity: number; // 0.3 .. 1.2
  // High-refresh & performance tuning
  targetFps: TargetFpsOption;
  resolutionScale: number; // 0.7 .. 1.0
  shadowsMode: FeatureOverride;
  bloomMode: FeatureOverride;
  particleDensity: ParticleDensity;
  backgroundDim: number; // 0 .. 0.6
  reducedMotion: boolean;
  // Gameplay & feel customization
  noteScale: number; // 0.85 .. 1.15
  cameraFovOffset: number; // -5 .. +5 degrees
  mirrorMode: boolean;
  showTimingMs: boolean;
  autoPauseOnBlur: boolean;
  // Audio & touch customization
  hitsoundPack: HitsoundPack;
  touchMargin: TouchMarginMode;
  // HUD & controls
  showFpsCounter: boolean;
  showVisualizer: boolean;
  showFeverAura: boolean;
  keyBindings: KeyBindings4;
}

export const TIMING_WINDOWS = {
  TAP: {
    PERFECT: 48,
    GREAT: 95,
    BAD: 140,
  },
  HOLD_RELEASE: {
    PERFECT: 55,
    GREAT: 105,
    BAD: 155,
  },
  SLIDE_END: {
    PERFECT: 60,
    GREAT: 115,
    BAD: 165,
  },
} as const;
