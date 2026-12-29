import { describe, it, expect } from 'vitest';
import { BUILTIN_SONG_BUNDLES } from '../src/data/builtin-songs';
import { BUILTIN_DIFFICULTIES, computeTotalJudgments } from '../src/types/chart';

describe('Built-in 8 Songs & 4-Difficulty Human-Artistry Charts Validation', () => {
  it('provides 8 unique built-in songs with the 3 new studio songs ordered Easy -> Hard -> Extreme at top', () => {
    expect(BUILTIN_SONG_BUNDLES.length).toBe(8);

    const [first, second, third] = BUILTIN_SONG_BUNDLES;
    expect(first.id).toBe('komorebi-promenade');
    expect(first.tierTag).toBe('EASY');
    expect(second.id).toBe('crimson-skyline');
    expect(second.tierTag).toBe('HARD');
    expect(third.id).toBe('celestial-requiem');
    expect(third.tierTag).toBe('EXTREME');

    // Verify progressive challenge across the 3 new flagship songs
    expect(first.bpm).toBeLessThan(second.bpm);
    expect(second.bpm).toBeLessThan(third.bpm);
    expect(first.charts.expert.level).toBeLessThan(second.charts.expert.level);
    expect(second.charts.expert.level).toBeLessThan(third.charts.expert.level);

    const biomes = new Set(BUILTIN_SONG_BUNDLES.map((s) => s.biome));
    expect(biomes.size).toBe(5);

    for (const song of BUILTIN_SONG_BUNDLES) {
      expect(song.durationMs).toBeGreaterThan(95_000);
      expect(song.bpm).toBeGreaterThanOrEqual(100);
    }
  });

  it('validates all 4 difficulties (Easy, Normal, Hard, Expert) for progression, variety, and ergonomics', () => {
    for (const song of BUILTIN_SONG_BUNDLES) {
      const levels: number[] = [];
      const judgments: number[] = [];

      for (const diff of BUILTIN_DIFFICULTIES) {
        const chart = song.charts[diff];
        expect(chart).toBeDefined();
        expect(chart.totalJudgments).toBe(computeTotalJudgments(chart.notes));
        levels.push(chart.level);
        judgments.push(chart.totalJudgments);

        const tapCount = chart.notes.filter((n) => n.type === 'tap').length;
        const holdCount = chart.notes.filter((n) => n.type === 'hold').length;
        const slideCount = chart.notes.filter((n) => n.type === 'slide').length;

        expect(tapCount).toBeGreaterThan(60);
        expect(holdCount).toBeGreaterThanOrEqual(6);
        expect(slideCount).toBeGreaterThanOrEqual(4);

        // Verify strict chronological ordering, valid lanes, and max 2 simultaneous notes (ergonomic mobile/DFJK)
        let simultaneousPairs = 0;
        let clusterCount = 1;
        for (let i = 0; i < chart.notes.length; i++) {
          const curr = chart.notes[i];
          expect(curr.lane).toBeGreaterThanOrEqual(0);
          expect(curr.lane).toBeLessThanOrEqual(3);

          if (i > 0) {
            const prev = chart.notes[i - 1];
            expect(curr.timeMs).toBeGreaterThanOrEqual(prev.timeMs);

            if (Math.abs(curr.timeMs - prev.timeMs) <= 1.5) {
              expect(curr.lane).not.toBe(prev.lane);
              clusterCount++;
              expect(clusterCount).toBeLessThanOrEqual(2);
              simultaneousPairs++;
            } else {
              clusterCount = 1;
            }
          }
        }

        if (diff !== 'easy') {
          expect(simultaneousPairs).toBeGreaterThan(4);
        }
      }

      // Strictly increasing difficulty levels and total judgments: Easy < Normal < Hard < Expert
      expect(levels[0]).toBeLessThan(levels[1]);
      expect(levels[1]).toBeLessThan(levels[2]);
      expect(levels[2]).toBeLessThan(levels[3]);

      expect(judgments[0]).toBeLessThan(judgments[1]);
      expect(judgments[1]).toBeLessThan(judgments[2]);
      expect(judgments[2]).toBeLessThanOrEqual(judgments[3]);
    }
  });
});
