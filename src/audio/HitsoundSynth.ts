/**
 * Ultra-low-latency procedural hitsound and metronome synthesizer using Web Audio API.
 * Produces distinct, unmistakable acoustic feedback for PERFECT, GREAT, and BAD hits
 * across tap, special/flick, hold, slide, and release note kinds, protected by a soft
 * DynamicsCompressor limiter so simultaneous 2-4 note chords stay crisp with zero clipping.
 */

import type { JudgmentGrade } from '../types/gameplay';

export type HitsoundKind = 'tap' | 'special' | 'hold' | 'slide' | 'release';

export class HitsoundSynth {
  private ctx: AudioContext;
  private gainNode: GainNode;
  private limiter: DynamicsCompressorNode;
  private noiseBuffer: AudioBuffer;
  private enabled = true;

  constructor(ctx: AudioContext, initialVolume = 0.78) {
    this.ctx = ctx;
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
    const len = Math.max(1, Math.floor(ctx.sampleRate * 0.045));
    this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.22));
    }
  }

  setVolume(vol: number): void {
    this.gainNode.gain.setTargetAtTime(Math.max(0, Math.min(1, vol)), this.ctx.currentTime, 0.01);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  playHit(grade: JudgmentGrade, kind: HitsoundKind = 'tap'): void {
    if (!this.enabled) return;
    if (grade === 'MISS') return;
    const now = this.ctx.currentTime;

    if (grade === 'PERFECT') {
      this.playPerfect(now, kind);
    } else if (grade === 'GREAT') {
      this.playGreat(now, kind);
    } else {
      this.playBad(now);
    }
  }

  /**
   * PERFECT: Crystalline rim-snap transient + bright clear harmonic chime + upper fifth/octave shimmer.
   */
  private playPerfect(now: number, kind: HitsoundKind): void {
    // 1. Crisp high-frequency percussive transient click
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = kind === 'special' ? 'highpass' : 'bandpass';
    bp.frequency.value = kind === 'special' ? 4800 : 4200;
    bp.Q.value = kind === 'special' ? 0.9 : 2.1;

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(kind === 'special' ? 0.26 : 0.24, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + (kind === 'special' ? 0.036 : 0.018));
    noise.connect(bp).connect(nGain).connect(this.gainNode);
    noise.start(now);

    // 2. Tactile arcade rim-snap (ultra-short pitch drop)
    const snap = this.ctx.createOscillator();
    const snapGain = this.ctx.createGain();
    snap.type = 'sine';
    snap.frequency.setValueAtTime(kind === 'special' ? 2350 : 1950, now);
    snap.frequency.exponentialRampToValueAtTime(920, now + 0.013);
    snapGain.gain.setValueAtTime(0.18, now);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
    snap.connect(snapGain).connect(this.gainNode);
    snap.start(now);
    snap.stop(now + 0.019);

    // 3. Fundamental luminous chime body
    let baseFreq = 1174.66; // D6 — crisp & bright
    if (kind === 'special') baseFreq = 1567.98; // G6 — electric flick sparkle
    else if (kind === 'release') baseFreq = 1396.91; // F6 — sparkling hold release
    else if (kind === 'slide') baseFreq = 1318.51; // E6 — silky slide tick
    else if (kind === 'hold') baseFreq = 1046.5; // C6 — solid hold catch

    const body = this.ctx.createOscillator();
    const bodyGain = this.ctx.createGain();
    body.type = kind === 'slide' ? 'triangle' : 'sine';
    body.frequency.setValueAtTime(baseFreq, now);
    body.frequency.exponentialRampToValueAtTime(
      baseFreq * (kind === 'release' || kind === 'special' ? 1.18 : 0.94),
      now + 0.068
    );
    bodyGain.gain.setValueAtTime(0.24, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.082);
    body.connect(bodyGain).connect(this.gainNode);
    body.start(now);
    body.stop(now + 0.086);

    // 4. Harmonic shimmer overtone (Perfect 5th or Octave) — unmistakable PERFECT signature
    const shimmer = this.ctx.createOscillator();
    const shimmerGain = this.ctx.createGain();
    shimmer.type = 'triangle';
    const ratio = kind === 'special' || kind === 'release' ? 2.0 : 1.5;
    shimmer.frequency.setValueAtTime(baseFreq * ratio, now);
    shimmer.frequency.exponentialRampToValueAtTime(
      baseFreq * ratio * (kind === 'special' ? 1.24 : 1.03),
      now + 0.075
    );
    shimmerGain.gain.setValueAtTime(kind === 'special' ? 0.14 : 0.11, now);
    shimmerGain.gain.exponentialRampToValueAtTime(0.001, now + 0.084);
    shimmer.connect(shimmerGain).connect(this.gainNode);
    shimmer.start(now);
    shimmer.stop(now + 0.088);
  }

  /**
   * GREAT: Warm, slightly muted wood/marimba pluck — rhythmic and pleasant,
   * deliberately lacking the crystalline upper shimmer of PERFECT.
   */
  private playGreat(now: number, kind: HitsoundKind): void {
    // 1. Softer mid-range transient tap
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2000;
    bp.Q.value = 1.1;

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.16, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
    noise.connect(bp).connect(nGain).connect(this.gainNode);
    noise.start(now);

    // 2. Warm lowpass-filtered triangle body (no upper harmonic shimmer)
    let baseFreq = 739.99; // F#5 — clearly warmer & lower than PERFECT D6
    if (kind === 'special') baseFreq = 880.0;
    else if (kind === 'release') baseFreq = 830.61;
    else if (kind === 'slide') baseFreq = 783.99;
    else if (kind === 'hold') baseFreq = 659.25;

    const osc = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const oGain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.78, now + 0.055);

    lp.type = 'lowpass';
    lp.frequency.value = 2250;
    lp.Q.value = 0.7;

    oGain.gain.setValueAtTime(0.24, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.062);

    osc.connect(lp).connect(oGain).connect(this.gainNode);
    osc.start(now);
    osc.stop(now + 0.066);
  }

  /**
   * BAD: Dull, hollow detuned clunk / low thud — immediate auditory warning
   * of an off-beat combo-breaking hit without harsh ear fatigue.
   */
  private playBad(now: number): void {
    // 1. Dull muffled thud noise
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const lpNoise = this.ctx.createBiquadFilter();
    lpNoise.type = 'lowpass';
    lpNoise.frequency.value = 620;

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.18, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    noise.connect(lpNoise).connect(nGain).connect(this.gainNode);
    noise.start(now);

    // 2. Shared tight lowpass filter for hollow clunk body
    const bodyLp = this.ctx.createBiquadFilter();
    bodyLp.type = 'lowpass';
    bodyLp.frequency.value = 880;
    bodyLp.Q.value = 1.2;

    const bodyGain = this.ctx.createGain();
    bodyGain.gain.setValueAtTime(0.22, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    bodyLp.connect(bodyGain).connect(this.gainNode);

    // Slightly dissonant descending pair (hollow wood/plastic off-hit feel)
    const oscA = this.ctx.createOscillator();
    oscA.type = 'triangle';
    oscA.frequency.setValueAtTime(248, now);
    oscA.frequency.exponentialRampToValueAtTime(132, now + 0.09);
    oscA.connect(bodyLp);

    const oscB = this.ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.setValueAtTime(322, now); // minor-ish detune interval
    oscB.frequency.exponentialRampToValueAtTime(164, now + 0.09);
    const bSub = this.ctx.createGain();
    bSub.gain.value = 0.35;
    oscB.connect(bSub).connect(bodyLp);

    oscA.start(now);
    oscB.start(now);
    oscA.stop(now + 0.098);
    oscB.stop(now + 0.098);
  }

  playMetronome(isDownbeat: boolean, atTime?: number): void {
    const t = atTime ?? this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isDownbeat ? 1320 : 880, t);
    osc.frequency.exponentialRampToValueAtTime(isDownbeat ? 990 : 660, t + 0.035);
    g.gain.setValueAtTime(isDownbeat ? 0.32 : 0.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    osc.connect(g).connect(this.gainNode);
    osc.start(t);
    osc.stop(t + 0.05);
  }

  playUiTap(): void {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.035);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(g).connect(this.gainNode);
    osc.start(now);
    osc.stop(now + 0.045);
  }
}
