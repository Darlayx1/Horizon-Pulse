import type { ChartData } from '../types/chart';
import type { GameplayResult, JudgmentEvent, UserSettings } from '../types/gameplay';
import type { AudioEngine } from '../audio/AudioEngine';
import type { HorizonScene } from '../engine3d/HorizonScene';
import { JudgmentEngine } from './JudgmentEngine';
import { TouchInputController } from './TouchInputController';

export interface GameplayCallbacks {
  onHudUpdate: (
    stats: ReturnType<JudgmentEngine['getStats']>,
    songTimeMs: number,
    durationMs: number,
    spectrumBars: Float32Array,
    beatEnergy: number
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

  private chart: ChartData | null = null;
  private judgment: JudgmentEngine | null = null;
  private input: TouchInputController | null = null;

  private running = false;
  private paused = false;
  private finished = false;
  private startFromMs = 0;

  // Pre-allocated real-time audio spectrum buffer (zero GC per frame)
  private spectrumBars = new Float32Array(22);
  private sustainSparkAccum = 0;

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
    this.scene.highway.setGlowIntensity(settings.laneGlowIntensity);
  }

  start(chart: ChartData, touchSurface: HTMLElement, startFromMs = 0): void {
    this.stop();
    this.chart = chart;
    this.startFromMs = startFromMs;
    this.running = true;
    this.paused = false;
    this.finished = false;
    this.sustainSparkAccum = 0;
    this.spectrumBars.fill(0);

    this.scene.applyBiome(chart.biome);
    this.scene.setMode('gameplay');
    this.scene.setComboTier(0);
    this.scene.setWorldSpeed(13 + (chart.bpm - 100) * 0.14);
    this.scene.highway.setGlowIntensity(this.settings.laneGlowIntensity);
    this.scene.loadChartNotes(chart.notes, this.settings.noteSpeed);

    this.judgment = new JudgmentEngine(chart, startFromMs, (ev) => {
      this.handleJudgmentFeedback(ev);
    });

    this.input = new TouchInputController(touchSurface, {
      getHighwayBounds: () => this.scene.getHighwayScreenBounds(),
      onDown: (pid, lane, laneFloat) => {
        if (!this.running || this.paused || !this.judgment) return;
        this.judgment.handlePointerDown(pid, lane, laneFloat, this.getEffectiveSongTimeMs());
      },
      onMove: (pid, _lane, laneFloat) => {
        if (!this.running || this.paused || !this.judgment) return;
        this.judgment.handlePointerMove(pid, laneFloat, this.getEffectiveSongTimeMs());
      },
      onUp: (pid) => {
        if (!this.running || this.paused || !this.judgment) return;
        this.judgment.handlePointerUp(pid, this.getEffectiveSongTimeMs());
      },
      onLanePressVisual: (lane, pressed) => {
        this.scene.setLanePressed(lane, pressed);
      },
    });
    this.input.attach();

    // Start with a smooth 2.0s lead-in when starting from 0, or 1.4s lead-in from mid-song playtest
    const leadInStart = startFromMs <= 0 ? -2000 : Math.max(-1400, startFromMs - 1400);
    this.audio.play(leadInStart, 1.0);

    this.scene.setFrameHooks(
      (dt, beatEnergy) => this.onFrame(dt, beatEnergy),
      () => this.audio.getBeatEnergy()
    );
  }

  pause(): void {
    if (!this.running || this.paused || this.finished) return;
    this.paused = true;
    this.audio.pause();
    this.scene.highway.clearPressed();
    this.cb.onPausedChange(true);
  }

  resume(): void {
    if (!this.running || !this.paused || this.finished) return;
    this.paused = false;
    this.audio.resume();
    this.cb.onPausedChange(false);
  }

  restart(touchSurface: HTMLElement): void {
    if (!this.chart) return;
    this.start(this.chart, touchSurface, this.startFromMs);
  }

  stop(): void {
    this.running = false;
    this.paused = false;
    this.finished = false;
    this.audio.stop();
    this.input?.detach();
    this.input = null;
    this.judgment = null;
    this.scene.notes.clear();
    this.scene.highway.clearPressed();
    this.scene.setFrameHooks(null, () => 0);
  }

  isPaused(): boolean {
    return this.paused;
  }

  private getEffectiveSongTimeMs(): number {
    const totalOffset = (this.chart?.offsetMs ?? 0) + this.settings.audioOffsetMs;
    return this.audio.getCurrentTimeMs() - totalOffset;
  }

  private onFrame(dt: number, beatEnergy: number): void {
    if (!this.running || this.paused || this.finished || !this.judgment || !this.chart) return;
    const songTimeMs = this.getEffectiveSongTimeMs();

    this.judgment.update(songTimeMs);
    this.scene.updateNotes(songTimeMs, this.judgment.getVisualStates());

    // Emit lightweight continuous sparks (~18 Hz) while actively holding Hold/Slide ribbons
    this.sustainSparkAccum += dt;
    if (this.sustainSparkAccum >= 0.055) {
      this.sustainSparkAccum = 0;
      const sustains = this.judgment.getActiveSustainLanes();
      for (const s of sustains) {
        this.scene.emitSustainSpark(s.laneFloat, s.kind);
      }
    }

    // Update real-time FFT spectrum bars for HUD mini audio visualizer
    this.audio.getSpectrumBars(this.spectrumBars);

    const stats = this.judgment.getStats();
    const durationMs = Math.max(this.chart.durationMs, this.audio.getDurationMs());
    this.cb.onHudUpdate(stats, songTimeMs, durationMs, this.spectrumBars, beatEnergy);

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

    // 2. Sync combo fever intensity into 3D rails, speed-streaks & dynamic bloom
    const comboTier = ev.combo >= 100 ? 3 : ev.combo >= 50 ? 2 : ev.combo >= 25 ? 1 : 0;
    this.scene.setComboTier(comboTier);

    // 3. Crisp grade-differentiated procedural hitsound (PERFECT / GREAT / BAD)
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
