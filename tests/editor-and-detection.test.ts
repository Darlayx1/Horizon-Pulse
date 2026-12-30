import { describe, it, expect } from 'vitest';
import { filterChartNotesForStart, JudgmentEngine } from '../src/gameplay/JudgmentEngine';
import { TouchInputController } from '../src/gameplay/TouchInputController';
import { EditorStateStore } from '../src/editor/EditorStateStore';
import {
  pxPerSecToZoomPct,
  RAIL_PAD_PX,
  scrubberTimeToY,
  scrubberYToTime,
  stepZoomPct,
  zoomPctToPxPerSec,
} from '../src/editor/TimelineCanvas';
import { computeTotalJudgments, type ChartData, type ChartNote } from '../src/types/chart';

function makeChart(notes: ChartNote[]): ChartData {
  return {
    id: 'test-detect',
    songId: 'test-detect',
    title: 'Detection QA',
    artist: 'QA',
    difficulty: 'Custom',
    level: 6,
    bpm: 120,
    offsetMs: 0,
    durationMs: 30000,
    biome: 'sakura-breeze',
    cover: '',
    totalJudgments: computeTotalJudgments(notes),
    notes,
  };
}

describe('Note & Hold Detection Bug Fixes', () => {
  it('deduplicates colliding note IDs so later Tap & Hold notes are never falsely missed', () => {
    const duplicateChart = makeChart([
      { id: 'ai-1', type: 'tap', lane: 0, timeMs: 1000 },
      { id: 'ai-2', type: 'hold', lane: 1, timeMs: 1500, endTimeMs: 2200 },
      // Colliding IDs later in the song (previously caused Map key collisions in visualStates!)
      { id: 'ai-1', type: 'tap', lane: 2, timeMs: 5000 },
      { id: 'ai-2', type: 'hold', lane: 3, timeMs: 6000, endTimeMs: 6800 },
    ]);

    const filtered = filterChartNotesForStart(duplicateChart.notes, 0);
    const uniqueIds = new Set(filtered.map((n) => n.id));
    expect(uniqueIds.size).toBe(4);

    const engine = new JudgmentEngine(duplicateChart, 0);

    // Hit first pair cleanly
    expect(engine.handlePointerDown(1, 0, 0, 1000)?.grade).toBe('PERFECT');
    expect(engine.handlePointerDown(2, 1, 1, 1500)?.grade).toBe('PERFECT');
    expect(engine.handlePointerUp(2, 2200)?.grade).toBe('PERFECT');

    // Advance past first pair, then hit second pair with formerly colliding IDs
    engine.update(3000);
    expect(engine.handlePointerDown(3, 2, 2, 5000)?.grade).toBe('PERFECT');
    expect(engine.handlePointerDown(4, 3, 3, 6000)?.grade).toBe('PERFECT');
    expect(engine.handlePointerUp(4, 6800)?.grade).toBe('PERFECT');

    const res = engine.buildResult();
    expect(res.counts.MISS).toBe(0);
    expect(res.fullCombo).toBe(true);
    expect(res.allPerfect).toBe(true);
  });

  it('prioritizes the earliest pending note on the same lane and supports seam forgiveness without loosening exact presses', () => {
    const chart = makeChart([
      { id: 'n1', type: 'tap', lane: 1, timeMs: 1000 },
      { id: 'n2', type: 'tap', lane: 1, timeMs: 1120 },
      { id: 'n3', type: 'hold', lane: 2, timeMs: 2000, endTimeMs: 2600 },
    ]);

    const engine = new JudgmentEngine(chart, 0);

    // At 1085ms: n1 is +85ms (GREAT), n2 is -35ms (closer in |delta|).
    // Engine MUST judge n1 first so n1 doesn't get skipped and auto-missed!
    const e1 = engine.handlePointerDown(1, 1, 1, 1085);
    expect(e1?.noteId).toBe('n1');
    expect(e1?.grade).toBe('GREAT');

    const e2 = engine.handlePointerDown(2, 1, 1, 1120);
    expect(e2?.noteId).toBe('n2');
    expect(e2?.grade).toBe('PERFECT');

    // Exact integer press on lane 1 (laneFloat=1.0) must NOT steal lane 2's hold
    expect(engine.handlePointerDown(3, 1, 1, 2000)).toBeNull();

    // Mobile thumb landing right on the L1|L2 border (lane=1, laneFloat=1.46) catches L2 hold cleanly
    const seamHold = engine.handlePointerDown(4, 1, 1.46, 2000);
    expect(seamHold?.noteId).toBe('n3');
    expect(seamHold?.phase).toBe('hold-start');
    expect(seamHold?.grade).toBe('PERFECT');
    expect(engine.handlePointerUp(4, 2600)?.grade).toBe('PERFECT');
  });

  it('keeps TouchInputController inner lane dividers locked 1:1 to 3D highway bounds in both normal and wide margins', () => {
    const mockTarget = {
      getBoundingClientRect: () => ({ left: 0, width: 1000, top: 0, height: 500, right: 1000, bottom: 500 }),
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLElement;

    const ctrl = new TouchInputController(
      mockTarget,
      {
        getHighwayBounds: () => ({ leftNorm: 0.2, rightNorm: 0.8 }), // span = 600px -> dividers at 350, 500, 650
        onDown() {},
        onMove() {},
        onUp() {},
        onLanePressVisual() {},
      },
      'wide'
    );
    ctrl.refreshLayout();

    // Inner dividers MUST stay at 350, 500, 650 even in wide mode!
    expect(ctrl.mapClientXToLane(345).lane).toBe(0);
    expect(ctrl.mapClientXToLane(355).lane).toBe(1);
    expect(ctrl.mapClientXToLane(495).lane).toBe(1);
    expect(ctrl.mapClientXToLane(505).lane).toBe(2);
    expect(ctrl.mapClientXToLane(645).lane).toBe(2);
    expect(ctrl.mapClientXToLane(655).lane).toBe(3);

    // Outer thumb margins capture outer lanes smoothly
    expect(ctrl.mapClientXToLane(100).lane).toBe(0);
    expect(ctrl.mapClientXToLane(900).lane).toBe(3);
  });
});

describe('EditorStateStore Anti-Overlap, Atomic Gesture Undo & Studio Actions', () => {
  it('prevents same-lane overlaps, cleans up legacy conflicts, and supports duplicate / lane shift / special toggle', () => {
    const store = new EditorStateStore(
      makeChart([
        { id: 'c1', type: 'hold', lane: 0, timeMs: 1000, endTimeMs: 1800 },
        // Legacy overlapping tap inside hold on same lane
        { id: 'c2', type: 'tap', lane: 0, timeMs: 1400 },
      ])
    );

    const conflicts = store.findConflictNoteIds();
    expect(conflicts.size).toBe(2);
    expect(store.cleanupOverlaps()).toBe(1);
    expect(store.findConflictNoteIds().size).toBe(0);

    // Adding a Tap inside an existing Hold clears the conflicting Hold cleanly
    store.addTapNote(0, 1400);
    expect(store.getChart().notes.length).toBe(1);
    expect(store.getChart().notes[0].type).toBe('tap');

    // Toggle Special Cyan flag
    expect(store.toggleSpecialSelected()).toBe(1);
    expect(store.getChart().notes[0].special).toBe(true);

    // Duplicate selection right after without overlapping
    expect(store.duplicateSelected(500)).toBe(1);
    expect(store.getChart().notes.length).toBe(2);
    expect(store.getChart().notes[1].timeMs).toBe(1900);

    // Shift selected lane right (+1)
    expect(store.shiftLanes(1)).toBe(1);
    expect(store.getChart().notes[1].lane).toBe(1);

    // Atomic gesture undo collapses a drag move into a single Undo step
    const beforeMs = store.getChart().notes[1].timeMs;
    const snap = new Map([[store.getChart().notes[1].id, { ...store.getChart().notes[1] }]]);
    store.beginGestureUndo();
    store.moveNotesFromSnapshots(snap, 250, 1);
    store.moveNotesFromSnapshots(snap, 500, 1);
    store.endGestureUndo(true);
    expect(store.getChart().notes[1].timeMs).toBe(beforeMs + 500);
    expect(store.undo()).toBe(true);
    expect(store.getChart().notes[1].timeMs).toBe(beforeMs);
  });
});

describe('Timeline Scrubber Rail 1:1 Alignment & Clean Zoom Ladder', () => {
  it('maps scrubber rail touch Y <-> timeMs identically across the full song duration', () => {
    const dur = 180_000;
    const height = 360;
    for (const frac of [0, 0.15, 0.25, 0.5, 0.75, 0.9, 1]) {
      const targetMs = Math.round(dur * frac);
      const y = scrubberTimeToY(targetMs, dur, height, RAIL_PAD_PX);
      const roundtrip = scrubberYToTime(y, dur, height, RAIL_PAD_PX);
      expect(Math.abs(roundtrip - targetMs)).toBeLessThanOrEqual(1);
    }
  });

  it('steps through clean round zoom percentages and always lands back on 100%', () => {
    expect(pxPerSecToZoomPct(zoomPctToPxPerSec(100))).toBe(100);
    const up = stepZoomPct(100, 1);
    expect(up).toBe(120);
    expect(stepZoomPct(up, -1)).toBe(100);
    const down = stepZoomPct(100, -1);
    expect(down).toBe(90);
    expect(stepZoomPct(down, 1)).toBe(100);
  });
});
