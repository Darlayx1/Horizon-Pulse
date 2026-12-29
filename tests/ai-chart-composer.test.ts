import { describe, it, expect } from 'vitest';
import { extractDeepAudioFeatures } from '../src/audio/AudioAnalyzer';
import {
  composeAiChartFromFeatures,
  createAiConfigForDifficulty,
} from '../src/editor/AiChartComposer';
import { EditorStateStore } from '../src/editor/EditorStateStore';
import { computeTotalJudgments, type ChartData, type ChartNote } from '../src/types/chart';
import type { AiDifficulty } from '../src/types/editor';

/**
 * Synthesizes a realistic 48-second multi-section musical AudioBuffer mock at 22050Hz (120 BPM):
 * - 0..8s   (Intro):   soft quarter-note melody
 * - 8..16s  (Verse):   rhythmic kick + ascending/descending melody
 * - 16..24s (Buildup): rising glide sweeps + accelerating snare
 * - 24..32s (Chorus):  high-energy bass + melody + crashes + sustained chords
 * - 32..40s (Bridge):  sustained legato pads/vocals (long holds)
 * - 40..48s (Chorus2): energetic repeat climax
 */
function createSyntheticSongBuffer(durationSec = 48, bpm = 120): AudioBuffer {
  const sampleRate = 22050;
  const totalSamples = Math.floor(durationSec * sampleRate);
  const data = new Float32Array(totalSamples);
  const beatSec = 60 / bpm; // 0.5s
  const totalBeats = Math.floor(durationSec / beatSec);

  const addTone = (
    startSec: number,
    durSec: number,
    freqStart: number,
    freqEnd: number,
    amp: number,
    noiseAmt = 0
  ) => {
    const s0 = Math.max(0, Math.floor(startSec * sampleRate));
    const s1 = Math.min(totalSamples, Math.floor((startSec + durSec) * sampleRate));
    let phase = 0;
    let seed = (s0 + 137) % 2147483647;
    for (let i = s0; i < s1; i++) {
      const t = (i - s0) / Math.max(1, s1 - s0);
      const env = Math.min(1, t * 28) * Math.exp(-t * 2.4);
      const freq = freqStart + (freqEnd - freqStart) * t;
      phase += (2 * Math.PI * freq) / sampleRate;
      let val = Math.sin(phase) * 0.72 + Math.sin(phase * 2) * 0.28;
      if (noiseAmt > 0) {
        seed = (seed * 16807) % 2147483647;
        val += (((seed - 1) / 2147483646) * 2 - 1) * noiseAmt;
      }
      data[i] += val * amp * env;
    }
  };

  const scaleHz = [330, 392, 440, 523.25, 659.25, 784, 880, 1046.5];

  for (let b = 2; b < totalBeats - 2; b++) {
    const t = b * beatSec;
    const isChorus = (t >= 24 && t < 32) || t >= 40;
    const isBridge = t >= 32 && t < 40;
    const isBuildup = t >= 16 && t < 24;
    const isIntro = t < 8;

    const noteHz = scaleHz[(b * 3 + Math.floor(b / 4)) % scaleHz.length];

    if (isIntro) {
      if (b % 2 === 0) addTone(t, 0.35, noteHz, noteHz, 0.28);
    } else if (isBridge) {
      if (b % 4 === 0) {
        addTone(t, 1.4, noteHz, noteHz * 1.02, 0.42);
      } else if (b % 2 === 0) {
        addTone(t, 0.7, noteHz * 0.75, noteHz * 1.15, 0.34);
      }
    } else if (isBuildup) {
      // Kick + gliding synth sweeps
      addTone(t, 0.16, 110, 52, 0.55);
      if (b % 4 === 0) {
        addTone(t, 1.1, 420, 1320, 0.46, 0.08);
      } else {
        addTone(t, 0.2, noteHz, noteHz, 0.38);
        addTone(t + beatSec * 0.5, 0.16, noteHz * 1.12, noteHz * 1.12, 0.32);
      }
    } else if (isChorus) {
      // Full energy: kick + snare + bright melody + periodic crashes + 16th runs
      addTone(t, 0.18, 120, 48, 0.72);
      const crash = b % 8 === 0 ? 0.45 : 0.08;
      addTone(t, 0.32, noteHz * 1.25, noteHz * 1.25, 0.56, crash);
      addTone(t + beatSec * 0.5, 0.2, noteHz * 1.5, noteHz * 1.5, 0.46, 0.12);
      if (b % 4 === 3) {
        addTone(t + beatSec * 0.25, 0.12, 660, 660, 0.42);
        addTone(t + beatSec * 0.75, 0.12, 880, 880, 0.44);
      }
    } else {
      // Verse
      addTone(t, 0.18, 110, 55, 0.48);
      addTone(t, 0.28, noteHz, noteHz, 0.4);
      if (b % 2 === 1) {
        addTone(t + beatSec * 0.5, 0.2, noteHz * 1.18, noteHz * 1.18, 0.32);
      }
    }
  }

  return {
    duration: durationSec,
    sampleRate,
    length: totalSamples,
    numberOfChannels: 1,
    getChannelData: () => data,
  } as unknown as AudioBuffer;
}

