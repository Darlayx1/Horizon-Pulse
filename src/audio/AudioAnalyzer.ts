/**
 * Client-side Multi-Band Spectral Audio Analyzer & MIR Engine for Horizon Pulse:
 * - Generates high-resolution waveform peak array for smooth timeline rendering
 * - Performs fast Radix-2 Cooley-Tukey STFT (log-compressed 4-band spectral flux)
 * - Tracks melodic pitch contour, harmonic sustain duration, glide sweeps, and cymbal crashes
 * - Estimates BPM (68..200 BPM) via multi-band onset autocorrelation + octave disambiguation
 * - Estimates First-Beat Offset (ms) aligned to strongest periodic bass+melody downbeat
 * - Segments song structure into Intro / Verse / Build-up / Chorus / Bridge / Outro + motif recurrence
 */

import type {
  AudioAnalysisResult,
  DeepAudioFeatures,
  MusicalOnsetEvent,
  MusicalSectionKind,
  SongSectionSegment,
  WaveformData,
} from '../types/editor';
import type { ChartNote } from '../types/chart';

const FFT_SIZE = 512;
const FFT_HALF = FFT_SIZE >> 1;

// Precomputed Hann window & bit-reversal table for ultra-fast zero-alloc STFT
const HANN_WINDOW = new Float32Array(FFT_SIZE);
const BIT_REV = new Uint16Array(FFT_SIZE);
const COS_TABLE = new Float32Array(FFT_HALF);
const SIN_TABLE = new Float32Array(FFT_HALF);

(function initFftTables() {
  const bits = Math.round(Math.log2(FFT_SIZE));
  for (let i = 0; i < FFT_SIZE; i++) {
    HANN_WINDOW[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
    let r = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    BIT_REV[i] = r;
  }
  for (let i = 0; i < FFT_HALF; i++) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    COS_TABLE[i] = Math.cos(angle);
    SIN_TABLE[i] = Math.sin(angle);
  }
})();

/**
 * In-place Radix-2 Cooley-Tukey FFT on pre-allocated length-512 Float32Arrays.
 */
function fft512(re: Float32Array, im: Float32Array): void {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = BIT_REV[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    for (let i = 0; i < FFT_SIZE; i += size) {
      for (let j = 0; j < half; j++) {
        const tw = j * step;
        const wr = COS_TABLE[tw];
        const wi = SIN_TABLE[tw];
        const k = i + j + half;
        const tRe = wr * re[k] - wi * im[k];
        const tIm = wr * im[k] + wi * re[k];
        const uRe = re[i + j];
        const uIm = im[i + j];
        re[i + j] = uRe + tRe;
        im[i + j] = uIm + tIm;
        re[k] = uRe - tRe;
        im[k] = uIm - tIm;
      }
    }
  }
}

function percentile(values: Float32Array, p: number): number {
  if (values.length === 0) return 0;
  const stride = Math.max(1, Math.floor(values.length / 2048));
  const sample: number[] = [];
  for (let i = 0; i < values.length; i += stride) {
    sample.push(values[i]);
  }
  sample.sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sample.length - 1, Math.floor(sample.length * p)));
  return sample[idx];
}

export function extractWaveform(buffer: AudioBuffer, binsPerSecond = 80): WaveformData {
  const durationSec = buffer.duration;
  const totalBins = Math.max(1, Math.ceil(durationSec * binsPerSecond));
  const peaks = new Float32Array(totalBins);
  const sr = buffer.sampleRate;
  const numCh = buffer.numberOfChannels;
  const ch0 = buffer.getChannelData(0);
  const ch1 = numCh > 1 ? buffer.getChannelData(1) : null;

  let globalMax = 0.0001;
  for (let b = 0; b < totalBins; b++) {
    const start = Math.floor((b * sr) / binsPerSecond);
    const end = Math.min(ch0.length, Math.max(start + 1, Math.floor(((b + 1) * sr) / binsPerSecond)));
    const step = Math.max(1, Math.floor((end - start) / 48));
    let peak = 0;
    for (let i = start; i < end; i += step) {
      const v = ch1 ? Math.abs((ch0[i] + ch1[i]) * 0.5) : Math.abs(ch0[i]);
      if (v > peak) peak = v;
    }
    peaks[b] = peak;
    if (peak > globalMax) globalMax = peak;
  }

  for (let b = 0; b < totalBins; b++) {
    peaks[b] = Math.min(1, peaks[b] / globalMax);
  }

  return {
    peaks,
    binsPerSecond,
    durationMs: Math.round(durationSec * 1000),
  };
}

