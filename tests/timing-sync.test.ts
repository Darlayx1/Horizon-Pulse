import { describe, it, expect, vi, afterEach } from 'vitest';
import { AudioEngine } from '../src/audio/AudioEngine';
import { extractWaveform } from '../src/audio/AudioAnalyzer';
import { EditorAudioScheduler, type EditorAudioTransport } from '../src/editor/EditorAudioScheduler';
import { EditorStateStore } from '../src/editor/EditorStateStore';
import { filterChartNotesForStart, JudgmentEngine } from '../src/gameplay/JudgmentEngine';
import { resolveEventPerfTimeMs } from '../src/gameplay/TouchInputController';
import { computeTotalJudgments, type ChartData, type ChartNote } from '../src/types/chart';

function createMockAudioContext(opts?: {
  state?: AudioContextState;
  outputLatency?: number;
  baseLatency?: number;
  useOutputTimestamp?: boolean;
}) {
  let ctxTime = 1.0;
  let state: AudioContextState = opts?.state ?? 'running';
  let resumeResolver: (() => void) | null = null;
  const startedSources: Array<{ when: number; offset: number; rate: number }> = [];

  const makeParam = () => ({
    value: 1,
    cancelScheduledValues: vi.fn(),
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
  });
  const makeNode = () => ({
    connect(target: unknown) {
      return target;
    },
    disconnect: vi.fn(),
  });

  const ctx = {
    get state() {
      return state;
    },
    get currentTime() {
      return ctxTime;
    },
    sampleRate: 44100,
    outputLatency: opts?.outputLatency ?? 0,
    baseLatency: opts?.baseLatency ?? 0,
    destination: {},
    resume: vi.fn(() => {
      return new Promise<void>((resolve) => {
        if (state === 'running') {
          resolve();
          return;
        }
        resumeResolver = () => {
          state = 'running';
          resolve();
        };
      });
    }),
    getOutputTimestamp: opts?.useOutputTimestamp
      ? vi.fn(() => ({
          contextTime: Math.max(0, ctxTime - (opts.outputLatency ?? 0.06)),
          performanceTime: performance.now(),
        }))
      : undefined,
    createGain: () => ({ ...makeNode(), gain: makeParam() }),
    createAnalyser: () => ({
      ...makeNode(),
      fftSize: 256,
      smoothingTimeConstant: 0.78,
      frequencyBinCount: 128,
      getByteFrequencyData: vi.fn(),
    }),
    createDynamicsCompressor: () => ({
      ...makeNode(),
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
    }),
    createBuffer: (_c: number, len: number) => ({
      getChannelData: () => new Float32Array(len),
    }),
    createBufferSource: () => {
      const src = {
        ...makeNode(),
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        start: vi.fn((when = 0, offset = 0) => {
          startedSources.push({ when, offset, rate: src.playbackRate.value });
        }),
        stop: vi.fn(),
      };
      return src;
    },
    createBiquadFilter: () => ({
      ...makeNode(),
      type: 'lowpass',
      frequency: { value: 0 },
      Q: { value: 1 },
    }),
    createOscillator: () => ({
      ...makeNode(),
      type: 'sine',
      frequency: makeParam(),
      start: vi.fn(),
      stop: vi.fn(),
    }),
  };

  return {
    ctx: ctx as unknown as AudioContext,
    setCtxTime: (t: number) => {
      ctxTime = t;
    },
    resolveResume: () => {
      resumeResolver?.();
      resumeResolver = null;
    },
    startedSources,
  };
}

function makeChart(notes: ChartNote[], offsetMs = 350, bpm = 120): ChartData {
  return {
    id: 'sync-test',
    songId: 'sync-test',
    title: 'Sync Test',
    artist: 'QA',
    difficulty: 'Custom',
    level: 7,
    bpm,
    offsetMs,
    durationMs: 60000,
    biome: 'sakura-breeze',
    cover: '',
    totalJudgments: computeTotalJudgments(notes),
    notes,
  };
}

