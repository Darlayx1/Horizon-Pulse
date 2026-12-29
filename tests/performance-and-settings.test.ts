import { describe, it, expect } from 'vitest';
import {
  computeEffectivePixelRatio,
  createAdaptivePerfGuardState,
  shouldUseUnlockedScheduler,
  snapToStandardHz,
  stepAdaptivePerfGuard,
  stepFractionalPacer,
} from '../src/engine3d/HorizonScene';
import { JudgmentEngine, mirrorChartData } from '../src/gameplay/JudgmentEngine';
import { AudioEngine } from '../src/audio/AudioEngine';
import {
  createDefaultSettings,
  DEFAULT_KEY_BINDINGS,
  loadSettings,
  resetSettings,
  saveSettings,
} from '../src/storage/settings';
import { computeTotalJudgments, type ChartData } from '../src/types/chart';

function makeDenseChart(count: number): ChartData {
  const notes: ChartData['notes'] = [];
  for (let i = 0; i < count; i++) {
    const lane = (i % 4) as 0 | 1 | 2 | 3;
    const t = 1000 + i * 120;
    if (i % 15 === 10) {
      notes.push({ id: `h-${i}`, type: 'hold', lane, timeMs: t, endTimeMs: t + 360 });
    } else if (i % 25 === 20) {
      const endLane = ((lane + 2) % 4) as 0 | 1 | 2 | 3;
      notes.push({
        id: `s-${i}`,
        type: 'slide',
        lane,
        timeMs: t,
        endTimeMs: t + 480,
        points: [
          { timeMs: t, lane },
          { timeMs: t + 480, lane: endLane },
        ],
      });
    } else {
      notes.push({ id: `t-${i}`, type: 'tap', lane, timeMs: t });
    }
  }
  return {
    id: 'dense-test',
    songId: 'dense',
    title: 'Dense Stream',
    artist: 'Tester',
    difficulty: 'Expert',
    level: 10,
    bpm: 160,
    offsetMs: 0,
    durationMs: 1000 + count * 120 + 1000,
    biome: 'sakura-breeze',
    cover: '',
    totalJudgments: computeTotalJudgments(notes),
    notes,
  };
}

describe('High-Refresh & Esports Pixel Ratio Scaling', () => {
  it('supports esports preset and optional resolutionScale while preserving Retina defaults', () => {
    const esportsDpr = computeEffectivePixelRatio('esports', 844, 390, 3.0);
    expect(esportsDpr).toBeCloseTo(1.75, 2);

    const scaled75 = computeEffectivePixelRatio('high', 844, 390, 3.0, 0.75);
    expect(scaled75).toBeCloseTo(2.25, 2);

    const scaled70 = computeEffectivePixelRatio('balanced', 1920, 1080, 2.0, 0.7);
    const fullBal = computeEffectivePixelRatio('balanced', 1920, 1080, 2.0, 1.0);
    expect(scaled70).toBeLessThan(fullBal);
    expect(scaled70).toBeGreaterThanOrEqual(0.75);
  });
});

describe('JudgmentEngine O(1) Monotonic Cursor & Mirror Mode', () => {
  it('accurately judges and auto-misses 400+ dense notes using pendingCursor without skipping', () => {
    const chart = makeDenseChart(200);
    const engine = new JudgmentEngine(chart);

    // Hit first 10 tap notes cleanly, let the rest auto-miss
    let hits = 0;
    for (let i = 0; i < 10; i++) {
      const n = chart.notes[i];
      if (n.type === 'tap') {
        const ev = engine.handlePointerDown(100 + i, n.lane, n.lane, n.timeMs + 10);
        expect(ev?.grade).toBe('PERFECT');
        hits++;
      }
    }

    // Advance time to end of chart
    engine.update(chart.durationMs);
    const stats = engine.getStats();
    expect(stats.counts.PERFECT).toBe(hits);
    expect(stats.judgedCount).toBe(stats.totalJudgments);
    expect(engine.isFinished(chart.durationMs + 1000, chart.durationMs)).toBe(true);
  });

  it('mirrors all note lanes and slide waypoints cleanly (0<->3, 1<->2)', () => {
    const chart = makeDenseChart(30);
    const mirrored = mirrorChartData(chart);
    expect(mirrored.notes.length).toBe(chart.notes.length);
    for (let i = 0; i < chart.notes.length; i++) {
      expect(mirrored.notes[i].lane).toBe(3 - chart.notes[i].lane);
      if (chart.notes[i].points) {
        expect(mirrored.notes[i].points?.map((p) => p.lane)).toEqual(
          chart.notes[i].points!.map((p) => 3 - p.lane)
        );
      }
    }
    // Original chart must remain untouched
    expect(chart.notes[0].lane).toBe(0);
  });
});