/**
 * Extracts deep musical & spectral features across the full duration of an AudioBuffer
 * using 4-band log-compressed STFT spectral flux, pitch-contour tracking, harmonic sustain
 * estimation, and 4-bar structural/motif segmentation.
 */
export function extractDeepAudioFeatures(
  buffer: AudioBuffer,
  existingWaveform?: WaveformData
): DeepAudioFeatures {
  const waveform = existingWaveform ?? extractWaveform(buffer, 80);
  const durationMs = Math.max(1000, Math.round(buffer.duration * 1000));
  const origSr = buffer.sampleRate || 44100;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;

  // Decimate stereo->mono down to ~22kHz so FFT_SIZE=512 yields crisp ~43Hz/bin melodic resolution
  const decimate = origSr >= 40000 ? 2 : 1;
  const effSr = origSr / decimate;
  const monoLen = Math.floor(ch0.length / decimate);
  const mono = new Float32Array(monoLen);
  if (decimate === 2) {
    if (ch1) {
      for (let i = 0; i < monoLen; i++) {
        const idx = i << 1;
        const s0 = (ch0[idx] + ch1[idx]) * 0.5;
        const s1 = idx + 1 < ch0.length ? (ch0[idx + 1] + ch1[idx + 1]) * 0.5 : s0;
        mono[i] = (s0 + s1) * 0.5;
      }
    } else {
      for (let i = 0; i < monoLen; i++) {
        const idx = i << 1;
        const s0 = ch0[idx];
        const s1 = idx + 1 < ch0.length ? ch0[idx + 1] : s0;
        mono[i] = (s0 + s1) * 0.5;
      }
    }
  } else if (ch1) {
    for (let i = 0; i < monoLen; i++) {
      mono[i] = (ch0[i] + ch1[i]) * 0.5;
    }
  } else {
    mono.set(ch0.subarray(0, monoLen));
  }

  const targetFrameRate = 50; // ~20ms hop (sub-frame parabolic interpolation achieves ~2-3ms precision)
  const hop = Math.max(64, Math.round(effSr / targetFrameRate));
  const frameRate = effSr / hop; // Exact hop-derived frame rate eliminates cumulative drift
  const windowCenterMs = ((FFT_SIZE * 0.5) / effSr) * 1000;
  const totalFrames = Math.max(1, Math.floor(Math.max(0, monoLen - FFT_SIZE) / hop) + 1);
  const binHz = effSr / FFT_SIZE;

  const bassEnd = Math.max(2, Math.min(FFT_HALF - 1, Math.round(180 / binHz)));
  const midEnd = Math.max(bassEnd + 1, Math.min(FFT_HALF - 1, Math.round(900 / binHz)));
  const melodyEnd = Math.max(midEnd + 1, Math.min(FFT_HALF - 1, Math.round(4000 / binHz)));
  const pitchStart = Math.max(2, Math.round(160 / binHz));
  const pitchEnd = Math.max(pitchStart + 4, Math.min(FFT_HALF - 1, Math.round(3600 / binHz)));

  // Precompute log2 frequency weights for perceptual melodic pitch height
  const logBinPos = new Float32Array(FFT_HALF);
  for (let b = 1; b < FFT_HALF; b++) {
    logBinPos[b] = Math.log2(b * binHz);
  }

  const energyCurve = new Float32Array(totalFrames);
  const brightnessCurve = new Float32Array(totalFrames);
  const rawPitchCurve = new Float32Array(totalFrames);
  const melodyBandEnergy = new Float32Array(totalFrames);

  const bassFlux = new Float32Array(totalFrames);
  const midFlux = new Float32Array(totalFrames);
  const melodyFlux = new Float32Array(totalFrames);
  const highFlux = new Float32Array(totalFrames);
  const totalFlux = new Float32Array(totalFrames);

  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const prevLogMag = new Float32Array(FFT_HALF);

  let maxEnergy = 0.0001;

  for (let f = 0; f < totalFrames; f++) {
    const start = f * hop;
    let sumSq = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = start + i < monoLen ? mono[start + i] : 0;
      sumSq += s * s;
      re[i] = s * HANN_WINDOW[i];
      im[i] = 0;
    }
    const rms = Math.sqrt(sumSq / FFT_SIZE);
    energyCurve[f] = rms;
    if (rms > maxEnergy) maxEnergy = rms;

    fft512(re, im);

    let bFlux = 0;
    let mFlux = 0;
    let melFlux = 0;
    let hFlux = 0;

    let lowMidPow = 0;
    let highMelPow = 0;
    let pitchNum = 0;
    let pitchDen = 0;
    let peakMag = 0;
    let peakBin = pitchStart;

    for (let b = 1; b < FFT_HALF; b++) {
      const mag = Math.hypot(re[b], im[b]) / FFT_HALF;
      const logMag = Math.log(1 + 24 * mag);
      const diff = logMag - prevLogMag[b];
      const posDiff = diff > 0 ? diff : 0;
      prevLogMag[b] = logMag;

      if (b <= bassEnd) {
        bFlux += posDiff;
        lowMidPow += mag;
      } else if (b <= midEnd) {
        mFlux += posDiff;
        lowMidPow += mag;
      } else if (b <= melodyEnd) {
        melFlux += posDiff;
        highMelPow += mag;
      } else {
        hFlux += posDiff;
        highMelPow += mag;
      }

      if (b >= pitchStart && b <= pitchEnd) {
        const w = mag * mag;
        pitchNum += logBinPos[b] * w;
        pitchDen += w;
        if (mag > peakMag) {
          peakMag = mag;
          peakBin = b;
        }
      }
    }

    bassFlux[f] = bFlux / Math.max(1, bassEnd);
    midFlux[f] = mFlux / Math.max(1, midEnd - bassEnd);
    melodyFlux[f] = melFlux / Math.max(1, melodyEnd - midEnd);
    highFlux[f] = hFlux / Math.max(1, FFT_HALF - melodyEnd);
    totalFlux[f] =
      bassFlux[f] * 0.27 + midFlux[f] * 0.23 + melodyFlux[f] * 0.35 + highFlux[f] * 0.15;

    melodyBandEnergy[f] = highMelPow;
    brightnessCurve[f] = highMelPow / Math.max(0.0001, lowMidPow + highMelPow);

    if (pitchDen > 1e-9) {
      // Blend spectral centroid (smooth harmonic center) with dominant peak (melody lead)
      const centroidLog = pitchNum / pitchDen;
      const peakLog = logBinPos[peakBin];
      rawPitchCurve[f] = centroidLog * 0.55 + peakLog * 0.45;
    } else {
      rawPitchCurve[f] = f > 0 ? rawPitchCurve[f - 1] : Math.log2(640);
    }
  }

  // Normalize energyCurve to [0..1]
  for (let f = 0; f < totalFrames; f++) {
    energyCurve[f] = Math.min(1, energyCurve[f] / maxEnergy);
  }

  // Normalize flux bands by 98th percentile so quiet and heavily-mastered tracks behave identically
  const normBand = (arr: Float32Array) => {
    const p98 = Math.max(0.001, percentile(arr, 0.985));
    for (let i = 0; i < arr.length; i++) {
      arr[i] = Math.min(1.5, arr[i] / p98);
    }
  };
  normBand(bassFlux);
  normBand(midFlux);
  normBand(melodyFlux);
  normBand(highFlux);
  normBand(totalFlux);

  // Robustly normalize melodic pitch curve [0..1] using 10th..90th percentile of audible frames
  const audiblePitches: number[] = [];
  for (let f = 0; f < totalFrames; f++) {
    if (energyCurve[f] > 0.06) audiblePitches.push(rawPitchCurve[f]);
  }
  audiblePitches.sort((a, b) => a - b);
  const pLow =
    audiblePitches.length > 10
      ? audiblePitches[Math.floor(audiblePitches.length * 0.08)]
      : Math.log2(260);
  const pHigh =
    audiblePitches.length > 10
      ? audiblePitches[Math.floor(audiblePitches.length * 0.92)]
      : Math.log2(2200);
  const pSpan = Math.max(0.6, pHigh - pLow);

  const pitchCurve = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    const norm = Math.max(0, Math.min(1, (rawPitchCurve[f] - pLow) / pSpan));
    // Gentle 3-frame smoothing preserves melodic leaps while removing single-frame noise
    pitchCurve[f] = f > 0 ? pitchCurve[f - 1] * 0.25 + norm * 0.75 : norm;
  }

  // Estimate BPM (68..200) via multi-band onset autocorrelation + octave preference
  const bpmEst = estimateBpmAndOffset(totalFlux, bassFlux, frameRate, durationMs, windowCenterMs);

  // Pick adaptive multi-band musical onsets across the entire track (start to finish!)
  const onsets = pickMusicalOnsets({
    totalFlux,
    bassFlux,
    midFlux,
    melodyFlux,
    highFlux,
    energyCurve,
    melodyBandEnergy,
    pitchCurve,
    frameRate,
    durationMs,
    windowCenterMs,
  });

  // Segment entire song into 4-bar structural blocks with motif recurrence detection
  const sections = segmentSongStructure({
    durationMs,
    bpm: bpmEst.bpm,
    offsetMs: bpmEst.offsetMs,
    energyCurve,
    brightnessCurve,
    pitchCurve,
    totalFlux,
    frameRate,
  });

  return {
    durationMs,
    sampleRate: origSr,
    estimatedBpm: bpmEst.bpm,
    estimatedOffsetMs: bpmEst.offsetMs,
    confidence: bpmEst.confidence,
    frameRate,
    energyCurve,
    brightnessCurve,
    pitchCurve,
    onsets,
    sections,
    waveform,
  };
}

