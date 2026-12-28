/**
 * Client-side Audio Analyzer for Imported Songs & Mobile Track Editor:
 * - Generates high-resolution waveform peak array for smooth timeline rendering
 * - Estimates BPM (65..195 BPM) via onset envelope autocorrelation
 * - Estimates First-Beat Offset (ms) aligned to strongest periodic downbeat
 * - Generates an editable Auto-Chart draft (Tap + Hold + Slide + Double) from detected musical onsets
 */

import type { AudioAnalysisResult, WaveformData } from '../types/editor';
import type { ChartNote, LaneIndex } from '../types/chart';

export function extractWaveform(buffer: AudioBuffer, binsPerSecond = 80): WaveformData {
  const durationSec = buffer.duration;
  const totalBins = Math.max(1, Math.ceil(durationSec * binsPerSecond));
  const peaks = new Float32Array(totalBins);
  const samplesPerBin = Math.max(1, Math.floor(buffer.sampleRate / binsPerSecond));
  const numCh = buffer.numberOfChannels;
  const ch0 = buffer.getChannelData(0);
  const ch1 = numCh > 1 ? buffer.getChannelData(1) : null;

  let globalMax = 0.0001;
  for (let b = 0; b < totalBins; b++) {
    const start = b * samplesPerBin;
    const end = Math.min(ch0.length, start + samplesPerBin);
    const step = Math.max(1, Math.floor((end - start) / 48));
    let peak = 0;
    for (let i = start; i < end; i += step) {
      const v = ch1 ? Math.abs((ch0[i] + ch1[i]) * 0.5) : Math.abs(ch0[i]);
      if (v > peak) peak = v;
    }
    peaks[b] = peak;
    if (peak > globalMax) globalMax = peak;
  }

  // Normalize to [0..1]
  for (let b = 0; b < totalBins; b++) {
    peaks[b] = Math.min(1, peaks[b] / globalMax);
  }

  return {
    peaks,
    binsPerSecond,
    durationMs: Math.round(durationSec * 1000),
  };
}

export function analyzeAudioBuffer(buffer: AudioBuffer): AudioAnalysisResult {
  const waveform = extractWaveform(buffer, 80);
  const frameRate = 100; // 10ms per frame
  const hop = Math.max(1, Math.floor(buffer.sampleRate / frameRate));
  const ch0 = buffer.getChannelData(0);
  const totalFrames = Math.floor(ch0.length / hop);

  // Compute RMS energy envelope
  const energy = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    const start = f * hop;
    let sumSq = 0;
    const step = Math.max(1, Math.floor(hop / 32));
    let count = 0;
    for (let i = start; i < start + hop && i < ch0.length; i += step) {
      const s = ch0[i];
      sumSq += s * s;
      count++;
    }
    energy[f] = Math.sqrt(sumSq / Math.max(1, count));
  }

  // Half-wave rectified spectral-flux-like onset strength (positive energy derivative)
  const onsetEnv = new Float32Array(totalFrames);
  for (let f = 1; f < totalFrames; f++) {
    const diff = energy[f] - energy[f - 1];
    onsetEnv[f] = diff > 0 ? diff : 0;
  }

  // Detect discrete onset peaks with adaptive local threshold
  const onsetsMs: number[] = [];
  const win = 16; // 160ms window
  const minGapFrames = 14; // >= 140ms between raw onsets
  let lastOnsetFrame = -minGapFrames;

  for (let f = win; f < totalFrames - win; f++) {
    const val = onsetEnv[f];
    if (val <= 0.008) continue;
    // Local maximum check
    if (val < onsetEnv[f - 1] || val < onsetEnv[f + 1]) continue;
    let localMean = 0;
    for (let k = f - win; k <= f + win; k++) localMean += onsetEnv[k];
    localMean /= win * 2 + 1;

    if (val > localMean * 1.95 && f - lastOnsetFrame >= minGapFrames) {
      onsetsMs.push(Math.round((f / frameRate) * 1000));
      lastOnsetFrame = f;
    }
  }

  // Autocorrelation on onset envelope to estimate BPM in [75..180]
  const analyzeFrames = Math.min(totalFrames, frameRate * 65);
  const minLag = Math.floor((60 / 180) * frameRate); // 180 BPM
  const maxLag = Math.ceil((60 / 75) * frameRate); // 75 BPM

  let bestLag = Math.round((60 / 120) * frameRate);
  let bestScore = -1;
  let totalCorr = 0;
  let corrCount = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    const limit = analyzeFrames - lag;
    for (let i = 0; i < limit; i++) {
      corr += onsetEnv[i] * onsetEnv[i + lag];
    }
    corr /= Math.max(1, limit);
    // Gentle prior favoring rhythmic sweet spot 95..155 BPM
    const candBpm = (60 * frameRate) / lag;
    const prior = candBpm >= 95 && candBpm <= 155 ? 1.15 : 0.92;
    const weighted = corr * prior;
    totalCorr += weighted;
    corrCount++;
    if (weighted > bestScore) {
      bestScore = weighted;
      bestLag = lag;
    }
  }

  const rawBpm = (60 * frameRate) / bestLag;
  const estimatedBpm = Math.round(rawBpm * 2) / 2; // Snap cleanly to 0.5 BPM increments
  const meanCorr = totalCorr / Math.max(1, corrCount);
  const confidence = Math.max(0, Math.min(1, (bestScore / Math.max(0.00001, meanCorr) - 1) / 3));

  // Estimate first-beat offset by finding phase (0..beatMs) maximizing onset energy alignment
  const beatMs = 60000 / estimatedBpm;
  let bestPhaseMs = 0;
  let bestPhaseScore = -1;
  const stepMs = 5;
  for (let phase = 0; phase < beatMs; phase += stepMs) {
    let score = 0;
    for (let t = phase; t < Math.min(waveform.durationMs, 45000); t += beatMs) {
      const f = Math.round((t / 1000) * frameRate);
      if (f >= 0 && f < onsetEnv.length) {
        score += onsetEnv[f];
        if (f > 0) score += onsetEnv[f - 1] * 0.5;
        if (f + 1 < onsetEnv.length) score += onsetEnv[f + 1] * 0.5;
      }
    }
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhaseMs = phase;
    }
  }

  return {
    estimatedBpm: Math.max(60, Math.min(220, estimatedBpm)),
    estimatedOffsetMs: Math.round(bestPhaseMs),
    confidence,
    onsetsMs,
    waveform,
  };
}

