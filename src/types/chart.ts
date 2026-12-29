export type NoteType = 'tap' | 'hold' | 'slide';

export type NoteVisualKind = 'tap' | 'special' | 'hold' | 'slide';

export type RankGrade = 'S+' | 'S' | 'A+' | 'A' | 'B' | 'C' | 'D';

export type LaneIndex = 0 | 1 | 2 | 3;

export type BiomeId =
  | 'sunlit-morning'
  | 'sakura-breeze'
  | 'amber-sunset'
  | 'alpine-autumn'
  | 'starlight-twilight';

export interface SlidePoint {
  timeMs: number;
  lane: LaneIndex;
}

export interface ChartNote {
  id: string;
  type: NoteType;
  lane: LaneIndex;
  timeMs: number;
  /** End time in ms (required for 'hold' and 'slide') */
  endTimeMs?: number;
  /** Ordered control points for 'slide' notes (minimum 2 points: start -> end) */
  points?: SlidePoint[];
  /** Optional explicit flag for Flick/Special cyan arrow note styling */
  special?: boolean;
}

export interface ChartData {
  id: string;
  songId: string;
  title: string;
  artist: string;
  difficulty: string;
  level: number;
  bpm: number;
  offsetMs: number;
  durationMs: number;
  biome: BiomeId;
  cover: string;
  audioUrl?: string;
  totalJudgments: number;
  notes: ChartNote[];
}

export type BuiltinDifficultyKey = 'easy' | 'normal' | 'hard' | 'expert';
export type DifficultySelection = BuiltinDifficultyKey | 'custom';

export const BUILTIN_DIFFICULTIES: readonly BuiltinDifficultyKey[] = [
  'easy',
  'normal',
  'hard',
  'expert',
] as const;

export interface BuiltinSongBundle {
  id: string;
  title: string;
  artist: string;
  genre: string;
  /** Optional difficulty tier highlight badge (e.g. 'EASY', 'HARD', 'EXTREME') */
  tierTag?: 'EASY' | 'HARD' | 'EXTREME';
  bpm: number;
  offsetMs: number;
  durationMs: number;
  biome: BiomeId;
  cover: string;
  audioUrl: string;
  previewStartMs: number;
  charts: {
    easy: ChartData;
    normal: ChartData;
    hard: ChartData;
    expert: ChartData;
  };
}

export interface CustomSongRecord {
  id: string;
  title: string;
  artist: string;
  genre: string;
  bpm: number;
  offsetMs: number;
  durationMs: number;
  biome: BiomeId;
  coverDataUrl?: string;
  audioBlob: Blob;
  audioFileName: string;
  createdAt: number;
  updatedAt: number;
  chart: ChartData;
}

export interface SongListItem {
  id: string;
  title: string;
  artist: string;
  genre: string;
  tierTag?: 'EASY' | 'HARD' | 'EXTREME';
  bpm: number;
  durationMs: number;
  biome: BiomeId;
  cover: string;
  isCustom: boolean;
  previewStartMs: number;
  charts: {
    easy?: ChartData;
    normal?: ChartData;
    hard?: ChartData;
    expert?: ChartData;
    custom?: ChartData;
  };
  audioUrl?: string;
  customRecord?: CustomSongRecord;
}

export interface ScoreRecord {
  chartId: string;
  bestScore: number;
  bestAccuracy: number;
  bestMaxCombo: number;
  bestProgressPct: number;
  grade: RankGrade;
  fullCombo: boolean;
  allPerfect: boolean;
  updatedAt: number;
}

/**
 * Helper to compute total judgable events in a chart:
 * - tap = 1
 * - hold = 2 (head press + exact end release)
 * - slide = points.length (start + intermediate checkpoints + end)
 */
export function computeTotalJudgments(notes: ChartNote[]): number {
  let total = 0;
  for (const n of notes) {
    if (n.type === 'tap') total += 1;
    else if (n.type === 'hold') total += 2;
    else if (n.type === 'slide') total += Math.max(2, n.points?.length ?? 2);
  }
  return total;
}

/**
 * Returns the set of note IDs participating in simultaneous multi-lane chords (|tA - tB| <= 1.5ms).
 */
export function findSimultaneousNoteIds(notes: ChartNote[]): Set<string> {
  const simIds = new Set<string>();
  const sorted = [...notes].sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
  let i = 0;
  while (i < sorted.length) {
    let j = i + 1;
    while (j < sorted.length && Math.abs(sorted[j].timeMs - sorted[i].timeMs) <= 1.5) {
      j++;
    }
    if (j - i >= 2) {
      let minL = 4;
      let maxL = -1;
      for (let k = i; k < j; k++) {
        if (sorted[k].lane < minL) minL = sorted[k].lane;
        if (sorted[k].lane > maxL) maxL = sorted[k].lane;
      }
      if (maxL > minL) {
        for (let k = i; k < j; k++) simIds.add(sorted[k].id);
      }
    }
    i = j;
  }
  return simIds;
}

/**
 * Deterministically resolves a note's high-contrast 3D visual style:
 * - 'tap': Golden beveled 3D prism
 * - 'special': Cyan neon beveled prism with upward directional chevron arrows
 * - 'hold': Golden beveled head + luminous gold translucent ribbon
 * - 'slide': Pink-magenta neon curved ribbon + luminous guide orb
 */
export function resolveNoteVisualKind(
  note: ChartNote,
  isSimultaneous: boolean,
  ordinalIndex: number
): NoteVisualKind {
  if (note.type === 'hold') return 'hold';
  if (note.type === 'slide') return 'slide';
  if (note.special === true) return 'special';
  if (note.special === false) return 'tap';
  if ((note.lane === 0 || note.lane === 3) && (isSimultaneous || ordinalIndex % 4 === 0)) {
    return 'special';
  }
  return 'tap';
}
