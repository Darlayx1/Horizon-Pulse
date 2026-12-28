export type NoteType = 'tap' | 'hold' | 'slide';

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

export interface BuiltinSongBundle {
  id: string;
  title: string;
  artist: string;
  genre: string;
  bpm: number;
  offsetMs: number;
  durationMs: number;
  biome: BiomeId;
  cover: string;
  audioUrl: string;
  previewStartMs: number;
  charts: {
    normal: ChartData;
    hard: ChartData;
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
  bpm: number;
  durationMs: number;
  biome: BiomeId;
  cover: string;
  isCustom: boolean;
  previewStartMs: number;
  charts: {
    normal?: ChartData;
    hard?: ChartData;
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
  grade: 'S+' | 'S' | 'A' | 'B' | 'C' | 'D';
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