function assertErgonomicInvariants(notes: ChartNote[], durationMs: number): void {
  expect(notes.length).toBeGreaterThan(0);

  let clusterCount = 1;
  const activeEnds: number[] = [];

  for (let i = 0; i < notes.length; i++) {
    const curr = notes[i];
    expect(curr.lane).toBeGreaterThanOrEqual(0);
    expect(curr.lane).toBeLessThanOrEqual(3);
    expect(curr.timeMs).toBeGreaterThanOrEqual(0);
    expect(curr.timeMs).toBeLessThan(durationMs);

    // Prune expired sustains
    for (let k = activeEnds.length - 1; k >= 0; k--) {
      if (activeEnds[k] + 30 <= curr.timeMs) activeEnds.splice(k, 1);
    }

    if (curr.type === 'hold') {
      expect(curr.endTimeMs).toBeDefined();
      expect(curr.endTimeMs!).toBeGreaterThan(curr.timeMs);
    } else if (curr.type === 'slide') {
      expect(curr.points).toBeDefined();
      expect(curr.points!.length).toBeGreaterThanOrEqual(2);
      expect(curr.points![0].timeMs).toBe(curr.timeMs);
      expect(curr.points![0].lane).toBe(curr.lane);
      expect(curr.points![curr.points!.length - 1].timeMs).toBe(curr.endTimeMs);
      for (let p = 1; p < curr.points!.length; p++) {
        expect(curr.points![p].timeMs).toBeGreaterThan(curr.points![p - 1].timeMs);
      }
    }

    if (i > 0) {
      const prev = notes[i - 1];
      expect(curr.timeMs).toBeGreaterThanOrEqual(prev.timeMs);
      if (Math.abs(curr.timeMs - prev.timeMs) <= 1.5) {
        expect(curr.lane).not.toBe(prev.lane);
        clusterCount++;
      } else {
        clusterCount = 1;
      }
      expect(clusterCount + activeEnds.length).toBeLessThanOrEqual(2);
    }

    if (curr.type === 'hold' || curr.type === 'slide') {
      activeEnds.push(curr.endTimeMs ?? curr.timeMs);
    }
  }
}

