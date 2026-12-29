import { describe, it, expect } from 'vitest';
import { computeRankGrade, JudgmentEngine } from '../src/gameplay/JudgmentEngine';
import { mapProgressToVisualPct } from '../src/ui/GameplayHUD';
import { computeTotalJudgments, type ChartData } from '../src/types/chart';

function makeTestChart(notes: ChartData['notes']): ChartData {
  return {
    id: 'test-chart',
    songId: 'test',
    title: 'Test Track',
    artist: 'Test',
    difficulty: 'Normal',
    level: 5,
    bpm: 120,
    offsetMs: 0,
    durationMs: 10000,
    biome: 'sunlit-morning',
    cover: '',
    totalJudgments: computeTotalJudgments(notes),
    notes,
  };
}

describe('JudgmentEngine', () => {
  it('evaluates Tap PERFECT, GREAT, BAD (combo break), and MISS accurately', () => {
    const chart = makeTestChart([
      { id: 't1', type: 'tap', lane: 0, timeMs: 1000 },
      { id: 't2', type: 'tap', lane: 1, timeMs: 2000 },
      { id: 't3', type: 'tap', lane: 2, timeMs: 3000 },
      { id: 't4', type: 'tap', lane: 3, timeMs: 4000 },
    ]);

    const engine = new JudgmentEngine(chart);

    const e1 = engine.handlePointerDown(1, 0, 0, 1020); // +20ms -> PERFECT
    expect(e1?.grade).toBe('PERFECT');
    expect(e1?.combo).toBe(1);

    const e2 = engine.handlePointerDown(2, 1, 1, 2075); // +75ms -> GREAT (continues combo!)
    expect(e2?.grade).toBe('GREAT');
    expect(e2?.combo).toBe(2);

    const e3 = engine.handlePointerDown(3, 2, 2, 3120); // +120ms -> BAD (resets combo!)
    expect(e3?.grade).toBe('BAD');
    expect(e3?.combo).toBe(0);

    // Let t4 pass beyond +140ms -> auto MISS
    const missed = engine.update(4200);
    expect(missed.length).toBe(1);
    expect(missed[0].grade).toBe('MISS');
    expect(missed[0].combo).toBe(0);

    const stats = engine.getStats();
    expect(stats.maxCombo).toBe(2);
    expect(stats.comboProgressPct).toBeCloseTo(50, 1);
  });

  it('requires exact release at Hold end to earn combo again', () => {
    const chart = makeTestChart([
      { id: 'h1', type: 'hold', lane: 1, timeMs: 1000, endTimeMs: 2000 },
      { id: 'h2', type: 'hold', lane: 2, timeMs: 3000, endTimeMs: 4000 },
      { id: 'h3', type: 'hold', lane: 0, timeMs: 5000, endTimeMs: 6000 },
    ]);

    const engine = new JudgmentEngine(chart);

    // Hold 1: Press PERFECT at 1000, release PERFECT at 2010 -> combo becomes 2!
    const h1Start = engine.handlePointerDown(10, 1, 1, 1005);
    expect(h1Start?.grade).toBe('PERFECT');
    expect(h1Start?.combo).toBe(1);

    const h1End = engine.handlePointerUp(10, 2010);
    expect(h1End?.grade).toBe('PERFECT');
    expect(h1End?.phase).toBe('hold-release');
    expect(h1End?.combo).toBe(2);

    // Hold 2: Press GREAT, release way too early (3400ms vs 4000ms) -> MISS & combo reset!
    const h2Start = engine.handlePointerDown(11, 2, 2, 3060);
    expect(h2Start?.grade).toBe('GREAT');
    expect(h2Start?.combo).toBe(3);

    const h2Early = engine.handlePointerUp(11, 3400);
    expect(h2Early?.grade).toBe('MISS');
    expect(h2Early?.combo).toBe(0);

    // Hold 3: Press PERFECT, never release (held past 6000 + 155ms) -> automatic MISS!
    const h3Start = engine.handlePointerDown(12, 0, 0, 5000);
    expect(h3Start?.combo).toBe(1);
    const overdue = engine.update(6200);
    expect(overdue.some((e) => e.phase === 'hold-release' && e.grade === 'MISS')).toBe(true);
    expect(engine.getStats().combo).toBe(0);
  });

  it('tracks curved multi-point Slide across lanes and reaches 100% Combo Progress on Full Combo', () => {
    const chart = makeTestChart([
      {
        id: 's1',
        type: 'slide',
        lane: 0,
        timeMs: 1000,
        endTimeMs: 2000,
        points: [
          { timeMs: 1000, lane: 0 },
          { timeMs: 1500, lane: 2 },
          { timeMs: 2000, lane: 3 },
        ],
      },
      { id: 't1', type: 'tap', lane: 1, timeMs: 2500 },
    ]);

    const engine = new JudgmentEngine(chart);
    // Start slide on lane 0
    const sStart = engine.handlePointerDown(20, 0, 0, 1000);
    expect(sStart?.grade).toBe('PERFECT');
    expect(sStart?.combo).toBe(1);

    // Glide smoothly to lane 2 by midpoint
    engine.handlePointerMove(20, 1.0, 1250);
    engine.update(1250);
    engine.handlePointerMove(20, 2.0, 1500);
    const midEv = engine.update(1505);
    expect(midEv.some((e) => e.phase === 'slide-checkpoint' && e.grade === 'PERFECT')).toBe(true);

    // Glide smoothly to lane 3 at end
    engine.handlePointerMove(20, 3.0, 2000);
    const endEv = engine.update(2005);
    expect(endEv.some((e) => e.phase === 'slide-end' && e.grade === 'PERFECT')).toBe(true);

    // Final tap
    engine.handlePointerDown(21, 1, 1, 2500);

    const res = engine.buildResult();
    expect(res.combo).toBe(4);
    expect(res.maxCombo).toBe(4);
    expect(res.comboProgressPct).toBe(100);
    expect(res.fullCombo).toBe(true);
    expect(res.allPerfect).toBe(true);
    expect(res.grade).toBe('S+');
    expect(res.gameProgressPct).toBeCloseTo(100, 1);
  });

  it('computes Rank thresholds including A+, cumulative gameProgressPct, and noteVisualKind', () => {
    expect(computeRankGrade(99, true, true)).toBe('S+');
    expect(computeRankGrade(95.5, false, false)).toBe('S');
    expect(computeRankGrade(91.2, false, false)).toBe('A+');
    expect(computeRankGrade(84.0, false, false)).toBe('A');
    expect(computeRankGrade(72.0, false, false)).toBe('B');
    expect(computeRankGrade(56.0, false, false)).toBe('C');
    expect(computeRankGrade(40.0, false, false)).toBe('D');

    // Piecewise-linear bar positions line up with Rank tick dividers
    expect(mapProgressToVisualPct(0)).toBe(0);
    expect(mapProgressToVisualPct(55)).toBeCloseTo(30, 1);
    expect(mapProgressToVisualPct(70)).toBeCloseTo(48, 1);
    expect(mapProgressToVisualPct(82)).toBeCloseTo(66, 1);
    expect(mapProgressToVisualPct(90)).toBeCloseTo(82, 1);
    expect(mapProgressToVisualPct(95)).toBeCloseTo(95, 1);
    expect(mapProgressToVisualPct(100)).toBeCloseTo(100, 1);

    // Simultaneous outer-lane tap note resolves as 'special', inner tap as 'tap'
    const chart = makeTestChart([
      { id: 'c1', type: 'tap', lane: 0, timeMs: 1000 },
      { id: 'c2', type: 'tap', lane: 2, timeMs: 1000 },
      { id: 't3', type: 'tap', lane: 1, timeMs: 2000 },
      { id: 'h4', type: 'hold', lane: 3, timeMs: 3000, endTimeMs: 3500 },
    ]);
    const engine = new JudgmentEngine(chart);
    const e1 = engine.handlePointerDown(1, 0, 0, 1000);
    const e2 = engine.handlePointerDown(2, 2, 2, 1000);
    expect(e1?.noteVisualKind).toBe('special');
    expect(e2?.noteVisualKind).toBe('tap');

    // 2 of 5 total judgments PERFECT -> 40% cumulative gameProgressPct
    expect(engine.getStats().gameProgressPct).toBeCloseTo(40, 1);
  });
});
