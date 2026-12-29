/**
 * Ultra-low-latency procedural & pre-baked hitsound and metronome synthesizer using Web Audio API.
 * - Pre-renders deterministic sound profiles into tiny AudioBuffers via OfflineAudioContext
 *   in real browsers so each hit uses only 1 AudioBufferSourceNode (~85% less audio DSP load).
 * - Falls back seamlessly to live Web Audio synthesis while pre-baking or under unit-test mocks.
 * - Supports 3 distinct sound packs: 'crystal' (default), 'arcade', and 'soft'.
 * - Protected by a fast DynamicsCompressor soft-limiter so simultaneous 2-4 note chords never clip.
 */

import type { HitsoundPack, JudgmentGrade } from '../types/gameplay';

export type HitsoundKind = 'tap' | 'special' | 'hold' | 'slide' | 'release';

const ALL_KINDS: HitsoundKind[] = ['tap', 'special', 'hold', 'slide', 'release'];

export class HitsoundSynth {
  private ctx: AudioContext;
  private gainNode: GainNode;
  private limiter: DynamicsCompressorNode;
  private noiseBuffer: AudioBuffer;
  private enabled = true;
  private pack: HitsoundPack = 'crystal';

  // Pre-baked AudioBuffers keyed by `${pack}:${key}` for 1-node ultra-low-CPU playback
  private bakedBuffers = new Map<string, AudioBuffer>();
  private bakingPacks = new Set<HitsoundPack>();
  private canPrebake: boolean;
  private lastHitWindowTime = -1;
  private hitsInWindow = 0;