describe('Deep STFT AudioAnalyzer & AI Chart Architect', () => {
  const synthBuf = createSyntheticSongBuffer(48, 120);
  const features = extractDeepAudioFeatures(synthBuf);

  it('extracts multi-band spectral onsets, accurate BPM, and structural sections across the full track', () => {
    expect(features.durationMs).toBe(48000);
    expect(features.estimatedBpm).toBeGreaterThanOrEqual(115);
    expect(features.estimatedBpm).toBeLessThanOrEqual(125);
    expect(features.onsets.length).toBeGreaterThan(40);
    expect(features.sections.length).toBeGreaterThanOrEqual(4);
    expect(features.sections.some((s) => s.kind === 'chorus')).toBe(true);
  });

  it('generates full start-to-end artistic charts across all 5 difficulties with progressive density and strict ergonomics', () => {
    const diffs: AiDifficulty[] = ['easy', 'normal', 'hard', 'expert', 'master'];
    const noteCounts: number[] = [];
    const levels: number[] = [];

    for (const diff of diffs) {
      const res = composeAiChartFromFeatures(features, {
        bpm: 120,
        offsetMs: 0,
        config: createAiConfigForDifficulty(diff),
      });

      assertErgonomicInvariants(res.notes, features.durationMs);
      expect(res.stats.totalJudgments).toBe(computeTotalJudgments(res.notes));

      // Full-song coverage: starts near beginning (<= 6s) and continues near end (>= 40s)
      expect(res.stats.coverageStartMs).toBeLessThanOrEqual(6000);
      expect(res.stats.coverageEndMs).toBeGreaterThanOrEqual(40000);

      noteCounts.push(res.stats.totalNotes);
      levels.push(res.suggestedLevel);
    }

    // Strictly progressive challenge Easy < Normal < Hard < Expert < Master
    expect(noteCounts[0]).toBeLessThan(noteCounts[1]);
    expect(noteCounts[1]).toBeLessThan(noteCounts[2]);
    expect(noteCounts[2]).toBeLessThan(noteCounts[3]);
    expect(noteCounts[3]).toBeLessThanOrEqual(noteCounts[4]);

    expect(levels[0]).toBeLessThan(levels[1]);
    expect(levels[1]).toBeLessThan(levels[2]);
    expect(levels[2]).toBeLessThan(levels[3]);
    expect(levels[3]).toBeLessThanOrEqual(levels[4]);
  });

  it('honors AI configuration controls (note-type toggles, densityScale, styles, scope, and variation seed)', () => {
    // Disabling holds, slides, chords, and specials must produce strictly 0 of each
    const tapOnly = composeAiChartFromFeatures(features, {
      bpm: 120,
      offsetMs: 0,
      config: createAiConfigForDifficulty('hard', {
        holdIntensity: 'off',
        slideIntensity: 'off',
        chordIntensity: 'off',
        specialIntensity: 'off',
      }),
    });
    expect(tapOnly.stats.holdCount).toBe(0);
    expect(tapOnly.stats.slideCount).toBe(0);
    expect(tapOnly.stats.doubleCount).toBe(0);
    expect(tapOnly.stats.specialCount).toBe(0);
    expect(tapOnly.stats.tapCount).toBe(tapOnly.stats.totalNotes);

    // Density scaling 70% vs 130%
    const sparse = composeAiChartFromFeatures(features, {
      bpm: 120,
      offsetMs: 0,
      config: createAiConfigForDifficulty('hard', { densityScale: 0.7 }),
    });
    const dense = composeAiChartFromFeatures(features, {
      bpm: 120,
      offsetMs: 0,
      config: createAiConfigForDifficulty('hard', { densityScale: 1.3 }),
    });
    expect(dense.stats.totalNotes).toBeGreaterThan(sparse.stats.totalNotes);

    // Variation seed produces a distinct valid artistic lane choreography
    const varA = composeAiChartFromFeatures(features, {
      bpm: 120,
      offsetMs: 0,
      config: createAiConfigForDifficulty('expert', { style: 'dynamic', seed: 1 }),
    });
    const varB = composeAiChartFromFeatures(features, {
      bpm: 120,
      offsetMs: 0,
      config: createAiConfigForDifficulty('expert', { style: 'dynamic', seed: 7 }),
    });
    assertErgonomicInvariants(varA.notes, features.durationMs);
    assertErgonomicInvariants(varB.notes, features.durationMs);
    const laneSeqA = varA.notes.map((n) => n.lane).join(',');
    const laneSeqB = varB.notes.map((n) => n.lane).join(',');
    expect(laneSeqA).not.toBe(laneSeqB);

    // Scope 'from-playhead' preserves existing notes before playhead and fills from playhead to end
    const existingPrefix: ChartNote[] = [
      { id: 'manual-1', type: 'tap', lane: 0, timeMs: 1000 },
      { id: 'manual-2', type: 'tap', lane: 3, timeMs: 2000 },
    ];
    const partial = composeAiChartFromFeatures(features, {
      bpm: 120,
      offsetMs: 0,
      existingNotes: existingPrefix,
      playheadMs: 20000,
      config: createAiConfigForDifficulty('normal', { scope: 'from-playhead' }),
    });
    expect(partial.notes[0].id).toBe('manual-1');
    expect(partial.notes[1].id).toBe('manual-2');
    expect(partial.notes.filter((n) => n.timeMs >= 20000).length).toBeGreaterThan(20);
    assertErgonomicInvariants(partial.notes, features.durationMs);
  });

  it('commits AI generation atomically into EditorStateStore with single-step Undo/Redo', () => {
    const initialChart: ChartData = {
      id: 'ai-store-test',
      songId: 'ai-store-test',
      title: 'Test Track',
      artist: 'Tester',
      difficulty: 'Custom',
      level: 5,
      bpm: 120,
      offsetMs: 0,
      durationMs: 48000,
      biome: 'sakura-breeze',
      cover: '',
      totalJudgments: 1,
      notes: [{ id: 'orig-1', type: 'tap', lane: 1, timeMs: 1500 }],
    };

    const store = new EditorStateStore(initialChart);
    const res = composeAiChartFromFeatures(features, {
      bpm: 120,
      offsetMs: 0,
      config: createAiConfigForDifficulty('hard'),
    });

    store.applyAiGeneration({
      notes: res.notes,
      difficulty: res.suggestedDifficulty,
      level: res.suggestedLevel,
    });

    expect(store.getChart().notes.length).toBe(res.notes.length);
    expect(store.getChart().difficulty).toBe('Hard');
    expect(store.getChart().level).toBe(res.suggestedLevel);

    // Single Undo restores original chart completely (notes + metadata)
    expect(store.undo()).toBe(true);
    expect(store.getChart().notes.length).toBe(1);
    expect(store.getChart().notes[0].id).toBe('orig-1');
    expect(store.getChart().difficulty).toBe('Custom');
    expect(store.getChart().level).toBe(5);

    // Single Redo restores AI chart
    expect(store.redo()).toBe(true);
    expect(store.getChart().notes.length).toBe(res.notes.length);
  });
});
