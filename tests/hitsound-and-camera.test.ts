import { describe, it, expect } from 'vitest';
import { HitsoundSynth } from '../src/audio/HitsoundSynth';
import { computeSekaiCameraParams } from '../src/engine3d/HorizonScene';

interface CapturedOsc {
  type: OscillatorType;
  startFreq: number | null;
}

interface CapturedFilter {
  type: BiquadFilterType;
  freq: number;
}

function createMockAudioContext() {
  const oscs: CapturedOsc[] = [];
  const filters: CapturedFilter[] = [];
  let bufferSources = 0;

  const makeParam = (onSet?: (val: number) => void) => ({
    value: 0,
    setValueAtTime(v: number) {
      this.value = v;
      onSet?.(v);
    },
    exponentialRampToValueAtTime() {},
    setTargetAtTime(v: number) {
      this.value = v;
    },
  });

  const makeNode = () => ({
    connect(target: unknown) {
      return target;
    },
  });

  const ctx = {
    sampleRate: 44100,
    currentTime: 1.0,
    destination: {},
    createGain() {
      return { ...makeNode(), gain: makeParam() };
    },
    createDynamicsCompressor() {
      return {
        ...makeNode(),
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
      };
    },
    createBuffer(_ch: number, len: number) {
      const data = new Float32Array(len);
      return { getChannelData: () => data };
    },
    createBufferSource() {
      bufferSources += 1;
      return { ...makeNode(), buffer: null, start() {} };
    },
    createBiquadFilter() {
      const rec: CapturedFilter = { type: 'lowpass', freq: 0 };
      const node = {
        ...makeNode(),
        get type() {
          return rec.type;
        },
        set type(t: BiquadFilterType) {
          rec.type = t;
        },
        frequency: {
          get value() {
            return rec.freq;
          },
          set value(v: number) {
            rec.freq = v;
          },
        },
        Q: { value: 1 },
      };
      filters.push(rec);
      return node;
    },
    createOscillator() {
      const rec: CapturedOsc = { type: 'sine', startFreq: null };
      const node = {
        ...makeNode(),
        get type() {
          return rec.type;
        },
        set type(t: OscillatorType) {
          rec.type = t;
        },
        frequency: makeParam((v) => {
          if (rec.startFreq === null) rec.startFreq = v;
        }),
        start() {},
        stop() {},
      };
      oscs.push(rec);
      return node;
    },
  };

  return {
    ctx: ctx as unknown as AudioContext,
    getState: () => ({
      oscs: [...oscs],
      filters: [...filters],
      bufferSources,
    }),
    reset: () => {
      oscs.length = 0;
      filters.length = 0;
      bufferSources = 0;
    },
  };
}

describe('HitsoundSynth distinct grade feedback', () => {
  it('synthesizes unmistakably distinct profiles for PERFECT, GREAT, BAD and stays silent on MISS', () => {
    const mock = createMockAudioContext();
    const synth = new HitsoundSynth(mock.ctx, 0.8);

    // PERFECT: 3 oscillators (rim snap + bright fundamental + upper harmonic shimmer) + high bandpass click
    mock.reset();
    synth.playHit('PERFECT', 'tap');
    const perfect = mock.getState();
    expect(perfect.bufferSources).toBe(1);
    expect(perfect.oscs.length).toBe(3);
    expect(perfect.filters[0].type).toBe('bandpass');
    expect(perfect.filters[0].freq).toBeGreaterThanOrEqual(4000);
    const perfectTopFreq = Math.max(...perfect.oscs.map((o) => o.startFreq ?? 0));

    // GREAT: 1 warm lowpass-filtered triangle oscillator (no upper shimmer) + mid bandpass tap
    mock.reset();
    synth.playHit('GREAT', 'tap');
    const great = mock.getState();
    expect(great.bufferSources).toBe(1);
    expect(great.oscs.length).toBe(1);
    expect(great.oscs[0].type).toBe('triangle');
    expect(great.filters.some((f) => f.type === 'lowpass')).toBe(true);
    const greatFreq = great.oscs[0].startFreq ?? 0;
    expect(greatFreq).toBeLessThan(perfectTopFreq * 0.5);

    // BAD: 2 detuned low oscillators (triangle + sawtooth) through tight lowpass (<1000 Hz) + muffled thud
    mock.reset();
    synth.playHit('BAD', 'tap');
    const bad = mock.getState();
    expect(bad.bufferSources).toBe(1);
    expect(bad.oscs.length).toBe(2);
    expect(bad.oscs.map((o) => o.type).sort()).toEqual(['sawtooth', 'triangle']);
    expect(bad.filters.every((f) => f.type === 'lowpass' && f.freq < 1000)).toBe(true);
    const badMaxFreq = Math.max(...bad.oscs.map((o) => o.startFreq ?? 0));
    expect(badMaxFreq).toBeLessThan(greatFreq * 0.6);

    // MISS: silent
    mock.reset();
    synth.playHit('MISS', 'tap');
    const miss = mock.getState();
    expect(miss.bufferSources).toBe(0);
    expect(miss.oscs.length).toBe(0);
  });
});

describe('computeSekaiCameraParams', () => {
  it('calibrates a steep Project SEKAI pitch (~-23° to -24.5°) across tablet, desktop, and ultrawide phones', () => {
    for (const aspect of [4 / 3, 16 / 9, 19.5 / 9, 20 / 9]) {
      const p = computeSekaiCameraParams(aspect);
      const pitchDeg = Math.atan2(p.lookY - p.y, Math.abs(p.lookZ - p.z)) * (180 / Math.PI);
      expect(pitchDeg).toBeLessThan(-22.5);
      expect(pitchDeg).toBeGreaterThan(-25.0);
      expect(p.fov).toBeGreaterThanOrEqual(50.0);
      expect(p.fov).toBeLessThanOrEqual(60.0);
    }
  });
});
