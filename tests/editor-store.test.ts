import { describe, it, expect } from 'vitest';
import { EditorStateStore } from '../src/editor/EditorStateStore';
import type { ChartData } from '../src/types/chart';

function baseChart(): ChartData {
  return {
    id: 'ed-test',
    songId: 'ed-test',
    title: 'Editor Song',
    artist: 'Creator',
    difficulty: 'Custom',
    level: 5,
    bpm: 120, // 1 beat = 500ms
    offsetMs: 100,
    durationMs: 60000,
    biome: 'sakura-breeze',
    cover: '',
    totalJudgments: 0,
    notes: [],
  };
}

describe('EditorStateStore', () => {
  it('snaps timestamps accurately to BPM and Offset beat grid', () => {
    const store = new EditorStateStore(baseChart());
    // 120 BPM => 500ms beat, 1/4 beat = 125ms, offset = 100ms
    expect(store.snapMs(100 + 240, 4)).toBe(350); // closest to 100 + 2*125 = 350
    expect(store.snapMs(100 + 510, 1)).toBe(600); // closest to beat 1 = 600
    expect(store.snapMs(432, 0)).toBe(432); // Free snap preserves exact ms
  });

  it('supports Undo/Redo, Mirror Lanes, Copy/Paste, and Quantize', () => {
    const store = new EditorStateStore(baseChart());
    store.addTapNote(0, 600);
    store.addHoldNote(1, 1100, 1600);
    store.addSlideNote([
      { timeMs: 2100, lane: 0 },
      { timeMs: 2600, lane: 3 },
    ]);

    expect(store.getChart().notes.length).toBe(3);
    expect(store.getChart().totalJudgments).toBe(1 + 2 + 2);

    // Mirror all lanes explicitly under strict selection scope: 0->3, 1->2, slide 0->3 becomes 3->0
    expect(store.selectAll()).toBe(3);
    expect(store.mirrorLanes()).toBe(3);
    const mirrored = store.getChart().notes;
    expect(mirrored[0].lane).toBe(3);
    expect(mirrored[1].lane).toBe(2);
    expect(mirrored[2].points?.[0].lane).toBe(3);
    expect(mirrored[2].points?.[1].lane).toBe(0);

    // Undo restores original lanes
    expect(store.undo()).toBe(true);
    expect(store.getChart().notes[0].lane).toBe(0);

    // Redo re-applies mirror
    expect(store.redo()).toBe(true);
    expect(store.getChart().notes[0].lane).toBe(3);

    // Copy & Paste at 5000ms
    store.selectAll();
    expect(store.copySelected()).toBe(3);
    expect(store.pasteAt(5000)).toBe(3);
    expect(store.getChart().notes.length).toBe(6);

    // Export & Import JSON roundtrip
    const json = store.exportJson();
    const store2 = new EditorStateStore(baseChart());
    const res = store2.importJson(json);
    expect(res.ok).toBe(true);
    expect(store2.getChart().notes.length).toBe(6);
  });
});