function estimateBpmAndOffset(
  totalFlux: Float32Array,
  bassFlux: Float32Array,
  frameRate: number,
  durationMs: number,
  windowCenterMs = 0
): { bpm: number; offsetMs: number; confidence: number } {
  const totalFrames = totalFlux.length;
  // Combine bass + overall spectral flux for rock-solid tempo tracking
  const beatEnv = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    beatEnv[f] = totalFlux[f] * 0.6 + bassFlux[f] * 0.4;
  }

  // Analyze up to 90 seconds from center/body of the song for maximum rhythmic stability
  const maxAnalyzeFrames = Math.min(totalFrames, Math.round(frameRate * 90));
  const startFrame =
    totalFrames > maxAnalyzeFrames ? Math.floor((totalFrames - maxAnalyzeFrames) * 0.35) : 0;
  const endFrame = startFrame + maxAnalyzeFrames;

  const minBpm = 68;
  const maxBpm = 200;
  const minLag = Math.max(4, Math.floor((60 / maxBpm) * frameRate));
  const maxLag = Math.min(maxAnalyzeFrames - 1, Math.ceil((60 / minBpm) * frameRate));

  let bestLag = Math.round((60 / 120) * frameRate);
  let bestScore = -1;
  let totalCorr = 0;
  let corrCount = 0;

  const scores = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    const limit = endFrame - lag;
    for (let i = startFrame; i < limit; i++) {
      corr += beatEnv[i] * beatEnv[i + lag];
    }
    // Include 2x harmonic reinforcement (bar-level periodicity)
    let corr2 = 0;
    if (lag * 2 < maxAnalyzeFrames) {
      const lim2 = endFrame - lag * 2;
      for (let i = startFrame; i < lim2; i++) {
        corr2 += beatEnv[i] * beatEnv[i + lag * 2];
      }
      corr2 /= Math.max(1, lim2 - startFrame);
    }
    corr = corr / Math.max(1, limit - startFrame) + corr2 * 0.35;

    const candBpm = (60 * frameRate) / lag;
    // Perceptual tempo prior centered around 122 BPM (standard rhythm-game sweet spot)
    const octavePrior = Math.exp(-0.5 * Math.pow(Math.log2(candBpm / 122) / 0.48, 2));
    const weighted = corr * (0.72 + 0.42 * octavePrior);
    scores[lag] = weighted;
    totalCorr += weighted;
    corrCount++;
    if (weighted > bestScore) {
      bestScore = weighted;
      bestLag = lag;
    }
  }

  // Parabolic refinement around bestLag for sub-frame BPM precision
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = scores[bestLag - 1];
    const y1 = scores[bestLag];
    const y2 = scores[bestLag + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-8) {
      const shift = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
      refinedLag = bestLag + shift;
    }
  }

  const rawBpm = (60 * frameRate) / Math.max(1, refinedLag);
  const bpm = Math.max(60, Math.min(220, Math.round(rawBpm * 2) / 2));
  const meanCorr = totalCorr / Math.max(1, corrCount);
  const confidence = Math.max(0, Math.min(1, (bestScore / Math.max(1e-5, meanCorr) - 1) / 3));

  // Estimate Beat-1 Offset (ms) by aligning periodic beats across the track
  const beatMs = 60000 / bpm;
  let bestPhaseMs = 0;
  let bestPhaseScore = -1;
  const maxScanMs = Math.min(durationMs, 75_000);
  for (let phase = 0; phase < beatMs; phase += 4) {
    let score = 0;
    for (let t = phase; t < maxScanMs; t += beatMs) {
      const f = Math.round(((t - windowCenterMs) / 1000) * frameRate);
      if (f >= 0 && f < beatEnv.length) {
        score += beatEnv[f] + bassFlux[f] * 0.45;
        if (f > 0) score += beatEnv[f - 1] * 0.35;
        if (f + 1 < beatEnv.length) score += beatEnv[f + 1] * 0.35;
      }
    }
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhaseMs = phase;
    }
  }

  return {
    bpm,
    offsetMs: Math.round(bestPhaseMs),
    confidence,
  };
}