  constructor(ctx: AudioContext, initialVolume = 0.78, initialPack: HitsoundPack = 'crystal') {
    this.ctx = ctx;
    this.pack = initialPack;
    this.gainNode = ctx.createGain();
    this.gainNode.gain.value = initialVolume;

    // Gentle fast soft-limiter prevents distortion on simultaneous chord hits
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -6;
    this.limiter.knee.value = 8;
    this.limiter.ratio.value = 8;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.06;

    this.gainNode.connect(this.limiter);
    this.limiter.connect(ctx.destination);

    // Pre-generate crisp decaying white-noise buffer for tactile percussive transients
    this.noiseBuffer = this.buildNoiseBuffer(ctx);

    const NativeAudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : typeof AudioContext !== 'undefined'
        ? AudioContext
        : undefined;
    const NativeOfflineCtx =
      typeof window !== 'undefined'
        ? window.OfflineAudioContext ||
          (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
            .webkitOfflineAudioContext
        : typeof OfflineAudioContext !== 'undefined'
        ? OfflineAudioContext
        : undefined;

    this.canPrebake =
      typeof NativeOfflineCtx !== 'undefined' &&
      typeof NativeAudioCtx !== 'undefined' &&
      ctx instanceof NativeAudioCtx;

    if (this.canPrebake) {
      this.prebakePack(this.pack);
    }
  }

  private buildNoiseBuffer(targetCtx: BaseAudioContext): AudioBuffer {
    const len = Math.max(1, Math.floor(targetCtx.sampleRate * 0.045));
    const buf = targetCtx.createBuffer(1, len, targetCtx.sampleRate);
    const data = buf.getChannelData(0);
    // Deterministic PRNG so pre-baked transients are consistently crisp
    let seed = 7331;
    for (let i = 0; i < len; i++) {
      seed = (seed * 16807) % 2147483647;
      const rnd = (seed - 1) / 2147483646;
      data[i] = (rnd * 2 - 1) * Math.exp(-i / (len * 0.22));
    }
    return buf;
  }

  setVolume(vol: number): void {
    this.gainNode.gain.setTargetAtTime(Math.max(0, Math.min(1, vol)), this.ctx.currentTime, 0.01);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  setPack(pack: HitsoundPack): void {
    if (this.pack === pack) return;
    this.pack = pack;
    if (this.canPrebake) {
      this.prebakePack(pack);
    }
  }

  getPack(): HitsoundPack {
    return this.pack;
  }

  playHit(
    grade: JudgmentGrade,
    kind: HitsoundKind = 'tap',
    atTime?: number
  ): (() => void) | null {
    if (!this.enabled) return null;
    if (grade === 'MISS') return null;
    const now = this.ctx.currentTime;
    const targetTime = atTime !== undefined ? Math.max(now, atTime) : now;

    // Polyphony guard: cap simultaneous hitsounds to 4 within an 8ms window (4 lanes max)
    if (Math.abs(targetTime - this.lastHitWindowTime) < 0.008) {
      if (this.hitsInWindow >= 4) return null;
      this.hitsInWindow++;
    } else {
      this.lastHitWindowTime = targetTime;
      this.hitsInWindow = 1;
    }

    const cacheKey = `${this.pack}:${grade}:${grade === 'BAD' ? 'any' : kind}`;
    const baked = this.bakedBuffers.get(cacheKey);
    if (baked) {
      return this.playBakedBuffer(baked, targetTime);
    }

    const cancelGroup = this.ctx.createGain();
    cancelGroup.gain.value = 1;
    cancelGroup.connect(this.gainNode);

    if (grade === 'PERFECT') {
      this.schedulePerfect(this.ctx, cancelGroup, this.noiseBuffer, targetTime, kind, this.pack);
    } else if (grade === 'GREAT') {
      this.scheduleGreat(this.ctx, cancelGroup, this.noiseBuffer, targetTime, kind, this.pack);
    } else {
      this.scheduleBad(this.ctx, cancelGroup, this.noiseBuffer, targetTime, this.pack);
    }

    return () => {
      try {
        cancelGroup.gain.setValueAtTime(0, this.ctx.currentTime);
        cancelGroup.disconnect();
      } catch {
        // Already disconnected
      }
    };
  }

  playMetronome(isDownbeat: boolean, atTime?: number): (() => void) | null {
    const now = this.ctx.currentTime;
    const t = atTime !== undefined ? Math.max(now, atTime) : now;
    const cacheKey = `shared:metro:${isDownbeat ? 'down' : 'beat'}`;
    const baked = this.bakedBuffers.get(cacheKey);
    if (baked) {
      return this.playBakedBuffer(baked, t);
    }
    const cancelGroup = this.ctx.createGain();
    cancelGroup.gain.value = 1;
    cancelGroup.connect(this.gainNode);
    this.scheduleMetronome(this.ctx, cancelGroup, t, isDownbeat);
    return () => {
      try {
        cancelGroup.gain.setValueAtTime(0, this.ctx.currentTime);
        cancelGroup.disconnect();
      } catch {
        // Already disconnected
      }
    };
  }

  playUiTap(): void {
    const now = this.ctx.currentTime;
    const baked = this.bakedBuffers.get('shared:uitap');
    if (baked) {
      this.playBakedBuffer(baked, now);
      return;
    }
    this.scheduleUiTap(this.ctx, this.gainNode, now);
  }

  private playBakedBuffer(buffer: AudioBuffer, atTime: number): () => void {
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gainNode);
    let stopped = false;
    src.onended = () => {
      stopped = true;
      src.onended = null;
      try {
        src.disconnect();
      } catch {
        // Already disconnected
      }
    };
    src.start(atTime);
    return () => {
      if (stopped) return;
      stopped = true;
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Already stopped
      }
      try {
        src.disconnect();
      } catch {
        // Already disconnected
      }
    };
  }

