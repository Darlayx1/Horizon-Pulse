import type { ChartData } from '../types/chart';
import type { GameplayResult, GameplayStats, JudgmentEvent, UserSettings } from '../types/gameplay';
import type { AudioEngine } from '../audio/AudioEngine';
import type { HorizonScene, ScenePerfMetrics } from '../engine3d/HorizonScene';
import { JudgmentEngine, mirrorChartData } from './JudgmentEngine';
import { TouchInputController } from './TouchInputController';

export interface GameplayCallbacks {
  onHudUpdate: (
    stats: ReturnType<JudgmentEngine['getStats']>,
    songTimeMs: number,
    durationMs: number,
    spectrumBars: Float32Array | undefined,
    beatEnergy: number,
    dt: number,
    perf: ScenePerfMetrics
  ) => void;
  onJudgment: (ev: JudgmentEvent) => void;
  onFinished: (result: GameplayResult) => void;
  onPausedChange: (paused: boolean) => void;
}

export class GameController {
  private scene: HorizonScene;
  private audio: AudioEngine;
  private settings: UserSettings;
  private cb: GameplayCallbacks;

  private rawChart: ChartData | null = null;
  private chart: ChartData | null = null;
  private judgment: JudgmentEngine | null = null;
  private input: TouchInputController | null = null;

  private running = false;
  private paused = false;
  private finished = false;
  private startFromMs = 0;

  // Pre-allocated real-time buffers (zero GC per frame across 120-240+ FPS sessions)
  private spectrumBars = new Float32Array(22);
  private statsBuffer: GameplayStats = {
    score: 0,
    combo: 0,
    maxCombo: 0,
    totalJudgments: 1,
    judgedCount: 0,
    comboProgressPct: 0,
    currentComboPct: 0,
    gameProgressPct: 0,
    liveGrade: 'D',
    accuracy: 100,
    counts: { PERFECT: 0, GREAT: 0, BAD: 0, MISS: 0 },
    fastCount: 0,
    lateCount: 0,
  };
  private sustainSparkAccum = 0;
  private vizAccum = 0;

  constructor(
    scene: HorizonScene,
    audio: AudioEngine,
    settings: UserSettings,
    callbacks: GameplayCallbacks
  ) {
    this.scene = scene;
    this.audio = audio;
    this.settings = settings;
    this.cb = callbacks;
  }

  updateSettings(settings: UserSettings): void {
    this.settings = settings;
    this.scene.notes.refreshSpeed(settings.noteSpeed);
    this.scene.notes.setNoteScale(settings.noteScale);
    this.scene.highway.setGlowIntensity(settings.laneGlowIntensity);
    this.input?.setConfig(settings.touchMargin, settings.keyBindings);
  }

  refreshInputLayout(): void {
    this.input?.refreshLayout();
  }

  start(chart: ChartData, touchSurface: HTMLElement, startFromMs = 0): void {
    this.stop();
    this.rawChart = chart;
    const activeChart = this.settings.mirrorMode ? mirrorChartData(chart) : chart;
    this.chart = activeChart;
    this.startFromMs = startFromMs;
    this.running = true;
    this.paused = false;
    this.finished = false;
    this.sustainSparkAccum = 0;
    this.vizAccum = 0;
    this.spectrumBars.fill(0);

    this.scene.applyBiome(activeChart.biome);
    this.scene.resetPerformanceGuard();
    this.scene.setMode('gameplay');
    this.scene.setPaused(false);
    this.scene.setComboTier(0);
    this.scene.setWorldSpeed(13 + (activeChart.bpm - 100) * 0.14);
    this.scene.highway.setGlowIntensity(this.settings.laneGlowIntensity);
    this.scene.highway.clearEffects();
    this.scene.notes.setNoteScale(this.settings.noteScale);

    this.judgment = new JudgmentEngine(activeChart, startFromMs, (ev) => {
      this.handleJudgmentFeedback(ev);
    });
    // Load the exact filtered & sorted active note list so Test Mode never renders ghost notes
    this.scene.loadChartNotes([...this.judgment.getActiveNotes()], this.settings.noteSpeed);
    this.scene.warmupPostFX();

    this.input = new TouchInputController(
      touchSurface,
      {
        getHighwayBounds: () => this.scene.getHighwayScreenBounds(),
        onDown: (pid, lane, laneFloat, eventPerfMs) => {
          if (!this.running || this.paused || !this.judgment) return;
          this.judgment.handlePointerDown(
            pid,
            lane,
            laneFloat,
            this.getEffectiveSongTimeMs(eventPerfMs)
          );
        },
        onMove: (pid, _lane, laneFloat, eventPerfMs) => {
          if (!this.running || this.paused || !this.judgment) return;
          this.judgment.handlePointerMove(pid, laneFloat, this.getEffectiveSongTimeMs(eventPerfMs));
        },
        onUp: (pid, _lane, eventPerfMs) => {
          if (!this.running || this.paused || !this.judgment) return;
          this.judgment.handlePointerUp(pid, this.getEffectiveSongTimeMs(eventPerfMs));
        },
        onLanePressVisual: (lane, pressed) => {
          this.scene.setLanePressed(lane, pressed);
        },
      },
      this.settings.touchMargin,
      this.settings.keyBindings
    );
    this.input.attach();

    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    // Start with a smooth 2.0s lead-in from start, or 1.4s lead-in from mid-song playtest,
    // compensating for user audioOffsetMs so visual lead-in duration is always consistent.
    const leadInMs = startFromMs <= 0 ? 2000 : 1400;
    const audioStartMs = startFromMs - leadInMs + this.settings.audioOffsetMs;
    const fadeInSec = startFromMs > 0 ? 0.06 : 0;
    this.audio.play(audioStartMs, 1.0, fadeInSec);

    this.scene.setFrameHooks(
      (dt, beatEnergy) => this.onFrame(dt, beatEnergy),
      () => this.audio.getBeatEnergy()
    );
  }