function pickMusicalOnsets(params: {
  totalFlux: Float32Array;
  bassFlux: Float32Array;
  midFlux: Float32Array;
  melodyFlux: Float32Array;
  highFlux: Float32Array;
  energyCurve: Float32Array;
  melodyBandEnergy: Float32Array;
  pitchCurve: Float32Array;
  frameRate: number;
  durationMs: number;
  windowCenterMs?: number;
}): MusicalOnsetEvent[] {
  const {
    totalFlux,
    bassFlux,
    midFlux,
    melodyFlux,
    highFlux,
    energyCurve,
    melodyBandEnergy,
    pitchCurve,
    frameRate,
    durationMs,
    windowCenterMs = 0,
  } = params;

  const totalFrames = totalFlux.length;
  const win = 12; // ±240ms adaptive threshold window
  const minGapFrames = 3; // >= 60ms minimum raw separation (supports 1/8th bursts in Master!)

  let globalMeanFlux = 0;
  for (let f = 0; f < totalFrames; f++) globalMeanFlux += totalFlux[f];
  globalMeanFlux /= Math.max(1, totalFrames);

  const noiseFloorEnergy = Math.max(0.015, percentile(energyCurve, 0.15) * 0.65);
  const fluxFloor = Math.max(0.04, globalMeanFlux * 0.42);

  const onsets: MusicalOnsetEvent[] = [];
  let lastOnsetFrame = -minGapFrames;

  for (let f = 2; f < totalFrames - 2; f++) {
    const val = totalFlux[f];
    if (val < fluxFloor || energyCurve[f] < noiseFloorEnergy) continue;

    // Local peak check (allow tie on right)
    if (val < totalFlux[f - 1] || val <= totalFlux[f + 1]) continue;

    // Compute local adaptive mean in [f-win .. f+win]
    const lo = Math.max(0, f - win);
    const hi = Math.min(totalFrames - 1, f + win);
    let localMean = 0;
    let localHighMean = 0;
    for (let k = lo; k <= hi; k++) {
      localMean += totalFlux[k];
      localHighMean += highFlux[k];
    }
    const count = hi - lo + 1;
    localMean /= count;
    localHighMean /= count;

    // Accept peak if it stands cleanly above local context OR has a crisp melodic/bass attack
    const strongLocal = val > localMean * 1.42 + 0.035;
    const strongMelody = melodyFlux[f] > localMean * 1.65 + 0.05 && val > localMean * 1.18;
    const strongBass = bassFlux[f] > localMean * 1.7 + 0.05 && val > localMean * 1.18;

    if (!(strongLocal || strongMelody || strongBass)) continue;

    if (f - lastOnsetFrame < minGapFrames) {
      // Keep the stronger of two very close candidate frames
      const prev = onsets[onsets.length - 1];
      if (prev && val > prev.strength) {
        onsets.pop();
      } else {
        continue;
      }
    }

    // Parabolic interpolation for sub-frame onset timestamp accuracy (~2-3ms)
    const y0 = totalFlux[f - 1];
    const y1 = totalFlux[f];
    const y2 = totalFlux[f + 1];
    const denom = y0 - 2 * y1 + y2;
    let subOffset = 0;
    if (Math.abs(denom) > 1e-6) {
      subOffset = Math.max(-0.45, Math.min(0.45, (0.5 * (y0 - y2)) / denom));
    }
    const timeMs = Math.max(
      0,
      Math.min(durationMs - 100, Math.round(((f + subOffset) / frameRate) * 1000 + windowCenterMs))
    );

    // Measure harmonic sustain duration & pitch glide movement after this onset
    const peakMel = Math.max(melodyBandEnergy[f], melodyBandEnergy[f + 1] ?? 0);
    const peakRms = energyCurve[f];
    const maxLookFrames = Math.min(totalFrames - 1 - f, Math.round(frameRate * 2.4));
    let sustainFrames = 0;
    for (let k = 2; k <= maxLookFrames; k++) {
      const idx = f + k;
      // Stop sustain if a strong new attack arrives
      if (k >= 5 && totalFlux[idx] > val * 0.72 && totalFlux[idx] > localMean * 1.55) {
        break;
      }
      const melRatio = peakMel > 1e-6 ? melodyBandEnergy[idx] / peakMel : 0;
      const rmsRatio = peakRms > 1e-6 ? energyCurve[idx] / peakRms : 0;
      if (melRatio < 0.36 && rmsRatio < 0.44) {
        break;
      }
      sustainFrames = k;
    }

    const sustainMs = Math.round((sustainFrames / frameRate) * 1000);
    const startPitch = pitchCurve[Math.min(totalFrames - 1, f + 1)];
    const endPitchIdx = Math.min(totalFrames - 1, f + Math.max(2, sustainFrames));
    const midPitchIdx = Math.min(totalFrames - 1, f + Math.max(1, Math.floor(sustainFrames * 0.5)));
    const glideDelta =
      sustainFrames >= 8
        ? (pitchCurve[endPitchIdx] - startPitch) * 0.7 +
          (pitchCurve[endPitchIdx] - pitchCurve[midPitchIdx]) * 0.3
        : 0;

    const isCrash =
      highFlux[f] > Math.max(0.58, localHighMean * 2.0) &&
      (bassFlux[f] > 0.42 || totalFlux[f] > 0.72);

    onsets.push({
      timeMs,
      strength: Math.min(1, val),
      bassStrength: Math.min(1, bassFlux[f]),
      midStrength: Math.min(1, midFlux[f]),
      melodyStrength: Math.min(1, melodyFlux[f]),
      highStrength: Math.min(1, highFlux[f]),
      pitchNorm: startPitch,
      sustainMs,
      glideDelta: Math.max(-1, Math.min(1, glideDelta)),
      isCrash,
      energy: energyCurve[f],
    });
    lastOnsetFrame = f;
  }

  return onsets;
}

