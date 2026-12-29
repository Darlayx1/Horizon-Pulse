/**
 * Sample-accurate, High-Refresh-Rate Web Audio Engine for Horizon Pulse.
 * Supports:
 * - Sub-millisecond PLL clock interpolation (performance.now + AudioContext.currentTime)
 *   for silky-smooth note scrolling at 120, 144, 165, 240, and 360 FPS with zero audio-quantum judder
 * - Negative lead-in time before t = 0 so notes smoothly approach the Perfect line before beat 1
 * - Arbitrary start position (crucial for Editor "Play from here" & 3D Playtest!)
 * - Playback rate adjustment (0.5x .. 1.25x for Track Editor)
 * - Bounded LRU decoded AudioBuffer cache (max 3 songs) to prevent mobile RAM bloat
 * - Per-frame deduplicated FFT sampling & precomputed spectrum bin tables
 */

import type { HitsoundPack } from '../types/gameplay';
import { HitsoundSynth } from './HitsoundSynth';

const MAX_CACHED_AUDIO_BUFFERS = 3;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private musicGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private hitsound: HitsoundSynth | null = null;

  private bufferCache = new Map<string, AudioBuffer>();
  private currentBuffer: AudioBuffer | null = null;
  private currentSource: AudioBufferSourceNode | null = null;

  private musicVolume = 0.85;
  private sfxVolume = 0.78;
  private hitsoundEnabled = true;
  private hitsoundPack: HitsoundPack = 'crystal';

  // Transport clock state + sub-millisecond PLL interpolator for >120 FPS displays
  private playing = false;
  private paused = false;
  private playbackRate = 1.0;
  private anchorCtxTime = 0;
  private anchorSongMs = 0;
  private pausedSongMs = 0;

  private pllPerfAnchorMs = 0;
  private pllSongAnchorMs = 0;
  private lastObservedCtxTime = -1;
  private lastReturnedSongMs = -Infinity;

  // Per-frame FFT deduplication & precomputed spectrum bin indices
  private lastFftSamplePerfMs = -1;
  private cachedBarLen = 0;
  private barStartBins = new Uint16Array(0);
  private barEndBins = new Uint16Array(0);

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicVolume;
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqBins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.musicGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      this.hitsound = new HitsoundSynth(this.ctx, this.sfxVolume, this.hitsoundPack);
      this.hitsound.setEnabled(this.hitsoundEnabled);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  getHitsound(): HitsoundSynth {
    this.ensureContext();
    return this.hitsound!;
  }

  setMusicVolume(vol: number): void {
    this.musicVolume = Math.max(0, Math.min(1, vol));
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(this.musicVolume, this.ctx.currentTime, 0.02);
    }
  }

  setSfxVolume(vol: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, vol));
    this.hitsound?.setVolume(this.sfxVolume);
  }

  setHitsoundEnabled(enabled: boolean): void {
    this.hitsoundEnabled = enabled;
    this.hitsound?.setEnabled(enabled);
  }

  setHitsoundPack(pack: HitsoundPack): void {
    this.hitsoundPack = pack;
    this.hitsound?.setPack(pack);
  }

  /**
   * Stores an AudioBuffer in the bounded LRU cache (max 3 songs) while preserving `currentBuffer`.
   */
  cacheBuffer(key: string, buffer: AudioBuffer): void {
    if (this.bufferCache.has(key)) {
      this.bufferCache.delete(key);
    }
    this.bufferCache.set(key, buffer);
    while (this.bufferCache.size > MAX_CACHED_AUDIO_BUFFERS) {
      let evicted = false;
      for (const [oldKey, oldBuf] of this.bufferCache.entries()) {
        if (oldKey !== key && oldBuf !== this.currentBuffer) {
          this.bufferCache.delete(oldKey);
          evicted = true;
          break;
        }
      }
      if (!evicted) break;
    }
  }

  getCacheSize(): number {
    return this.bufferCache.size;
  }

  async loadFromUrl(key: string, url: string): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(key);
    if (cached) {
      // Refresh LRU recency
      this.bufferCache.delete(key);
      this.bufferCache.set(key, cached);
      this.currentBuffer = cached;
      return cached;
    }
    const ctx = this.ensureContext();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Gagal memuat audio (${res.status}): ${url}`);
    const arr = await res.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arr);
    this.currentBuffer = decoded;
    this.cacheBuffer(key, decoded);
    return decoded;
  }

  async loadFromBlob(key: string, blob: Blob): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(key);
    if (cached) {
      this.bufferCache.delete(key);
      this.bufferCache.set(key, cached);
      this.currentBuffer = cached;
      return cached;
    }
    const ctx = this.ensureContext();
    const arr = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arr);
    this.currentBuffer = decoded;
    this.cacheBuffer(key, decoded);
    return decoded;
  }

  setCurrentBuffer(buffer: AudioBuffer): void {
    this.currentBuffer = buffer;
  }

  getCurrentBuffer(): AudioBuffer | null {
    return this.currentBuffer;
  }

  getDurationMs(): number {
    return this.currentBuffer ? Math.round(this.currentBuffer.duration * 1000) : 0;
  }

  /**
   * Starts playback at `startMs` (can be negative for gameplay lead-in, e.g. -2000ms).
   */
  play(startMs = 0, rate = 1.0, fadeInSec = 0): void {
    const ctx = this.ensureContext();
    this.stopSourceOnly();
    if (!this.currentBuffer || !this.musicGain) return;

    this.playbackRate = Math.max(0.25, Math.min(2.0, rate));
    const now = ctx.currentTime;
    const scheduleSafety = 0.04;

    const src = ctx.createBufferSource();
    src.buffer = this.currentBuffer;
    src.playbackRate.value = this.playbackRate;
    src.connect(this.musicGain);

    if (fadeInSec > 0) {
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setValueAtTime(0.001, now);
      this.musicGain.gain.linearRampToValueAtTime(this.musicVolume, now + fadeInSec);
    } else {
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setValueAtTime(this.musicVolume, now);
    }

    if (startMs < 0) {
      const leadSec = -startMs / 1000 / this.playbackRate;
      src.start(now + scheduleSafety + leadSec, 0);
      this.anchorCtxTime = now + scheduleSafety;
      this.anchorSongMs = startMs;
    } else {
      const offsetSec = Math.min(this.currentBuffer.duration, Math.max(0, startMs / 1000));
      src.start(now + scheduleSafety, offsetSec);
      this.anchorCtxTime = now + scheduleSafety;
      this.anchorSongMs = offsetSec * 1000;
    }

    // Initialize high-refresh PLL interpolator right at the scheduled audio anchor
    const initialSongMs = this.anchorSongMs + (now - this.anchorCtxTime) * 1000 * this.playbackRate;
    this.pllPerfAnchorMs = performance.now();
    this.pllSongAnchorMs = initialSongMs;
    this.lastObservedCtxTime = now;
    this.lastReturnedSongMs = initialSongMs;

    this.currentSource = src;
    this.playing = true;
    this.paused = false;
  }

  pause(): number {
    if (!this.playing) return this.pausedSongMs;
    this.pausedSongMs = this.getCurrentTimeMs();
    this.stopSourceOnly();
    this.playing = false;
    this.paused = true;
    return this.pausedSongMs;
  }

  resume(): void {
    if (!this.paused) return;
    this.play(this.pausedSongMs, this.playbackRate);
  }

  stop(): void {
    this.stopSourceOnly();
    this.playing = false;
    this.paused = false;
    this.pausedSongMs = 0;
    this.lastReturnedSongMs = -Infinity;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  isPaused(): boolean {
    return this.paused;
  }

  getPlaybackRate(): number {
    return this.playbackRate;
  }

  /**
   * Returns sub-millisecond monotonic song time in milliseconds.
   * Fuses `performance.now()` with `AudioContext.currentTime` via a gentle PLL so
   * high-refresh displays (120Hz / 144Hz / 165Hz / 240Hz+) glide smoothly between
   * Web Audio's 2.67–5.8ms render quanta while remaining locked to audio hardware time.
   */
  getCurrentTimeMs(): number {
    if (!this.playing || !this.ctx) {
      return this.pausedSongMs;
    }

    const ctxTime = this.ctx.currentTime;
    const perfNow = performance.now();
    const ctxSongMs = this.anchorSongMs + (ctxTime - this.anchorCtxTime) * 1000 * this.playbackRate;
    let estSongMs = this.pllSongAnchorMs + (perfNow - this.pllPerfAnchorMs) * this.playbackRate;

    if (ctxTime !== this.lastObservedCtxTime) {
      this.lastObservedCtxTime = ctxTime;
      const err = ctxSongMs - estSongMs;
      if (Math.abs(err) > 14) {
        // Large discontinuity (tab resume / OS audio buffer jump) -> snap cleanly
        estSongMs = ctxSongMs;
        this.pllSongAnchorMs = ctxSongMs;
        this.pllPerfAnchorMs = perfNow;
      } else {
        // Smooth PLL pull removes clock drift without introducing frame jitter
        const corrected = estSongMs + err * 0.28;
        estSongMs = corrected;
        this.pllSongAnchorMs = corrected;
        this.pllPerfAnchorMs = perfNow;
      }
    }

    // Enforce monotonic forward progress so notes never micro-jitter backwards by 0.1ms
    if (estSongMs < this.lastReturnedSongMs && this.lastReturnedSongMs - estSongMs < 20) {
      estSongMs = this.lastReturnedSongMs;
    }
    this.lastReturnedSongMs = estSongMs;
    return estSongMs;
  }

  private sampleFftOncePerFrame(): boolean {
    if (!this.playing || !this.analyser || !this.freqBins) return false;
    const now = performance.now();
    if (now - this.lastFftSamplePerfMs >= 16.0) {
      this.analyser.getByteFrequencyData(this.freqBins);
      this.lastFftSamplePerfMs = now;
    }
    return true;
  }

  /**
   * Returns normalized bass/beat energy [0..1] for subtle 3D horizon & atmosphere pulse.
   */
  getBeatEnergy(): number {
    if (!this.sampleFftOncePerFrame() || !this.freqBins) return 0;
    let sum = 0;
    const count = Math.min(12, this.freqBins.length);
    for (let i = 0; i < count; i++) sum += this.freqBins[i];
    return sum / (count * 255);
  }

  /**
   * Fills a pre-allocated Float32Array with smoothed logarithmic frequency bars [0..1]
   * for the real-time HUD Audio Visualizer (zero per-frame heap allocation, frame-rate independent).
   */
  getSpectrumBars(out: Float32Array, dt = 1 / 60): void {
    const n = out.length;
    if (!this.sampleFftOncePerFrame() || !this.freqBins) {
      const decay = Math.pow(0.84, dt * 60);
      for (let i = 0; i < n; i++) out[i] *= decay;
      return;
    }

    const binCount = this.freqBins.length; // 128 bins
    if (this.cachedBarLen !== n) {
      this.cachedBarLen = n;
      this.barStartBins = new Uint16Array(n);
      this.barEndBins = new Uint16Array(n);
      const usableBins = Math.floor(binCount * 0.74);
      for (let i = 0; i < n; i++) {
        const start = Math.floor(Math.pow(i / n, 1.4) * usableBins);
        const end = Math.max(start + 1, Math.floor(Math.pow((i + 1) / n, 1.4) * usableBins));
        this.barStartBins[i] = start;
        this.barEndBins[i] = Math.min(binCount, end);
      }
    }

    const attackRate = 1 - Math.exp(-dt * 48);
    const releaseRate = 1 - Math.exp(-dt * 15);

    for (let i = 0; i < n; i++) {
      const start = this.barStartBins[i];
      const end = this.barEndBins[i];
      let peak = 0;
      for (let b = start; b < end; b++) {
        const v = this.freqBins[b];
        if (v > peak) peak = v;
      }
      const target = Math.min(1, (peak / 255) * 1.18);
      const rate = target > out[i] ? attackRate : releaseRate;
      out[i] += (target - out[i]) * rate;
    }
  }

  private stopSourceOnly(): void {
    if (this.currentSource) {
      try {
        this.currentSource.onended = null;
        this.currentSource.stop();
        this.currentSource.disconnect();
      } catch {
        // Ignore already-stopped source
      }
      this.currentSource = null;
    }
  }
}
