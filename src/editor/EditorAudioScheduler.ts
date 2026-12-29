import {
  findSimultaneousNoteIds,
  resolveNoteVisualKind,
  type ChartData,
} from '../types/chart';
import type { JudgmentGrade } from '../types/gameplay';
import type { HitsoundKind } from '../audio/HitsoundSynth';

export interface EditorAudioTransport {
  isPlaying(): boolean;
  isPendingStart(): boolean;
  getPlaybackRate(): number;
  getAudioRenderTimeMs(): number;
  songMsToCtxTime(songMs: number): number;
  getHitsound(): {
    playMetronome(isDownbeat: boolean, atTime?: number): (() => void) | null;
    playHit(grade: JudgmentGrade, kind: HitsoundKind, atTime?: number): (() => void) | null;
  };
}

export interface EditorSchedulerConfig {
  metronomeEnabled: boolean;
  hitsoundPreview: boolean;
  liveRecordMode: boolean;
}

interface ScheduledHandle {
  endSongMs: number;
  cancel: () => void;
}

/**
 * Sample-accurate Web Audio Lookahead Scheduler for Horizon Pulse Track Editor.
 * Schedules Metronome ticks and Note Preview hitsounds directly onto `AudioContext.currentTime`
 * (~120ms ahead) so clicks & hitsounds share the exact hardware DAC path as the music track —
 * achieving 0ms rAF jitter at 0.5x..1.25x playback speeds and over Bluetooth headphones.
 */
export class EditorAudioScheduler {
  private audio: EditorAudioTransport;
  private getChart: () => ChartData;
  private getConfig: () => EditorSchedulerConfig;

  private readonly lookaheadWallMs: number;
  private readonly pollIntervalMs: number;

  private running = false;
  private timerId = 0;
  private scheduledUpToMs = -Infinity;
  private handles: ScheduledHandle[] = [];

  constructor(
    audio: EditorAudioTransport,
    getChart: () => ChartData,
    getConfig: () => EditorSchedulerConfig,
    lookaheadWallMs = 120,
    pollIntervalMs = 25
  ) {
    this.audio = audio;
    this.getChart = getChart;
    this.getConfig = getConfig;
    this.lookaheadWallMs = lookaheadWallMs;
    this.pollIntervalMs = pollIntervalMs;
  }

  start(fromSongMs: number): void {
    this.stop();
    this.running = true;
    this.scheduledUpToMs = fromSongMs - 0.5;
    this.tick();
    if (typeof window !== 'undefined') {
      this.timerId = window.setInterval(() => this.tick(), this.pollIntervalMs);
    }
  }

  /**
   * Cancels all future scheduled sounds and re-arms the lookahead cursor from `fromSongMs`.
   * Call on scrub, speed change, BPM/Offset change, note edit, or toggle change while playing.
   */
  reset(fromSongMs: number): void {
    this.cancelAllHandles();
    this.scheduledUpToMs = fromSongMs - 0.5;
    if (this.running) {
      this.tick();
    }
  }

  stop(): void {
    this.running = false;
    if (this.timerId && typeof window !== 'undefined') {
      window.clearInterval(this.timerId);
      this.timerId = 0;
    }
    this.cancelAllHandles();
    this.scheduledUpToMs = -Infinity;
  }

  isRunning(): boolean {
    return this.running;
  }

  tick(): void {
    if (!this.running || !this.audio.isPlaying() || this.audio.isPendingStart()) {
      return;
    }

    const nowRenderMs = this.audio.getAudioRenderTimeMs();
    this.pruneHandles(nowRenderMs);

    const rate = Math.max(0.25, this.audio.getPlaybackRate());
    const horizonMs = nowRenderMs + this.lookaheadWallMs * rate;
    const windowStartMs = Math.max(this.scheduledUpToMs, nowRenderMs - 12 * rate);
    if (horizonMs <= windowStartMs) {
      return;
    }

    const chart = this.getChart();
    const cfg = this.getConfig();
    const hitsound = this.audio.getHitsound();

    // 1. Sample-accurate Metronome clicks locked to chart.offsetMs + k * beatMs
    if (cfg.metronomeEnabled) {
      const beatMs = 60_000 / Math.max(30, chart.bpm);
      const firstIdx = Math.max(0, Math.ceil((windowStartMs + 0.001 - chart.offsetMs) / beatMs));
      const maxTime = Math.min(horizonMs, chart.durationMs);

      for (let k = firstIdx; ; k++) {
        const beatTimeMs = chart.offsetMs + k * beatMs;
        if (beatTimeMs > maxTime) break;
        if (beatTimeMs <= windowStartMs) continue;
        const atCtx = this.audio.songMsToCtxTime(beatTimeMs);
        const cancel = hitsound.playMetronome(k % 4 === 0, atCtx);
        if (cancel) {
          this.handles.push({ endSongMs: beatTimeMs + 90 * rate, cancel });
        }
      }
    }

    // 2. Sample-accurate Preview Hitsounds for Tap / Special / Hold / Slide events
    if (cfg.hitsoundPreview && !cfg.liveRecordMode) {
      const notes = chart.notes;
      const simIds = findSimultaneousNoteIds(notes);
      const dedup = new Set<string>();

      const scheduleNoteSound = (eventMs: number, kind: HitsoundKind) => {
        if (eventMs <= windowStartMs || eventMs > horizonMs) return;
        const key = `${Math.round(eventMs)}:${kind}`;
        if (dedup.has(key)) return;
        dedup.add(key);

        const atCtx = this.audio.songMsToCtxTime(eventMs);
        const cancel = hitsound.playHit('PERFECT', kind, atCtx);
        if (cancel) {
          this.handles.push({ endSongMs: eventMs + 120 * rate, cancel });
        }
      };

      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        if (n.timeMs > horizonMs) break;
        const endMs = n.endTimeMs ?? n.timeMs;
        if (endMs < windowStartMs) continue;

        const visualKind = resolveNoteVisualKind(n, simIds.has(n.id), i);
        const headKind: HitsoundKind =
          n.type === 'hold'
            ? 'hold'
            : n.type === 'slide'
            ? 'slide'
            : visualKind === 'special'
            ? 'special'
            : 'tap';

        scheduleNoteSound(n.timeMs, headKind);

        if (n.type === 'hold' && n.endTimeMs !== undefined) {
          scheduleNoteSound(n.endTimeMs, 'release');
        } else if (n.type === 'slide' && n.points && n.points.length >= 2) {
          for (let p = 1; p < n.points.length; p++) {
            scheduleNoteSound(n.points[p].timeMs, 'slide');
          }
        }
      }
    }

    this.scheduledUpToMs = horizonMs;
  }

  private pruneHandles(nowRenderMs: number): void {
    if (this.handles.length === 0) return;
    let write = 0;
    for (let i = 0; i < this.handles.length; i++) {
      if (this.handles[i].endSongMs >= nowRenderMs - 150) {
        this.handles[write++] = this.handles[i];
      }
    }
    this.handles.length = write;
  }

  private cancelAllHandles(): void {
    for (let i = 0; i < this.handles.length; i++) {
      this.handles[i].cancel();
    }
    this.handles.length = 0;
  }
}
