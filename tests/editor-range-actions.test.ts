import { describe, it, expect } from 'vitest';
import { EditorStateStore } from '../src/editor/EditorStateStore';
import type { ChartData, ChartNote } from '../src/types/chart';

function makeChart(notes: ChartNote[], durationMs = 24_000): ChartData {
  return {
    id: 'range-test',
    songId: 'range-test',
    title: 'Range QA Song',
    artist: 'Studio QA',
    difficulty: 'Custom',
    level: 7,
    bpm: 120, // 1 beat = 500ms, 1 bar = 2000ms
    offsetMs: 0,
    durationMs,
    biome: 'sakura-breeze',
    cover: '',
    totalJudgments: 0,
    notes,
  };
}

describe('EditorStateStore — Range A–B, Practical Selectors, Cut/Copy/Paste & Strict Scope', () => {
  it('uses half-open interval [A, B) so downbeat of the next bar is not duplicated, while keeping final note at song end', () => {
    const store = new EditorStateStore(
      makeChart(
        [
          { id: 'n1', type: 'tap', lane: 0, timeMs: 2000 }, // Bar 2.1 (included in [2000, 4000))
          { id: 'n2', type: 'tap', lane: 1, timeMs: 3500 }, // Bar 2.4 (included)
          { id: 'n3', type: 'tap', lane: 2, timeMs: 4000 }, // Bar 3.1 (excluded!)
          { id: 'n4', type: 'tap', lane: 3, timeMs: 8000 }, // Exact end of song (included when end == dur)
        ],
        8000
      )
    );

    const count = store.setRange(2000, 4000);
    expect(count).toBe(2);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['n1', 'n2']);
    expect(store.formatBarBeat(2000)).toBe('B02.1');
    expect(store.formatBarBeat(4000)).toBe('B03.1');

    // Range ending exactly at song duration includes the final note
    const tailCount = store.setRange(4000, 8000);
    expect(tailCount).toBe(2);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['n3', 'n4']);
  });

  it('supports lane and note-type filtering on ranges and active selections', () => {
    const store = new EditorStateStore(
      makeChart([
        { id: 't0', type: 'tap', lane: 0, timeMs: 2000 },
        { id: 'h1', type: 'hold', lane: 1, timeMs: 2500, endTimeMs: 3000 },
        {
          id: 's2',
          type: 'slide',
          lane: 2,
          timeMs: 3200,
          endTimeMs: 3700,
          points: [
            { timeMs: 3200, lane: 2 },
            { timeMs: 3700, lane: 3 },
          ],
        },
        { id: 't3', type: 'tap', lane: 3, timeMs: 3800 },
      ])
    );

    // Select Bar 2 (2000..4000) filtered to outer lanes L1 & L4
    const outer = store.setRange(2000, 4000, { lanes: [0, 3], noteType: 'all' });
    expect(outer).toBe(2);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['t0', 't3']);

    // Re-filter active range to Hold only across all lanes
    const holdsOnly = store.filterSelection({ noteType: 'hold' });
    expect(holdsOnly).toBe(1);
    expect(Array.from(store.getSelectedIds())).toEqual(['h1']);

    // Verify range still persists for slides
    const slidesOnly = store.filterSelection({ noteType: 'slide' });
    expect(slidesOnly).toBe(1);
    expect(Array.from(store.getSelectedIds())).toEqual(['s2']);
  });

  it('supports practical selectors: Bar Ini, Layar Ini, Awal->PH, PH->Akhir, Marquee Box, Invert, Semua', () => {
    const store = new EditorStateStore(
      makeChart([
        { id: 'b1', type: 'tap', lane: 0, timeMs: 500 },
        { id: 'b2a', type: 'tap', lane: 1, timeMs: 2000 },
        { id: 'b2b', type: 'tap', lane: 2, timeMs: 3500 },
        { id: 'b3', type: 'tap', lane: 3, timeMs: 4500 },
        { id: 'b4', type: 'tap', lane: 0, timeMs: 6500 },
      ])
    );

    // Bar Ini (playhead 2750ms is inside Bar 2: 2000..4000)
    expect(store.selectCurrentBar(2750)).toBe(2);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['b2a', 'b2b']);

    // Invert selection
    expect(store.invertSelection()).toBe(3);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['b1', 'b3', 'b4']);

    // Awal -> Playhead (0..4000)
    expect(store.selectFromPlayhead(4000, 'from-start')).toBe(3);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['b1', 'b2a', 'b2b']);

    // Playhead -> Akhir (4000..24000)
    expect(store.selectFromPlayhead(4000, 'to-end')).toBe(2);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['b3', 'b4']);

    // Layar Ini (visible window 1800..4800)
    expect(store.selectVisibleWindow(1800, 4800)).toBe(3);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['b2a', 'b2b', 'b3']);

    // Marquee Box selection (non-additive then additive)
    expect(store.selectInBox(1900, 3600, 1, 1, false)).toBe(1);
    expect(Array.from(store.getSelectedIds())).toEqual(['b2a']);
    expect(store.selectInBox(4000, 5000, 3, 3, true)).toBe(2);
    expect(Array.from(store.getSelectedIds()).sort()).toEqual(['b2a', 'b3']);

    // Semua
    expect(store.selectAll()).toBe(5);
    expect(store.getSelectionSummary().isAll).toBe(true);
  });

  it('supports Cut (atomic Undo) and range-anchored Copy/Paste preserving leading rests', () => {
    const store = new EditorStateStore(
      makeChart([
        // Bar 2 (2000..4000) has a 500ms rest before the first note at 2500ms!
        { id: 'r1', type: 'tap', lane: 0, timeMs: 2500 },
        { id: 'r2', type: 'tap', lane: 2, timeMs: 3500 },
        { id: 'keep', type: 'tap', lane: 1, timeMs: 9000 },
      ])
    );

    store.setRange(2000, 4000);
    expect(store.cutSelected()).toBe(2);
    expect(store.getChart().notes.map((n) => n.id)).toEqual(['keep']);
    expect(store.getRange()).toBeNull();

    const clip = store.getClipboard();
    expect(clip?.sourceKind).toBe('cut');
    expect(clip?.anchorMs).toBe(2000);
    expect(clip?.spanMs).toBe(2000);

    // Paste at Bar 5 (8000ms) -> 500ms leading rest MUST place notes at 8500ms and 9500ms
    expect(store.pasteAt(8000, { mode: 'safe-merge' })).toBe(2);
    const times = store
      .getChart()
      .notes.filter((n) => n.id !== 'keep')
      .map((n) => n.timeMs)
      .sort((a, b) => a - b);
    expect(times).toEqual([8500, 9500]);
    // Existing safe note on lane 1 at 9000ms MUST be preserved in safe-merge!
    expect(store.getChart().notes.some((n) => n.id === 'keep')).toBe(true);
    // Active range moves cleanly to pasted span [8000..10000]
    expect(store.getRange()).toEqual({ startMs: 8000, endMs: 10000, lanes: undefined });

    // Undo paste, then Undo cut -> restores original 2 notes atomically
    expect(store.undo()).toBe(true);
    expect(store.getChart().notes.length).toBe(1);
    expect(store.undo()).toBe(true);
    expect(store.getChart().notes.length).toBe(3);
  });

  it('distinguishes safe-merge vs overwrite-range when pasting over occupied bars', () => {
    const store = new EditorStateStore(
      makeChart([
        // Source in Bar 2 (2000..4000): lane 0 at 2500ms
        { id: 'src', type: 'tap', lane: 0, timeMs: 2500 },
        // Destination Bar 4 (6000..8000): conflict on lane 0 @ 6500, safe on lane 3 @ 6500, lane 2 @ 7000
        { id: 'dst-conflict', type: 'tap', lane: 0, timeMs: 6500 },
        { id: 'dst-safe-l3', type: 'tap', lane: 3, timeMs: 6500 },
        { id: 'dst-safe-l2', type: 'tap', lane: 2, timeMs: 7000 },
      ])
    );

    store.setRange(2000, 4000);
    store.copySelected();

    // 1. Safe Merge removes only dst-conflict on lane 0
    expect(store.pasteAt(6000, { mode: 'safe-merge' })).toBe(1);
    const idsAfterMerge = store.getChart().notes.map((n) => n.id);
    expect(idsAfterMerge).not.toContain('dst-conflict');
    expect(idsAfterMerge).toContain('dst-safe-l3');
    expect(idsAfterMerge).toContain('dst-safe-l2');

    // Undo back to clean destination
    expect(store.undo()).toBe(true);

    // 2. Overwrite Range clears everything in [6000..8000) before pasting
    expect(store.pasteAt(6000, { mode: 'overwrite-range' })).toBe(1);
    const idsAfterOverwrite = store.getChart().notes.map((n) => n.id);
    expect(idsAfterOverwrite).not.toContain('dst-conflict');
    expect(idsAfterOverwrite).not.toContain('dst-safe-l3');
    expect(idsAfterOverwrite).not.toContain('dst-safe-l2');
    expect(idsAfterOverwrite).toContain('src');
  });

  it('duplicates active range aligned strictly to musical bar boundaries without drift', () => {
    const store = new EditorStateStore(
      makeChart([
        { id: 'd1', type: 'tap', lane: 0, timeMs: 4250 }, // 250ms into Bar 3 (4000..6000)
        { id: 'd2', type: 'tap', lane: 3, timeMs: 5500 },
      ])
    );

    store.setRange(4000, 6000);
    expect(store.duplicateSelected()).toBe(2);
    // Moves range to [6000..8000] and shifts notes by exactly +2000ms
    expect(store.getRange()).toEqual({ startMs: 6000, endMs: 8000, lanes: undefined });
    const dupTimes = store
      .getSelectedNotes()
      .map((n) => n.timeMs)
      .sort((a, b) => a - b);
    expect(dupTimes).toEqual([6250, 7500]);
  });

  it('does not silently mutate the chart or pollute Undo stack when nothing is selected (Strict Scope)', () => {
    const store = new EditorStateStore(
      makeChart([
        { id: 's1', type: 'tap', lane: 0, timeMs: 1030 },
        { id: 's2', type: 'tap', lane: 2, timeMs: 2510 },
      ])
    );

    store.clearSelection();
    expect(store.mirrorLanes()).toBe(0);
    expect(store.shiftLanes(1)).toBe(0);
    expect(store.quantize(4)).toBe(0);
    expect(store.shiftTime(500)).toBe(0);
    expect(store.removeSelected()).toBe(0);
    expect(store.canUndo()).toBe(false);
    expect(store.getChart().notes[0].lane).toBe(0);
    expect(store.getChart().notes[0].timeMs).toBe(1030);
  });

  it('skips pasted notes that fall past chart duration instead of piling them at the end', () => {
    const store = new EditorStateStore(
      makeChart(
        [
          { id: 'p1', type: 'tap', lane: 0, timeMs: 1000 },
          { id: 'p2', type: 'tap', lane: 1, timeMs: 3000 },
        ],
        5000
      )
    );
    store.setRange(0, 4000);
    store.copySelected();

    // Paste at 3000ms -> p1 lands at 4000ms (ok), p2 would be 6000ms > 5000ms (skipped!)
    expect(store.pasteAt(3000)).toBe(1);
    expect(store.getSelectedNotes()[0].timeMs).toBe(4000);
  });
});
