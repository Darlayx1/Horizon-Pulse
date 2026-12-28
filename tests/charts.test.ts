import { describe, it, expect } from 'vitest';
import { BUILTIN_SONG_BUNDLES } from '../src/data/builtin-songs';
import { computeTotalJudgments } from '../src/types/chart';

describe('Built-in 5 Songs & Synchronized Charts Validation', () => {
  it('provides exactly 5 unique built-in songs with distinct biomes and full length', () => {
    expect(BUILTIN_SONG_BUNDLES.length).toBe(5);
    const biomes = new Set(BUILTIN_SONG_BUNDLES.map((s) => s.biome));
    expect(biomes.size).toBe(5);

    for (const song of BUILTIN_SONG_BUNDLES) {
      expect(song.durationMs).toBeGreaterThan(95_000);
      expect(song.bpm).toBeGreaterThanOrEqual(100);
    }
  });

  it('validates Normal and Hard charts for note variety, simultaneous pairs, and judgment totals', () => {
    for (const song of BUILTIN_SONG_BUNDLES) {
      for (const diff of ['normal', 'hard'] as const) {
        const chart = song.charts[diff];
        expect(chart.notes.length).toBeGreaterThan(150);
        expect(chart.totalJudgments).toBe(computeTotalJudgments(chart.notes));

        const tapCount = chart.notes.filter((n) => n.type === 'tap').length;
        const holdCount = chart.notes.filter((n) => n.type === 'hold').length;
        const slideCount = chart.notes.filter((n) => n.type === 'slide').length;
        expect(tapCount).toBeGreaterThan(100);
        expect(holdCount).toBeGreaterThan(10);
        expect(slideCount).toBeGreaterThan(10);

        // Verify simultaneous pairs exist for horizontal connector bars
        let simultaneousPairs = 0;
        for (let i = 1; i < chart.notes.length; i++) {
          const prev = chart.notes[i - 1];
          const curr = chart.notes[i];
          expect(curr.timeMs).toBeGreaterThanOrEqual(prev.timeMs);
          expect(curr.lane).toBeGreaterThanOrEqual(0);
          expect(curr.lane).toBeLessThanOrEqual(3);
          if (Math.abs(curr.timeMs - prev.timeMs) <= 1.5 && curr.lane !== prev.lane) {
            simultaneousPairs++;
          }
        }
        expect(simultaneousPairs).toBeGreaterThan(5);
      }
    }
  });
});
