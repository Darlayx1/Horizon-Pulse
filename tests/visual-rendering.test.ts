import { describe, it, expect } from 'vitest';
import { computeEffectivePixelRatio } from '../src/engine3d/HorizonScene';
import { LANE_WIDTH, PERFECT_LINE_Z } from '../src/engine3d/HighwayTrack';
import {
  computeHoldRenderBounds,
  computeSlideRenderState,
  NOTE_DIMENSIONS,
} from '../src/engine3d/NoteRenderer3D';
import { detectDefaultQuality } from '../src/storage/settings';

describe('computeEffectivePixelRatio (High-Res DPR Scaling)', () => {
  it('delivers crisp Retina resolution on landscape mobile screens across presets', () => {
    // Typical modern mobile landscape (844x390 CSS px, 3x physical DPR)
    expect(computeEffectivePixelRatio('high', 844, 390, 3.0)).toBeCloseTo(3.0, 2);
    expect(computeEffectivePixelRatio('balanced', 844, 390, 3.0)).toBeCloseTo(2.25, 2);
    expect(computeEffectivePixelRatio('battery', 844, 390, 3.0)).toBeCloseTo(1.5, 2);
  });

  it('caps physical pixel count safely on large desktop 4K displays while staying >= 1.0', () => {
    const highDpr = computeEffectivePixelRatio('high', 1920, 1080, 2.0);
    const balDpr = computeEffectivePixelRatio('balanced', 1920, 1080, 2.0);
    const batDpr = computeEffectivePixelRatio('battery', 1920, 1080, 2.0);

    expect(highDpr).toBeGreaterThan(balDpr);
    expect(balDpr).toBeGreaterThanOrEqual(batDpr);
    expect(batDpr).toBeGreaterThanOrEqual(1.0);
    expect(1920 * 1080 * highDpr * highDpr).toBeLessThanOrEqual(4_250_000);
  });

  it('never exceeds the actual device DPR on 1x monitors', () => {
    expect(computeEffectivePixelRatio('high', 1280, 720, 1.0)).toBe(1.0);
    expect(computeEffectivePixelRatio('balanced', 1280, 720, 1.0)).toBe(1.0);
  });
});

describe('NOTE_DIMENSIONS (Wider & Thicker Note Proportions)', () => {
  it('makes notes substantially wider and thicker while preserving clear inter-lane separation', () => {
    expect(NOTE_DIMENSIONS.width).toBeGreaterThanOrEqual(1.52);
    expect(NOTE_DIMENSIONS.width).toBeLessThan(LANE_WIDTH - 0.08);
    expect(NOTE_DIMENSIONS.depth).toBeGreaterThanOrEqual(0.84);
    expect(NOTE_DIMENSIONS.height).toBeGreaterThanOrEqual(0.2);
    expect(NOTE_DIMENSIONS.holdRibbonWidth).toBeGreaterThanOrEqual(1.28);
    expect(NOTE_DIMENSIONS.slideRibbonHalfWidth * 2).toBeGreaterThanOrEqual(1.34);
  });
});

describe('Pink Slide & Golden Hold Ribbon Clipping (Zero Overshoot)', () => {
  it('clips active pink Slide ribbon strictly at PERFECT_LINE_Z and hides ribbon once tail passes judgment line', () => {
    // Mid-slide: head passed far past judgment line (+18), tail still approaching (-12)
    const activeMid = computeSlideRenderState(18, -12, 'active', 2.2);
    expect(activeMid.clipZ).toBe(PERFECT_LINE_Z);
    expect(activeMid.ribbonVisible).toBe(true);
    expect(activeMid.headVisible).toBe(false);
    expect(activeMid.tailVisible).toBe(true);
    expect(activeMid.guideOrbVisible).toBe(true);

    // End of active slide: tail reached/crossed judgment line (+0.02) -> ribbon MUST hide so zero overshoot!
    const activeEnd = computeSlideRenderState(24, 0.02, 'active', 2.2);
    expect(activeEnd.clipZ).toBe(PERFECT_LINE_Z);
    expect(activeEnd.ribbonVisible).toBe(false);

    // Missed slide: head passed far beyond cullBehindZ (+12), tail still approaching (-4)
    const missedMid = computeSlideRenderState(12, -4, 'missed', 2.2);
    expect(missedMid.clipZ).toBe(2.2);
    expect(missedMid.ribbonVisible).toBe(true);
    expect(missedMid.headVisible).toBe(false);
    expect(missedMid.guideOrbVisible).toBe(false);

    // Missed slide completely behind camera
    const missedGone = computeSlideRenderState(16, 2.3, 'missed', 2.2);
    expect(missedGone.ribbonVisible).toBe(false);
    expect(missedGone.tailVisible).toBe(false);
  });

  it('clamps active and missed golden Hold ribbons cleanly without extending past judgment or camera', () => {
    const activeHold = computeHoldRenderBounds(10, -8, 'active', 2.2);
    expect(activeHold.headZ).toBe(PERFECT_LINE_Z);
    expect(activeHold.bodyLen).toBeCloseTo(8, 3);
    expect(activeHold.bodyVisible).toBe(true);
    expect(activeHold.headVisible).toBe(false);

    const activeHoldDone = computeHoldRenderBounds(12, 0.1, 'active', 2.2);
    expect(activeHoldDone.bodyVisible).toBe(false);

    const missedHold = computeHoldRenderBounds(9, -3, 'missed', 2.2);
    expect(missedHold.headZ).toBe(2.2);
    expect(missedHold.headVisible).toBe(false);
    expect(missedHold.bodyLen).toBeCloseTo(5.2, 3);
  });
});

describe('detectDefaultQuality', () => {
  it('defaults modern 4-core devices to balanced instead of downgrading to battery', () => {
    expect(detectDefaultQuality({ deviceMemory: 4, hardwareConcurrency: 4 })).toBe('balanced');
    expect(detectDefaultQuality({ deviceMemory: undefined, hardwareConcurrency: 4 })).toBe('balanced');
    expect(detectDefaultQuality({ deviceMemory: 8, hardwareConcurrency: 8 })).toBe('high');
    expect(detectDefaultQuality({ deviceMemory: 2, hardwareConcurrency: 4 })).toBe('battery');
    expect(detectDefaultQuality({ deviceMemory: 4, hardwareConcurrency: 2 })).toBe('battery');
  });
});
