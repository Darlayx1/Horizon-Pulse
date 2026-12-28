export type EditorTool = 'tap' | 'hold' | 'slide' | 'select' | 'erase';

export type SnapDivision = 1 | 2 | 3 | 4 | 6 | 8 | 12 | 16 | 0; // 0 = free

export type EditorTab = 'timing' | 'actions' | 'info';

export interface WaveformData {
  /** Normalized peak amplitudes [0..1], ~100 bins per second */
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