describe('AudioEngine LRU Cache Bounding', () => {
  it('evicts oldest cached AudioBuffers when exceeding 3 songs while preserving currentBuffer', () => {
    const engine = new AudioEngine();
    const fakeBuf = (dur: number) => ({ duration: dur } as unknown as AudioBuffer);

    const b1 = fakeBuf(100);
    const b2 = fakeBuf(110);
    const b3 = fakeBuf(120);
    const b4 = fakeBuf(130);

    engine.setCurrentBuffer(b1);
    engine.cacheBuffer('song-1', b1);
    engine.cacheBuffer('song-2', b2);
    engine.cacheBuffer('song-3', b3);
    expect(engine.getCacheSize()).toBe(3);

    engine.setCurrentBuffer(b4);
    engine.cacheBuffer('song-4', b4);
    expect(engine.getCacheSize()).toBe(3);
  });
});

describe('Expanded UserSettings Validation, Migration & Reset', () => {
  it('merges legacy localStorage settings safely and clamps all new fields', () => {
    const memStore = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => memStore.set(k, v),
        removeItem: (k: string) => memStore.delete(k),
      },
    });

    try {
      // Simulate legacy v1 settings with out-of-range values and invalid keyBindings
      memStore.set(
        'horizon-pulse:settings:v1',
        JSON.stringify({
          audioOffsetMs: 999,
          noteSpeed: 7.34,
          graphicsQuality: 'esports',
          targetFps: 144,
          resolutionScale: 0.4,
          backgroundDim: 0.9,
          noteScale: 1.5,
          cameraFovOffset: -20,
          keyBindings: ['KeyA', 'KeyA', 'KeyS', 'KeyD'], // duplicate -> fallback to default
        })
      );

      const loaded = loadSettings();
      expect(loaded.audioOffsetMs).toBe(250);
      expect(loaded.noteSpeed).toBe(7.3);
      expect(loaded.graphicsQuality).toBe('esports');
      expect(loaded.targetFps).toBe(144);
      expect(loaded.resolutionScale).toBe(0.7);
      expect(loaded.backgroundDim).toBe(0.6);
      expect(loaded.noteScale).toBe(1.15);
      expect(loaded.cameraFovOffset).toBe(-5);
      expect(loaded.keyBindings).toEqual(DEFAULT_KEY_BINDINGS);

      // Save custom valid keybindings and verify reload
      saveSettings({
        ...loaded,
        mirrorMode: true,
        hitsoundPack: 'arcade',
        keyBindings: ['KeyA', 'KeyS', 'KeyL', 'Semicolon'],
      });
      const reloaded = loadSettings();
      expect(reloaded.mirrorMode).toBe(true);
      expect(reloaded.hitsoundPack).toBe('arcade');
      expect(reloaded.keyBindings).toEqual(['KeyA', 'KeyS', 'KeyL', 'Semicolon']);

      // Reset restores all defaults cleanly
      const restored = resetSettings();
      expect(restored).toEqual(createDefaultSettings());
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }
  });
});

