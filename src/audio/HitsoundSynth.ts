/**
 * Ultra-low-latency procedural hitsound and metronome synthesizer using Web Audio API.
 * Produces crisp, pleasant, non-fatiguing rhythm game feedback sounds (tap, hold release, slide tick, metronome).
 */

import type { JudgmentGrade } from '../types/gameplay';

export class HitsoundSynth {
  private ctx: AudioContext;
  private gainNode: GainNode;
  private noiseBuffer: AudioBuffer;
  private enabled = true;

  constructor(ctx: AudioContext, initialVolume = 0.78) {
    this.ctx = ctx;
    this.gainNode = ctx.createGain();
    this.gainNode.gain.value = initialVolume;
    this.gainNode.connect(ctx.destination);

    // Pre-generate tiny crisp transient burst buffer for tactile click
    const len = Math.floor(ctx.sampleRate * 0.03);
    this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.18));
    }
  }

  setVolume(vol: number): void {
    this.gainNode.gain.setTargetAtTime(Math.max(0, Math.min(1, vol)), this.ctx.currentTime, 0.01);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  playHit(grade: JudgmentGrade, kind: 'tap' | 'hold' | 'slide' | 'release' = 'tap'): void {
    if (!this.enabled) return;
    if (grade === 'MISS') return;
    const now = this.ctx.currentTime;

    // Crisp transient click
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = grade === 'PERFECT' ? 3200 : grade === 'GREAT' ? 2300 : 1200;
    hp.Q.value = 1.6;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(grade === 'BAD' ? 0.12 : 0.22, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
    noise.connect(hp).connect(nGain).connect(this.gainNode);
    noise.start(now);

    // Warm pitched chime body
    const osc = this.ctx.createOscillator();
    const oGain = this.ctx.createGain();
    osc.type = kind === 'slide' ? 'triangle' : 'sine';

    let baseFreq = 880;
    if (kind === 'release') baseFreq = 1174.66; // D6 sparkling release confirmation!
    else if (kind === 'slide') baseFreq = 1046.5; // C6 silky slide chime
    else if (kind === 'hold') baseFreq = 783.99; // G5

    if (grade === 'GREAT') baseFreq *= 0.89;
    else if (grade === 'BAD') baseFreq *= 0.58;

    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * (kind === 'release' ? 1.25 : 0.72), now + 0.065);

    oGain.gain.setValueAtTime(grade === 'PERFECT' ? 0.28 : grade === 'GREAT' ? 0.2 : 0.12, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);

    osc.connect(oGain).connect(this.gainNode);
    osc.start(now);
    osc.stop(now + 0.08);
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