/**
 * Generates an ergonomic, musical Auto-Chart draft from audio analysis results,
 * snapped cleanly to the user's chosen BPM & Offset!
 */
export function generateAutoChartDraft(
  analysis: AudioAnalysisResult,
  bpm: number,
  offsetMs: number,
  density: 'relaxed' | 'standard' | 'intense' = 'standard'
): ChartNote[] {
  const beatMs = 60000 / Math.max(40, bpm);
  const snapDiv = density === 'intense' ? 4 : 2; // 1/4 beat or 1/2 beat
  const snapMs = beatMs / snapDiv;
  const minGapMs = density === 'relaxed' ? beatMs * 0.85 : density === 'standard' ? beatMs * 0.45 : beatMs * 0.24;

  // Quantize onsets to beat grid and deduplicate
  const snappedTimes: number[] = [];
  for (const rawMs of analysis.onsetsMs) {
    if (rawMs < offsetMs + beatMs * 1.5) continue;
    const gridIdx = Math.round((rawMs - offsetMs) / snapMs);
    const t = Math.round(offsetMs + gridIdx * snapMs);
    if (t < 400 || t > analysis.waveform.durationMs - 600) continue;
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

    // Smooth wave-like lane progression across 0..3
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
    const lane = currentLane as LaneIndex;

    // Sustained gap -> Slide or Hold
    if (gapBeats >= 2.25 && i % 7 === 0) {
      const endLane = (lane <= 1 ? lane + 2 : lane - 2) as LaneIndex;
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

    // Tap note
    notes.push({
      id: `auto-${idCounter++}`,
      type: 'tap',
      lane,
      timeMs: t,
    });

    // Periodic downbeat double note for simultaneous connector variety
    const beatPos = (t - offsetMs) / beatMs;
    const isBarDownbeat = Math.abs(beatPos % 4) < 0.08 || Math.abs(4 - (beatPos % 4)) < 0.08;
    if (isBarDownbeat && i > 2 && i % 3 === 0) {
      const pairLane = (lane < 2 ? 3 : 0) as LaneIndex;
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