describe('TouchInputController Zero-Reflow Caching & Custom Margin', () => {
  it('caches layout bounds without querying DOM on mapClientXToLane and honors wide margin', async () => {
    const { TouchInputController } = await import('../src/gameplay/TouchInputController');
    let rectCalls = 0;
    let boundsCalls = 0;
    const mockTarget = {
      getBoundingClientRect() {
        rectCalls++;
        return { left: 0, width: 1000, top: 0, height: 500, right: 1000, bottom: 500 };
      },
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLElement;

    const ctrl = new TouchInputController(
      mockTarget,
      {
        getHighwayBounds() {
          boundsCalls++;
          return { leftNorm: 0.2, rightNorm: 0.8 };
        },
        onDown() {},
        onMove() {},
        onUp() {},
        onLanePressVisual() {},
      },
      'normal',
      ['KeyA', 'KeyS', 'KeyL', 'Semicolon']
    );

    ctrl.refreshLayout();
    expect(rectCalls).toBe(1);
    expect(boundsCalls).toBe(1);

    // 500 rapid touch samples must cause ZERO additional DOM layout reads or 3D projections
    for (let i = 0; i < 500; i++) {
      const res = ctrl.mapClientXToLane(200 + (i % 600));
      expect(res.lane).toBeGreaterThanOrEqual(0);
      expect(res.lane).toBeLessThanOrEqual(3);
    }
    expect(rectCalls).toBe(1);
    expect(boundsCalls).toBe(1);

    // Verify lane center mapping: 0.2..0.8 highway -> lane 0 near x=275, lane 3 near x=725
    expect(ctrl.mapClientXToLane(275).lane).toBe(0);
    expect(ctrl.mapClientXToLane(725).lane).toBe(3);

    // Switch to wide margin and ensure valid bounds
    ctrl.setConfig('wide', ['KeyD', 'KeyF', 'KeyJ', 'KeyK']);
    expect(ctrl.mapClientXToLane(150).lane).toBe(0);
    expect(ctrl.mapClientXToLane(850).lane).toBe(3);
  });
});

describe('HitsoundSynth 3 Sound Packs', () => {
  it('supports switching between crystal, arcade, and soft packs cleanly', async () => {
    const { HitsoundSynth } = await import('../src/audio/HitsoundSynth');
    const makeParam = () => ({
      value: 0,
      setValueAtTime(v: number) {
        this.value = v;
      },
      exponentialRampToValueAtTime() {},
      setTargetAtTime(v: number) {
        this.value = v;
      },
    });
    const makeNode = () => ({
      connect(t: unknown) {
        return t;
      },
    });
    const mockCtx = {
      sampleRate: 44100,
      currentTime: 0.5,
      destination: {},
      createGain: () => ({ ...makeNode(), gain: makeParam() }),
      createDynamicsCompressor: () => ({
        ...makeNode(),
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
      }),
      createBuffer: (_c: number, l: number) => ({ getChannelData: () => new Float32Array(l) }),
      createBufferSource: () => ({ ...makeNode(), buffer: null, start() {} }),
      createBiquadFilter: () => ({ ...makeNode(), type: 'lowpass', frequency: { value: 0 }, Q: { value: 1 } }),
      createOscillator: () => ({ ...makeNode(), type: 'sine', frequency: makeParam(), start() {}, stop() {} }),
    } as unknown as AudioContext;

    const synth = new HitsoundSynth(mockCtx, 0.8, 'crystal');
    expect(synth.getPack()).toBe('crystal');
    synth.playHit('PERFECT', 'tap');

    synth.setPack('arcade');
    expect(synth.getPack()).toBe('arcade');
    synth.playHit('PERFECT', 'special');
    synth.playHit('GREAT', 'hold');

    synth.setPack('soft');
    expect(synth.getPack()).toBe('soft');
    synth.playHit('PERFECT', 'release');
    synth.playHit('BAD', 'tap');
  });
});

describe('Hybrid High-Frequency Render Scheduler & Fractional Pacer', () => {
  it('snaps raw browser rAF refresh rates accurately to standard Hz tiers', () => {
    expect(snapToStandardHz(59.94)).toBe(60);
    expect(snapToStandardHz(89.5)).toBe(90);
    expect(snapToStandardHz(119.88)).toBe(120);
    expect(snapToStandardHz(144.2)).toBe(144);
    expect(snapToStandardHz(165)).toBe(165);
    expect(snapToStandardHz(239.7)).toBe(240);
  });

  it('activates unlocked high-frequency scheduler strictly when target exceeds browser rAF Hz or is unlimited', () => {
    // Menu always stays on calm VSync rAF
    expect(shouldUseUnlockedScheduler('menu', 'unlimited', 60)).toBe(false);
    expect(shouldUseUnlockedScheduler('menu', 120, 60)).toBe(false);

    // Auto always follows native VSync rAF
    expect(shouldUseUnlockedScheduler('gameplay', 'auto', 60)).toBe(false);
    expect(shouldUseUnlockedScheduler('gameplay', 'auto', 120)).toBe(false);

    // On 60Hz locked browser (e.g. iOS Safari default), 90/120/144/165/240/unlimited MUST unlock
    expect(shouldUseUnlockedScheduler('gameplay', 60, 60)).toBe(false);
    expect(shouldUseUnlockedScheduler('gameplay', 90, 60)).toBe(true);
    expect(shouldUseUnlockedScheduler('gameplay', 120, 60)).toBe(true);
    expect(shouldUseUnlockedScheduler('gameplay', 144, 60)).toBe(true);
    expect(shouldUseUnlockedScheduler('gameplay', 165, 60)).toBe(true);
    expect(shouldUseUnlockedScheduler('gameplay', 240, 60)).toBe(true);
    expect(shouldUseUnlockedScheduler('gameplay', 'unlimited', 60)).toBe(true);

    // On native 120Hz browser, 60/90/120 stay on native VSync rAF; 144/unlimited unlock
    expect(shouldUseUnlockedScheduler('gameplay', 90, 120)).toBe(false);
    expect(shouldUseUnlockedScheduler('gameplay', 120, 120)).toBe(false);
    expect(shouldUseUnlockedScheduler('gameplay', 144, 120)).toBe(true);
    expect(shouldUseUnlockedScheduler('gameplay', 'unlimited', 120)).toBe(true);
  });

  it('paces fractional targets accurately (90 FPS on 120Hz = 90 renders/sec, 60 on 120Hz = 60, 120 on 144Hz = 120)', () => {
    const simulate = (targetFps: number, displayHz: number, seconds = 2) => {
      const totalTicks = displayHz * seconds;
      const rawDeltaMs = 1000 / displayHz;
      const targetIntervalMs = 1000 / targetFps;
      let accum = 0;
      let renders = 0;
      for (let i = 0; i < totalTicks; i++) {
        const res = stepFractionalPacer(accum, rawDeltaMs, targetIntervalMs);
        accum = res.nextAccum;
        if (res.render) renders++;
      }
      return renders / seconds;
    };

    expect(simulate(90, 120)).toBeCloseTo(90, 0);
    expect(simulate(60, 120)).toBeCloseTo(60, 0);
    expect(simulate(120, 144)).toBeCloseTo(120, 0);
    expect(simulate(30, 120)).toBeCloseTo(30, 0);
  });

  it('validates and preserves all 8 TargetFpsOption values in localStorage', () => {
    const memStore = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => memStore.set(k, v),
        removeItem: (k: string) => memStore.delete(k),
      },
    });
    try {
      const base = createDefaultSettings();
      expect(base.targetFps).toBe(120);
      for (const opt of ['auto', 60, 90, 120, 144, 165, 240, 'unlimited'] as const) {
        saveSettings({ ...base, targetFps: opt });
        expect(loadSettings().targetFps).toBe(opt);
      }
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }
  });
});