function segmentSongStructure(params: {
  durationMs: number;
  bpm: number;
  offsetMs: number;
  energyCurve: Float32Array;
  brightnessCurve: Float32Array;
  pitchCurve: Float32Array;
  totalFlux: Float32Array;
  frameRate: number;
}): SongSectionSegment[] {
  const {
    durationMs,
    bpm,
    offsetMs,
    energyCurve,
    brightnessCurve,
    pitchCurve,
    totalFlux,
    frameRate,
  } = params;

  const beatMs = 60000 / Math.max(40, bpm);
  const blockMs = beatMs * 16; // 4-bar musical phrases (16 beats)
  const rawBlocks: Array<{
    startMs: number;
    endMs: number;
    energy: number;
    brightness: number;
    fingerprint: Float32Array;
  }> = [];

  for (let start = Math.max(0, offsetMs); start < durationMs - beatMs * 2; start += blockMs) {
    const end = Math.min(durationMs, start + blockMs);
    const f0 = Math.max(0, Math.floor((start / 1000) * frameRate));
    const f1 = Math.min(energyCurve.length, Math.ceil((end / 1000) * frameRate));
    if (f1 <= f0) continue;

    let eSum = 0;
    let bSum = 0;
    for (let f = f0; f < f1; f++) {
      eSum += energyCurve[f];
      bSum += brightnessCurve[f];
    }
    const len = f1 - f0;

    // 16-bin rhythm + pitch fingerprint for motif recurrence detection
    const fp = new Float32Array(32);
    for (let bin = 0; bin < 16; bin++) {
      const bf0 = f0 + Math.floor((bin / 16) * len);
      const bf1 = Math.max(bf0 + 1, f0 + Math.floor(((bin + 1) / 16) * len));
      let fluxAcc = 0;
      let pitchAcc = 0;
      for (let f = bf0; f < bf1 && f < totalFlux.length; f++) {
        fluxAcc += totalFlux[f];
        pitchAcc += pitchCurve[f];
      }
      const c = Math.max(1, bf1 - bf0);
      fp[bin] = fluxAcc / c;
      fp[16 + bin] = pitchAcc / c;
    }

    rawBlocks.push({
      startMs: Math.round(start),
      endMs: Math.round(end),
      energy: eSum / len,
      brightness: bSum / len,
      fingerprint: fp,
    });
  }

  if (rawBlocks.length === 0) {
    return [
      {
        startMs: 0,
        endMs: durationMs,
        kind: 'chorus',
        energy: 0.65,
        brightness: 0.5,
        motifGroupId: 0,
        isRepeatClimax: false,
      },
    ];
  }

  // Ensure coverage starts cleanly at 0ms
  rawBlocks[0].startMs = 0;
  rawBlocks[rawBlocks.length - 1].endMs = durationMs;

  const sortedE = rawBlocks.map((b) => b.energy).sort((a, b) => a - b);
  const medianE = sortedE[Math.floor(sortedE.length * 0.5)] || 0.35;
  const highE = sortedE[Math.floor(sortedE.length * 0.72)] || medianE * 1.15;
  const lowE = sortedE[Math.floor(sortedE.length * 0.25)] || medianE * 0.7;

  const cosineSim = (a: Float32Array, b: Float32Array): number => {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    return dot / Math.max(1e-6, Math.sqrt(na * nb));
  };

  const segments: SongSectionSegment[] = [];
  const motifReps: Float32Array[] = [];
  const motifSeenChorus = new Set<number>();

  for (let i = 0; i < rawBlocks.length; i++) {
    const b = rawBlocks[i];
    const next = rawBlocks[i + 1];
    const pos = i / Math.max(1, rawBlocks.length - 1);

    let kind: MusicalSectionKind = 'verse';
    if (i === 0 && b.energy <= highE * 0.96 && rawBlocks.length >= 3) {
      kind = 'intro';
    } else if (i === rawBlocks.length - 1 && b.energy < highE * 0.94 && rawBlocks.length >= 3) {
      kind = 'outro';
    } else if (b.energy >= highE) {
      kind = 'chorus';
    } else if (next && next.energy >= highE && b.energy >= lowE * 0.85) {
      kind = 'buildup';
    } else if (pos > 0.48 && pos < 0.85 && b.energy <= lowE * 1.08) {
      kind = 'bridge';
    } else {
      kind = 'verse';
    }

    // Match 4-bar motif fingerprint against previous blocks
    let motifGroupId = -1;
    for (let m = 0; m < motifReps.length; m++) {
      if (cosineSim(b.fingerprint, motifReps[m]) >= 0.84) {
        motifGroupId = m;
        break;
      }
    }
    if (motifGroupId === -1) {
      motifGroupId = motifReps.length;
      motifReps.push(b.fingerprint);
    }

    let isRepeatClimax = false;
    if (kind === 'chorus') {
      if (motifSeenChorus.has(motifGroupId) || pos >= 0.62) {
        isRepeatClimax = true;
      }
      motifSeenChorus.add(motifGroupId);
    }

    segments.push({
      startMs: b.startMs,
      endMs: b.endMs,
      kind,
      energy: b.energy,
      brightness: b.brightness,
      motifGroupId,
      isRepeatClimax,
    });
  }

  return segments;
}