  pause(): void {
    if (!this.running || this.paused || this.finished) return;
    this.paused = true;
    this.audio.pause();
    this.input?.releaseAllInputs(false);
    this.scene.highway.clearPressed();
    this.scene.setPaused(true);
    this.cb.onPausedChange(true);
  }

  resume(): void {
    if (!this.running || !this.paused || this.finished) return;
    this.paused = false;
    this.audio.resume();
    this.scene.setPaused(false);
    this.cb.onPausedChange(false);
  }

  restart(touchSurface: HTMLElement): void {
    if (!this.rawChart) return;
    this.start(this.rawChart, touchSurface, this.startFromMs);
  }

  stop(): void {
    this.running = false;
    this.paused = false;
    this.finished = false;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.audio.stop();
    this.input?.detach();
    this.input = null;
    this.judgment = null;
    this.scene.setPaused(false);
    this.scene.notes.clear();
    this.scene.highway.clearPressed();
    this.scene.highway.clearEffects();
    this.scene.setFrameHooks(null, () => 0);
  }

  isPaused(): boolean {
    return this.paused;
  }

  private handleVisibilityChange = (): void => {
    if (document.hidden && this.settings.autoPauseOnBlur && this.running && !this.paused && !this.finished) {
      this.pause();
    }
  };

  /**
   * Returns effective gameplay song time in absolute audio milliseconds.
   * Note: `chart.offsetMs` is the Beat-1 grid anchor already baked into every `note.timeMs`
   * by the Editor, AI Composers, and Built-in charts — only `settings.audioOffsetMs` (device/BT calibration)
   * is subtracted here so Editor Mode, Test Mode, and Play Mode stay 100% in sync!
   */
  private getEffectiveSongTimeMs(atPerfMs?: number): number {
    return this.audio.getCurrentTimeMs(atPerfMs) - this.settings.audioOffsetMs;
  }

  private onFrame(dt: number, beatEnergy: number): void {
    if (!this.running || this.paused || this.finished || !this.judgment || !this.chart) return;
    const songTimeMs = this.getEffectiveSongTimeMs();

    this.judgment.updateTick(songTimeMs);
    this.scene.updateNotes(songTimeMs, this.judgment.getVisualStates());

    // Emit lightweight continuous sparks (~18 Hz) while actively holding Hold/Slide ribbons
    this.sustainSparkAccum += dt;
    if (this.sustainSparkAccum >= 0.055) {
      this.sustainSparkAccum = 0;
      const sustains = this.judgment.getActiveSustainLanes();
      for (let i = 0; i < sustains.length; i++) {
        this.scene.emitSustainSpark(sustains[i].laneFloat, sustains[i].kind);
      }
    }

    // Throttle HUD audio visualizer sampling to ~30 Hz (skipped completely when hidden)
    let spectrumForHud: Float32Array | undefined;
    if (this.settings.showVisualizer) {
      this.vizAccum += dt;
      if (this.vizAccum >= 0.032) {
        this.audio.getSpectrumBars(this.spectrumBars, this.vizAccum);
        this.vizAccum = 0;
        spectrumForHud = this.spectrumBars;
      }
    }

    const stats = this.judgment.fillStats(this.statsBuffer);
    const durationMs = Math.max(this.chart.durationMs, this.audio.getDurationMs());
    const perf = this.scene.getPerformanceMetrics();
    this.cb.onHudUpdate(stats, songTimeMs, durationMs, spectrumForHud, beatEnergy, dt, perf);

    if (this.judgment.isFinished(songTimeMs, durationMs)) {
      this.finished = true;
      const result = this.judgment.buildResult(false);
      this.audio.stop();
      this.input?.detach();
      this.scene.highway.clearPressed();
      this.cb.onFinished(result);
    }
  }

  private handleJudgmentFeedback(ev: JudgmentEvent): void {
    // 1. Color-matched 3D 5-layer hit burst effect & particles
    this.scene.triggerHitBurst(ev.lane, ev.grade, ev.noteVisualKind);

    // 2. Sync combo fever intensity into 3D rails & dynamic bloom
    const comboTier = ev.combo >= 100 ? 3 : ev.combo >= 50 ? 2 : ev.combo >= 25 ? 1 : 0;
    this.scene.setComboTier(comboTier);

    // 3. Crisp grade-differentiated pre-baked hitsound (PERFECT / GREAT / BAD)
    const soundKind =
      ev.phase === 'hold-release'
        ? 'release'
        : ev.noteType === 'slide'
        ? 'slide'
        : ev.noteType === 'hold'
        ? 'hold'
        : ev.noteVisualKind === 'special'
        ? 'special'
        : 'tap';
    this.audio.getHitsound().playHit(ev.grade, soundKind);

    // 4. Subtle mobile tactile haptic pulse (if supported & enabled)
    if (this.settings.hapticsEnabled && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        if (ev.grade === 'PERFECT') navigator.vibrate(8);
        else if (ev.grade === 'GREAT') navigator.vibrate(5);
        else if (ev.grade === 'BAD') navigator.vibrate([12, 20, 12]);
      } catch {
        // Ignore on unsupported browsers
      }
    }

    // 5. HUD feedback
    this.cb.onJudgment(ev);
  }
}