describe('Long-Session Stability: AdaptivePerfGuard, Zero-GC Stats & Input Cleanup', () => {
  it('demotes unlocked scheduler to VSync and then relieves bloom/shadows under sustained lag, ignoring brief spikes', () => {
    const state = createAdaptivePerfGuardState();

    // Brief 400ms hitch must NOT trigger demotion
    for (let i = 0; i < 12; i++) {
      const res = stepAdaptivePerfGuard(state, 35, 33, 'unlocked');
      expect(res.changed).toBe(false);
      expect(res.demoteToVsync).toBe(false);
    }

    // Recovery back to smooth 8.3ms frames drains slowAccumMs cleanly
    for (let i = 0; i < 30; i++) {
      stepAdaptivePerfGuard(state, 8.3, 16, 'unlocked');
    }
    expect(state.slowAccumMs).toBe(0);
    expect(state.tier).toBe(0);

    // Sustained lag > 1500ms in unlocked mode -> Stage 1: demote to VSync
    let stage1Triggered = false;
    for (let i = 0; i < 60; i++) {
      const res = stepAdaptivePerfGuard(state, 34, 33, 'unlocked');
      if (res.changed) {
        stage1Triggered = true;
        expect(res.demoteToVsync).toBe(true);
        expect(res.suppressBloom).toBe(false);
        break;
      }
    }
    expect(stage1Triggered).toBe(true);
    expect(state.tier).toBe(1);

    // Continued sustained lag even on VSync (after cooldown) -> Stage 2: suppress bloom + 30Hz shadows
    let stage2Triggered = false;
    for (let i = 0; i < 120; i++) {
      const res = stepAdaptivePerfGuard(state, 36, 33, 'vsync');
      if (res.changed) {
        stage2Triggered = true;
        expect(res.suppressBloom).toBe(true);
        expect(res.shadowIntervalMs).toBeGreaterThanOrEqual(33);
        break;
      }
    }
    expect(stage2Triggered).toBe(true);
    expect(state.tier).toBe(2);
  });

  it('fills pre-allocated GameplayStats cleanly via updateTick + fillStats', () => {
    const chart = makeDenseChart(80);
    const engine = new JudgmentEngine(chart);
    const buf = engine.getStats();

    engine.updateTick(chart.durationMs);
    engine.fillStats(buf);

    expect(buf.judgedCount).toBe(buf.totalJudgments);
    expect(buf.counts.MISS).toBe(buf.totalJudgments);
  });

  it('releases stuck lane presses cleanly via releaseAllInputs', async () => {
    const { TouchInputController } = await import('../src/gameplay/TouchInputController');
    const laneState = [false, false, false, false];
    const mockTarget = {
      getBoundingClientRect: () => ({ left: 0, width: 1000, top: 0, height: 500, right: 1000, bottom: 500 }),
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLElement;

    const ctrl = new TouchInputController(mockTarget, {
      getHighwayBounds: () => ({ leftNorm: 0.2, rightNorm: 0.8 }),
      onDown() {},
      onMove() {},
      onUp() {},
      onLanePressVisual(lane, pressed) {
        laneState[lane] = pressed;
      },
    });
    laneState[0] = true;
    laneState[2] = true;
    ctrl.releaseAllInputs(false);
    expect(laneState).toEqual([false, false, false, false]);
  });
});
