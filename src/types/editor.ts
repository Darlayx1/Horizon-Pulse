import type { ChartNote, LaneIndex, NoteType } from './chart';

export type EditorTool = 'tap' | 'hold' | 'slide' | 'select' | 'erase';

export type SnapDivision = 1 | 2 | 3 | 4 | 6 | 8 | 12 | 16 | 0; // 0 = free

export type EditorTab = 'timing' | 'actions' | 'info';

export type SelectionMode = 'single' | 'multi' | 'range';

export type NoteTypeFilter = 'all' | NoteType;

export type PasteMode = 'safe-merge' | 'overwrite-range';

export interface TimeRange {
  startMs: number;
  endMs: number;
  /** Optional subset of active lanes (undefined or all 4 lanes = L1–L4) */
  lanes?: LaneIndex[];
}

export interface SelectionFilter {
  lanes?: LaneIndex[];
  noteType?: NoteTypeFilter;
}

export interface ClipboardPayload {
  notes: ChartNote[];
  /**
   * Time anchor preserved when pasting:
   * - From Range [A..B]: anchorMs = A (preserves leading rests inside the range)
   * - From Single/Multi note selection: anchorMs = min(note.timeMs)
   */
  anchorMs: number;
  /** Total span duration (B - A for range, or maxEnd - minStart for discrete notes) */
  spanMs: number;
  /** Human-readable origin label (e.g. "Rentang B05.1–B09.1" or "6 Note") */
  sourceLabel: string;
  sourceKind: 'copy' | 'cut';
  lanes?: LaneIndex[];
}

export interface SelectionSummary {
  count: number;
  tapCount: number;
  holdCount: number;
  slideCount: number;
  minMs: number | null;
  maxMs: number | null;
  range: TimeRange | null;
  isAll: boolean;
}

export type AiEngineMode = 'gemini' | 'local';

export type AiDifficulty = 'easy' | 'normal' | 'hard' | 'expert' | 'master';

export type OptionalAiDifficulty = 'auto' | AiDifficulty;

export type AiChoreographyStyle = 'balanced' | 'melodic' | 'technical' | 'dynamic';

export type AiIntensityLevel = 'off' | 'low' | 'medium' | 'high';

export type AiFillScope = 'full' | 'from-playhead';

export type MusicalSectionKind = 'intro' | 'verse' | 'buildup' | 'chorus' | 'bridge' | 'outro';

export interface WaveformData {
  /** Normalized peak amplitudes [0..1], ~80 bins per second */
  peaks: Float32Array;
  binsPerSecond: number;
  durationMs: number;
}

export interface AudioAnalysisResult {
  estimatedBpm: number;
  estimatedOffsetMs: number;
  confidence: number;
  onsetsMs: number[];
  waveform: WaveformData;
}

export interface MusicalOnsetEvent {
  timeMs: number;
  /** Overall normalized onset salience [0..1] */
  strength: number;
  /** Low-frequency kick/bass attack [0..1] */
  bassStrength: number;
  /** Mid-range snare/harmony attack [0..1] */
  midStrength: number;
  /** Melodic/vocal lead attack [0..1] */
  melodyStrength: number;
  /** High-frequency cymbal/hi-hat attack [0..1] */
  highStrength: number;
  /** Normalized melodic pitch height [0..1] (0 = low, 1 = high) */
  pitchNorm: number;
  /** Estimated harmonic sustain duration in ms */
  sustainMs: number;
  /** Pitch contour movement across the sustain window [-1..1] */
  glideDelta: number;
  /** Broadband + high-end cymbal/drop crash accent flag */
  isCrash: boolean;
  /** Local RMS loudness [0..1] */
  energy: number;
}

export interface SongSectionSegment {
  startMs: number;
  endMs: number;
  kind: MusicalSectionKind;
  energy: number;
  brightness: number;
  motifGroupId: number;
  isRepeatClimax: boolean;
}

export interface DeepAudioFeatures {
  durationMs: number;
  sampleRate: number;
  estimatedBpm: number;
  estimatedOffsetMs: number;
  confidence: number;
  frameRate: number;
  energyCurve: Float32Array;
  brightnessCurve: Float32Array;
  pitchCurve: Float32Array;
  onsets: MusicalOnsetEvent[];
  sections: SongSectionSegment[];
  waveform: WaveformData;
}

export interface AiChartConfig {
  difficulty: AiDifficulty;
  style: AiChoreographyStyle;
  /** Fine density multiplier [0.7 .. 1.3] */
  densityScale: number;
  holdIntensity: AiIntensityLevel;
  slideIntensity: AiIntensityLevel;
  chordIntensity: AiIntensityLevel;
  specialIntensity: AiIntensityLevel;
  scope: AiFillScope;
  autoSyncTiming: boolean;
  motifMirroring: boolean;
  handIndependence: boolean;
  applyMetadata: boolean;
  seed: number;
}

export interface GeminiChartConfig {
  /** 'auto' lets Gemini decide the best difficulty/level naturally for the song */
  difficulty: OptionalAiDifficulty;
  /** Optional creative direction written by the user */
  customInstructions: string;
  scope: AiFillScope;
  autoSyncTiming: boolean;
  applyMetadata: boolean;
}

export interface AiTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
}

export interface AiChartStats {
  totalNotes: number;
  totalJudgments: number;
  tapCount: number;
  specialCount: number;
  holdCount: number;
  slideCount: number;
  doubleCount: number;
  avgNps: number;
  peakNps: number;
  coverageStartMs: number;
  coverageEndMs: number;
}

export interface AiChartGenerationResult {
  notes: ChartNote[];
  suggestedLevel: number;
  suggestedDifficulty: string;
  suggestedBpm: number;
  suggestedOffsetMs: number;
  sections: SongSectionSegment[];
  stats: AiChartStats;
  engine?: AiEngineMode;
  modelId?: string;
  artisticConcept?: string;
  tokenUsage?: AiTokenUsage;
}