describe('Cross-Mode Timing Synchronization (Editor, Test Mode, Gameplay)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('compensates hardware output latency and separates render clock vs presented clock accurately', () => {
    let fakePerfNow = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => fakePerfNow);

    const mock = createMockAudioContext({
      outputLatency: 0.04,
      baseLatency: 0.01, // total 50ms hardware output latency
    });
    vi.stubGlobal('window', {
      AudioContext: vi.fn(() => mock.ctx),
    });

    const engine = new AudioEngine();
    engine.setCurrentBuffer({ duration: 120 } as unknown as AudioBuffer);

    // Start at songMs = 1000, rate = 1.0 (ctxTime = 1.0, scheduleSafety = 0.05 => anchorCtxTime = 1.05)
    engine.play(1000, 1.0);
    expect(engine.getEstimatedOutputLatencyMs()).toBe(50);

    // Render clock at ctxTime = 1.05 is exactly 1000ms
    mock.setCtxTime(1.05);
    fakePerfNow = 1050;
    expect(engine.getAudioRenderTimeMs()).toBeCloseTo(1000, 1);
    expect(engine.songMsToCtxTime(1500)).toBeCloseTo(1.55, 4);

    // Presented clock lags render clock by 50ms hardware latency -> 950ms at ctxTime=1.05
    expect(engine.getCurrentTimeMs()).toBeCloseTo(950, 1);

    // Querying a past input event timestamp (12ms earlier) returns 938ms without rewinding main clock
    expect(engine.getCurrentTimeMs(fakePerfNow - 12)).toBeCloseTo(938, 1);
    expect(engine.getCurrentTimeMs()).toBeCloseTo(950, 1);

    // Advance 500ms -> render = 1500ms, presented = 1450ms
    mock.setCtxTime(1.55);
    fakePerfNow = 1550;
    expect(engine.getAudioRenderTimeMs()).toBeCloseTo(1500, 1);
    expect(engine.getCurrentTimeMs()).toBeCloseTo(1450, 1);

    // ctxTimeToPresentedPerfMs maps scheduled ctxTime=1.65 (100ms ahead of render, 150ms ahead of speaker)
    expect(engine.ctxTimeToPresentedPerfMs(1.65)).toBeCloseTo(fakePerfNow + 150, 1);
  });

  it('guards suspended AudioContext in play() so clock stays frozen until resume() completes', async () => {
    let fakePerfNow = 500;
    vi.spyOn(performance, 'now').mockImplementation(() => fakePerfNow);

    const mock = createMockAudioContext({ state: 'suspended' });
    vi.stubGlobal('window', {
      AudioContext: vi.fn(() => mock.ctx),
    });

    const engine = new AudioEngine();
    engine.setCurrentBuffer({ duration: 60 } as unknown as AudioBuffer);

    engine.play(2000, 1.0);
    expect(engine.isPlaying()).toBe(true);
    expect(engine.isPendingStart()).toBe(true);
    expect(mock.startedSources.length).toBe(0);

    // Even as wall-clock advances while suspended, song time stays frozen at 2000ms
    fakePerfNow = 1200;
    expect(engine.getCurrentTimeMs()).toBe(2000);
    expect(engine.getAudioRenderTimeMs()).toBe(2000);

    // Once AudioContext resumes, playback schedules cleanly
    mock.resolveResume();
    await Promise.resolve();
    expect(engine.isPendingStart()).toBe(false);
    expect(mock.startedSources.length).toBe(1);
    expect(mock.startedSources[0].offset).toBeCloseTo(2.0, 3);
  });

  it('eliminates double-counting of chart.offsetMs between Editor and Gameplay/Test Mode', () => {
    // Chart with Beat-1 offsetMs = 350ms, 120 BPM (500ms/beat)
    // Beat 2 in Editor is stored at absolute audio time: 350 + 2 * 500 = 1350ms
    const store = new EditorStateStore(makeChart([], 350, 120));
    const beat2Ms = store.beatToMs(2);
    expect(beat2Ms).toBe(1350);
    store.addTapNote(1, beat2Ms);

    const chart = store.getSnapshot();
    const judgment = new JudgmentEngine(chart, 0);

    // In Gameplay/Test Mode with user audioOffsetMs = 0, tapping at audio time 1350ms MUST be exact 0ms PERFECT
    // (Previously, GameController subtracted chart.offsetMs=350ms again, shifting songTimeMs to 1000ms -> MISS!)
    const ev = judgment.handlePointerDown(1, 1, 1, 1350);
    expect(ev).not.toBeNull();
    expect(ev?.grade).toBe('PERFECT');
    expect(ev?.deltaMs).toBe(0);
  });

  it('schedules Editor metronome & hitsounds sample-accurately and cancels cleanly on scrub/reset', () => {
    let renderMs = 0;
    let rate = 1.0;
    const metronomeCalls: Array<{ isDownbeat: boolean; atTime?: number }> = [];
    const hitCalls: Array<{ kind: string; atTime?: number }> = [];
    let cancelledCount = 0;

    const transport: EditorAudioTransport = {
      isPlaying: () => true,
      isPendingStart: () => false,
      getPlaybackRate: () => rate,
      getAudioRenderTimeMs: () => renderMs,
      songMsToCtxTime: (songMs) => 2.0 + songMs / (1000 * rate),
      getHitsound: () => ({
        playMetronome: (isDownbeat, atTime) => {
          metronomeCalls.push({ isDownbeat, atTime });
          return () => {
            cancelledCount++;
          };
        },
        playHit: (_grade, kind, atTime) => {
          hitCalls.push({ kind, atTime });
          return () => {
            cancelledCount++;
          };
        },
      }),
    };

    const chart = makeChart(
      [
        // Double chord at 500ms (same kind -> deduplicated to 1 hitsound!)
        { id: 'c1', type: 'tap', lane: 1, timeMs: 500, special: false },
        { id: 'c2', type: 'tap', lane: 2, timeMs: 500, special: false },
        // Hold from 600ms to 1000ms -> head 'hold' + tail 'release'
        { id: 'h1', type: 'hold', lane: 0, timeMs: 600, endTimeMs: 1000 },
      ],
      500, // Beat 1 at 500ms, Beat 2 at 1000ms (120 BPM)
      120
    );

    const scheduler = new EditorAudioScheduler(
      transport,
      () => chart,
      () => ({ metronomeEnabled: true, hitsoundPreview: true, liveRecordMode: false }),
      120,
      25
    );

    // Start at 450ms -> horizon = 570ms -> schedules Beat 1 (500ms) + deduplicated tap at 500ms
    renderMs = 450;
    scheduler.start(450);
    expect(metronomeCalls.length).toBe(1);
    expect(metronomeCalls[0].isDownbeat).toBe(true);
    expect(metronomeCalls[0].atTime).toBeCloseTo(2.5, 4);
    expect(hitCalls.length).toBe(1);
    expect(hitCalls[0].kind).toBe('tap');
    expect(hitCalls[0].atTime).toBeCloseTo(2.5, 4);

    // Advance to 920ms -> horizon = 1040ms -> schedules Beat 2 (1000ms), Hold head (600ms skipped since < 908ms? Wait: advance incrementally)
    renderMs = 550;
    scheduler.tick(); // horizon 670 -> hold head at 600ms
    expect(hitCalls.some((h) => h.kind === 'hold' && Math.abs((h.atTime ?? 0) - 2.6) < 1e-4)).toBe(
      true
    );

    renderMs = 920;
    scheduler.tick(); // horizon 1040 -> beat 2 at 1000ms & hold release at 1000ms
    expect(metronomeCalls.length).toBe(2);
    expect(metronomeCalls[1].isDownbeat).toBe(false);
    expect(metronomeCalls[1].atTime).toBeCloseTo(3.0, 4);
    expect(hitCalls.some((h) => h.kind === 'release' && Math.abs((h.atTime ?? 0) - 3.0) < 1e-4)).toBe(
      true
    );

    // Scrub backwards to 450ms at 0.5x speed -> cancels previously scheduled future handles and re-schedules Beat 1!
    const prevCancels = cancelledCount;
    rate = 0.5;
    renderMs = 450;
    scheduler.reset(450);
    expect(cancelledCount).toBeGreaterThan(prevCancels);
    expect(metronomeCalls.length).toBe(3);
    expect(metronomeCalls[2].atTime).toBeCloseTo(2.0 + 500 / 500, 4); // 0.5x rate -> 1.0s

    scheduler.stop();
  });

  it('prevents Test Mode ghost notes via shared filterChartNotesForStart', () => {
    const notes: ChartNote[] = [
      { id: 'n1', type: 'tap', lane: 0, timeMs: 1000 },
      { id: 'n2', type: 'tap', lane: 1, timeMs: 2500 },
      { id: 'n3', type: 'tap', lane: 2, timeMs: 3000 },
      { id: 'n4', type: 'tap', lane: 3, timeMs: 3500 },
    ];
    const filtered = filterChartNotesForStart(notes, 3000);
    expect(filtered.map((n) => n.id)).toEqual(['n3', 'n4']);

    const engine = new JudgmentEngine(makeChart(notes, 0, 120), 3000);
    expect(engine.getActiveNotes().map((n) => n.id)).toEqual(['n3', 'n4']);
  });

  it('validates hardware input event timestamps cleanly via resolveEventPerfTimeMs', () => {
    expect(resolveEventPerfTimeMs(992, 1000)).toBe(992); // 8ms queued event -> preserved!
    expect(resolveEventPerfTimeMs(1001, 1000)).toBe(1000); // clamped to perfNow
    expect(resolveEventPerfTimeMs(0, 1000)).toBe(1000); // synthetic 0 -> fallback
    expect(resolveEventPerfTimeMs(1700000000000, 1000)).toBe(1000); // epoch ms -> fallback
    expect(resolveEventPerfTimeMs(800, 1000)).toBe(1000); // stale >80ms -> fallback
  });

  it('extracts zero-drift waveform at 44100Hz over 3 minutes and supports atomic offset shift in EditorStateStore', () => {
    // 180s at 44100Hz with a single impulse exactly at t = 175.000s
    const sr = 44100;
    const durationSec = 180;
    const totalSamples = sr * durationSec;
    const data = new Float32Array(totalSamples);
    const impulseSample = Math.round(175.0 * sr);
    data[impulseSample] = 1.0;

    const fakeBuf = {
      duration: durationSec,
      sampleRate: sr,
      length: totalSamples,
      numberOfChannels: 1,
      getChannelData: () => data,
    } as unknown as AudioBuffer;

    const wf = extractWaveform(fakeBuf, 80);
    // Expected bin for t = 175.0s at 80 bins/sec is bin 14000 (175.000s..175.0125s)
    // Old Math.floor(44100/80)=551 drifted by ~6.4 bins (~80ms)!
    let peakBin = 0;
    let peakVal = 0;
    for (let i = 0; i < wf.peaks.length; i++) {
      if (wf.peaks[i] > peakVal) {
        peakVal = wf.peaks[i];
        peakBin = i;
      }
    }
    const peakMs = ((peakBin + 0.5) / wf.binsPerSecond) * 1000;
    expect(Math.abs(peakMs - 175_000)).toBeLessThanOrEqual(8);

    // EditorStateStore atomic offset shift with Undo/Redo
    const store = new EditorStateStore(
      makeChart(
        [
          { id: 't1', type: 'tap', lane: 0, timeMs: 1000 },
          { id: 'h1', type: 'hold', lane: 1, timeMs: 2000, endTimeMs: 2500 },
        ],
        100,
        120
      )
    );
    store.setOffsetMs(250, true); // +150ms shift
    expect(store.getChart().offsetMs).toBe(250);
    expect(store.getChart().notes[0].timeMs).toBe(1150);
    expect(store.getChart().notes[1].timeMs).toBe(2150);
    expect(store.getChart().notes[1].endTimeMs).toBe(2650);

    // Single Undo restores both offset and all note timestamps atomically
    expect(store.undo()).toBe(true);
    expect(store.getChart().offsetMs).toBe(100);
    expect(store.getChart().notes[0].timeMs).toBe(1000);
    expect(store.getChart().notes[1].endTimeMs).toBe(2500);
  });
});