export function analyzeAudioBuffer(buffer: AudioBuffer): AudioAnalysisResult {
  const deep = extractDeepAudioFeatures(buffer);
  return {
    estimatedBpm: deep.estimatedBpm,
    estimatedOffsetMs: deep.estimatedOffsetMs,
    confidence: deep.confidence,
    onsetsMs: deep.onsets.map((o) => o.timeMs),
    waveform: deep.waveform,
  };
}

/**
 * Generates an ergonomic, musical Auto-Chart draft from basic audio analysis results
 * (used by ImportSongModal when only lightweight AudioAnalysisResult is available).
 */
export function generateAutoChartDraft(
  analysis: AudioAnalysisResult,
  bpm: number,
  offsetMs: number,
  density: 'relaxed' | 'standard' | 'intense' = 'standard'
): ChartNote[] {
  const beatMs = 60000 / Math.max(40, bpm);
  const snapDiv = density === 'intense' ? 4 : 2;
  const snapMs = beatMs / snapDiv;
  const minGapMs =
    density === 'relaxed'
      ? beatMs * 0.85
      : density === 'standard'
      ? beatMs * 0.45
      : beatMs * 0.24;

  const snappedTimes: number[] = [];
  for (const rawMs of analysis.onsetsMs) {
    if (rawMs < Math.max(300, offsetMs + beatMs * 0.75)) continue;
    const gridIdx = Math.round((rawMs - offsetMs) / snapMs);
    const t = Math.round(offsetMs + gridIdx * snapMs);
    if (t < 300 || t > analysis.waveform.durationMs - 450) continue;
    const prev = snappedTimes[snappedTimes.length - 1];
    if (prev !== undefined && t - prev < minGapMs) continue;
    snappedTimes.push(t);
  }

  const notes: ChartNote[] = [];
  let idCounter = 1;
  let currentLane = 1;
  let direction = 1;

  for (let i = 0; i < snappedTimes.length; i++) {
    const t = snappedTimes[i];
    const nextT = snappedTimes[i + 1] ?? analysis.waveform.durationMs;
    const gapBeats = (nextT - t) / beatMs;

    if (i > 0) {
      currentLane += direction;
      if (currentLane > 3) {
        currentLane = 2;
        direction = -1;
      } else if (currentLane < 0) {
        currentLane = 1;
        direction = 1;
      }
    }
    const lane = currentLane as 0 | 1 | 2 | 3;

    if (gapBeats >= 2.25 && i % 7 === 0) {
      const endLane = (lane <= 1 ? lane + 2 : lane - 2) as 0 | 1 | 2 | 3;
      const slideEnd = Math.round(t + Math.min(2.0, gapBeats - 0.5) * beatMs);
      notes.push({
        id: `auto-${idCounter++}`,
        type: 'slide',
        lane,
        timeMs: t,
        endTimeMs: slideEnd,
        points: [
          { timeMs: t, lane },
          { timeMs: slideEnd, lane: endLane },
        ],
      });
      currentLane = endLane;
      continue;
    }

    if (gapBeats >= 1.5 && i % 4 === 0) {
      const holdEnd = Math.round(t + Math.min(1.5, gapBeats - 0.5) * beatMs);
      notes.push({
        id: `auto-${idCounter++}`,
        type: 'hold',
        lane,
        timeMs: t,
        endTimeMs: holdEnd,
      });
      continue;
    }

    notes.push({
      id: `auto-${idCounter++}`,
      type: 'tap',
      lane,
      timeMs: t,
    });

    const beatPos = (t - offsetMs) / beatMs;
    const isBarDownbeat = Math.abs(beatPos % 4) < 0.08 || Math.abs(4 - (beatPos % 4)) < 0.08;
    if (isBarDownbeat && i > 2 && i % 3 === 0) {
      const pairLane = (lane < 2 ? 3 : 0) as 0 | 1 | 2 | 3;
      notes.push({
        id: `auto-${idCounter++}`,
        type: 'tap',
        lane: pairLane,
        timeMs: t,
      });
    }
  }

  return notes.sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
}