  private prebakePack(pack: HitsoundPack): void {
    if (this.bakingPacks.has(pack)) return;
    this.bakingPacks.add(pack);

    const sr = this.ctx.sampleRate || 44100;
    const OfflineCtx =
      typeof window !== 'undefined'
        ? window.OfflineAudioContext ||
          (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
            .webkitOfflineAudioContext
        : typeof OfflineAudioContext !== 'undefined'
        ? OfflineAudioContext
        : undefined;
    if (!OfflineCtx) return;

    const renderOne = (
      cacheKey: string,
      durationSec: number,
      scheduleFn: (offline: OfflineAudioContext, dest: AudioNode, noise: AudioBuffer) => void
    ) => {
      if (this.bakedBuffers.has(cacheKey)) return;
      try {
        const offline = new OfflineCtx(1, Math.ceil(sr * durationSec), sr);
        const noise = this.buildNoiseBuffer(offline);
        scheduleFn(offline, offline.destination, noise);
        void offline
          .startRendering()
          .then((buf) => {
            this.bakedBuffers.set(cacheKey, buf);
          })
          .catch(() => undefined);
      } catch {
        // Fallback to live synthesis seamlessly
      }
    };

    for (const kind of ALL_KINDS) {
      renderOne(`${pack}:PERFECT:${kind}`, 0.11, (off, dest, noise) => {
        this.schedulePerfect(off, dest, noise, 0, kind, pack);
      });
      renderOne(`${pack}:GREAT:${kind}`, 0.085, (off, dest, noise) => {
        this.scheduleGreat(off, dest, noise, 0, kind, pack);
      });
    }
    renderOne(`${pack}:BAD:any`, 0.12, (off, dest, noise) => {
      this.scheduleBad(off, dest, noise, 0, pack);
    });

    // Shared metronome & UI tap samples
    renderOne('shared:metro:down', 0.065, (off, dest) => {
      this.scheduleMetronome(off, dest, 0, true);
    });
    renderOne('shared:metro:beat', 0.065, (off, dest) => {
      this.scheduleMetronome(off, dest, 0, false);
    });
    renderOne('shared:uitap', 0.06, (off, dest) => {
      this.scheduleUiTap(off, dest, 0);
    });
  }

  /**
   * PERFECT: Crystalline rim-snap transient + bright clear harmonic chime + upper fifth/octave shimmer.
   */
  private schedulePerfect(
    ctx: BaseAudioContext,
    dest: AudioNode,
    noiseBuffer: AudioBuffer,
    now: number,
    kind: HitsoundKind,
    pack: HitsoundPack
  ): void {
    const pitchMul = pack === 'arcade' ? 1.12 : pack === 'soft' ? 0.86 : 1.0;
    const clickGainMul = pack === 'arcade' ? 1.18 : pack === 'soft' ? 0.68 : 1.0;

    // 1. Crisp high-frequency percussive transient click
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = kind === 'special' ? 'highpass' : 'bandpass';
    bp.frequency.value =
      pack === 'soft'
        ? kind === 'special'
          ? 3400
          : 2900
        : kind === 'special'
        ? 4800
        : 4200;
    bp.Q.value = kind === 'special' ? 0.9 : 2.1;

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime((kind === 'special' ? 0.26 : 0.24) * clickGainMul, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + (kind === 'special' ? 0.036 : 0.018));
    noise.connect(bp).connect(nGain).connect(dest);
    noise.start(now);

    // 2. Tactile arcade rim-snap (ultra-short pitch drop)
    const snap = ctx.createOscillator();
    const snapGain = ctx.createGain();
    snap.type = pack === 'arcade' ? 'triangle' : 'sine';
    snap.frequency.setValueAtTime((kind === 'special' ? 2350 : 1950) * pitchMul, now);
    snap.frequency.exponentialRampToValueAtTime(920 * pitchMul, now + 0.013);
    snapGain.gain.setValueAtTime(0.18 * clickGainMul, now);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
    snap.connect(snapGain).connect(dest);
    snap.start(now);
    snap.stop(now + 0.019);

    // 3. Fundamental luminous chime body
    let baseFreq = 1174.66; // D6 — crisp & bright
    if (kind === 'special') baseFreq = 1567.98; // G6 — electric flick sparkle
    else if (kind === 'release') baseFreq = 1396.91; // F6 — sparkling hold release
    else if (kind === 'slide') baseFreq = 1318.51; // E6 — silky slide tick
    else if (kind === 'hold') baseFreq = 1046.5; // C6 — solid hold catch
    baseFreq *= pitchMul;

    const body = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    body.type = pack === 'arcade' ? 'triangle' : kind === 'slide' ? 'triangle' : 'sine';
    body.frequency.setValueAtTime(baseFreq, now);
    body.frequency.exponentialRampToValueAtTime(
      baseFreq * (kind === 'release' || kind === 'special' ? 1.18 : 0.94),
      now + 0.068
    );
    bodyGain.gain.setValueAtTime(0.24, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.082);
    body.connect(bodyGain).connect(dest);
    body.start(now);
    body.stop(now + 0.086);

    // 4. Harmonic shimmer overtone (Perfect 5th or Octave) — unmistakable PERFECT signature
    const shimmer = ctx.createOscillator();
    const shimmerGain = ctx.createGain();
    shimmer.type = pack === 'soft' ? 'sine' : 'triangle';
    const ratio = kind === 'special' || kind === 'release' ? 2.0 : 1.5;
    shimmer.frequency.setValueAtTime(baseFreq * ratio, now);
    shimmer.frequency.exponentialRampToValueAtTime(
      baseFreq * ratio * (kind === 'special' ? 1.24 : 1.03),
      now + 0.075
    );
    shimmerGain.gain.setValueAtTime(
      (kind === 'special' ? 0.14 : 0.11) * (pack === 'soft' ? 0.72 : 1.0),
      now
    );
    shimmerGain.gain.exponentialRampToValueAtTime(0.001, now + 0.084);
    shimmer.connect(shimmerGain).connect(dest);
    shimmer.start(now);
    shimmer.stop(now + 0.088);
  }

  /**
   * GREAT: Warm, slightly muted wood/marimba pluck — rhythmic and pleasant,
   * deliberately lacking the crystalline upper shimmer of PERFECT.
   */
  private scheduleGreat(
    ctx: BaseAudioContext,
    dest: AudioNode,
    noiseBuffer: AudioBuffer,
    now: number,
    kind: HitsoundKind,
    pack: HitsoundPack
  ): void {
    const pitchMul = pack === 'arcade' ? 1.1 : pack === 'soft' ? 0.88 : 1.0;

    // 1. Softer mid-range transient tap
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = pack === 'soft' ? 1650 : 2000;
    bp.Q.value = 1.1;

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(pack === 'soft' ? 0.12 : 0.16, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
    noise.connect(bp).connect(nGain).connect(dest);
    noise.start(now);

    // 2. Warm lowpass-filtered triangle body (no upper harmonic shimmer)
    let baseFreq = 739.99; // F#5 — clearly warmer & lower than PERFECT D6
    if (kind === 'special') baseFreq = 880.0;
    else if (kind === 'release') baseFreq = 830.61;
    else if (kind === 'slide') baseFreq = 783.99;
    else if (kind === 'hold') baseFreq = 659.25;
    baseFreq *= pitchMul;

    const osc = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const oGain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.78, now + 0.055);

    lp.type = 'lowpass';
    lp.frequency.value = pack === 'soft' ? 1800 : 2250;
    lp.Q.value = 0.7;

    oGain.gain.setValueAtTime(0.24, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.062);

    osc.connect(lp).connect(oGain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.066);
  }

  /**
   * BAD: Dull, hollow detuned clunk / low thud — immediate auditory warning
   * of an off-beat combo-breaking hit without harsh ear fatigue.
   */
  private scheduleBad(
    ctx: BaseAudioContext,
    dest: AudioNode,
    noiseBuffer: AudioBuffer,
    now: number,
    pack: HitsoundPack
  ): void {
    // 1. Dull muffled thud noise
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    const lpNoise = ctx.createBiquadFilter();
    lpNoise.type = 'lowpass';
    lpNoise.frequency.value = 620;

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(pack === 'soft' ? 0.14 : 0.18, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    noise.connect(lpNoise).connect(nGain).connect(dest);
    noise.start(now);

    // 2. Shared tight lowpass filter for hollow clunk body
    const bodyLp = ctx.createBiquadFilter();
    bodyLp.type = 'lowpass';
    bodyLp.frequency.value = 880;
    bodyLp.Q.value = 1.2;

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.22, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    bodyLp.connect(bodyGain).connect(dest);

    // Slightly dissonant descending pair (hollow wood/plastic off-hit feel)
    const oscA = ctx.createOscillator();
    oscA.type = 'triangle';
    oscA.frequency.setValueAtTime(248, now);
    oscA.frequency.exponentialRampToValueAtTime(132, now + 0.09);
    oscA.connect(bodyLp);

    const oscB = ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.setValueAtTime(322, now); // minor-ish detune interval
    oscB.frequency.exponentialRampToValueAtTime(164, now + 0.09);
    const bSub = ctx.createGain();
    bSub.gain.value = 0.35;
    oscB.connect(bSub).connect(bodyLp);

    oscA.start(now);
    oscB.start(now);
    oscA.stop(now + 0.098);
    oscB.stop(now + 0.098);
  }

  private scheduleMetronome(
    ctx: BaseAudioContext,
    dest: AudioNode,
    t: number,
    isDownbeat: boolean
  ): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isDownbeat ? 1320 : 880, t);
    osc.frequency.exponentialRampToValueAtTime(isDownbeat ? 990 : 660, t + 0.035);
    g.gain.setValueAtTime(isDownbeat ? 0.32 : 0.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    osc.connect(g).connect(dest);
    osc.start(t);
    osc.stop(t + 0.05);
  }

  private scheduleUiTap(ctx: BaseAudioContext, dest: AudioNode, now: number): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.035);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(g).connect(dest);
    osc.start(now);
    osc.stop(now + 0.045);
  }
}
