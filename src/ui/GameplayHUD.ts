import type { ChartData, RankGrade } from '../types/chart';
import type { GameplayStats, JudgmentEvent, UserSettings } from '../types/gameplay';
import type { ScenePerfMetrics } from '../engine3d/HorizonScene';
import { computeRankGrade, RANK_THRESHOLDS } from '../gameplay/JudgmentEngine';

export interface GameplayHUDCallbacks {
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
  onQuit: () => void;
}

interface RankMilestone {
  label: string;
  thresholdPct: number;
  visualPct: number;
  tierClass: string;
}

/**
 * Piecewise-linear visual spacing so Rank divider ticks (C, B, A, A+, S)
 * stay spacious and readable on every landscape phone and desktop aspect ratio,
 * while lighting up at the exact mathematical Rank threshold!
 */
const RANK_MILESTONES: RankMilestone[] = [
  { label: 'C', thresholdPct: RANK_THRESHOLDS.C, visualPct: 30, tierClass: 'tier-c' },
  { label: 'B', thresholdPct: RANK_THRESHOLDS.B, visualPct: 48, tierClass: 'tier-b' },
  { label: 'A', thresholdPct: RANK_THRESHOLDS.A, visualPct: 66, tierClass: 'tier-a' },
  { label: 'A+', thresholdPct: RANK_THRESHOLDS['A+'], visualPct: 82, tierClass: 'tier-ap' },
  { label: 'S', thresholdPct: RANK_THRESHOLDS.S, visualPct: 95, tierClass: 'tier-s' },
];

export function mapProgressToVisualPct(pct: number): number {
  const clamped = Math.max(0, Math.min(100, pct));
  let prevReal = 0;
  let prevVis = 0;
  for (const m of RANK_MILESTONES) {
    if (clamped <= m.thresholdPct) {
      const span = Math.max(0.001, m.thresholdPct - prevReal);
      return prevVis + ((clamped - prevReal) / span) * (m.visualPct - prevVis);
    }
    prevReal = m.thresholdPct;
    prevVis = m.visualPct;
  }
  const tailSpan = Math.max(0.001, 100 - prevReal);
  return prevVis + ((clamped - prevReal) / tailSpan) * (100 - prevVis);
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function resolveDiffSlug(difficulty: string): string {
  const d = difficulty.trim().toLowerCase();
  if (d === 'easy') return 'easy';
  if (d === 'normal') return 'normal';
  if (d === 'hard') return 'hard';
  if (d === 'expert') return 'expert';
  return 'custom';
}

function rankTierClass(grade: RankGrade): string {
  switch (grade) {
    case 'S+':
    case 'S':
      return 'rank-s';
    case 'A+':
      return 'rank-ap';
    case 'A':
      return 'rank-a';
    case 'B':
      return 'rank-b';
    case 'C':
      return 'rank-c';
    default:
      return 'rank-d';
  }
}

export class GameplayHUD {
  private root: HTMLElement;
  private showFastLate: boolean;
  private showTimingMs: boolean;
  private showFpsCounter: boolean;
  private showVisualizer: boolean;
  private showFeverAura: boolean;

  private bgDimEl!: HTMLElement;
  private fpsBadgeEl!: HTMLElement;
  private scoreZerosEl!: HTMLElement;
  private scoreValEl!: HTMLElement;
  private scoreRowEl!: HTMLElement;
  private comboWrapEl!: HTMLElement;
  private comboNumEl!: HTMLElement;
  private feverVignetteEl!: HTMLElement;
  private judgeWordEl!: HTMLElement;
  private judgeSparklesEl!: HTMLElement;
  private biasTagEl!: HTMLElement;
  private progPctEl!: HTMLElement;
  private progFillEl!: HTMLElement;
  private rankCrestEl!: HTMLElement;
  private rankLetterEl!: HTMLElement;
  private milestoneEls: HTMLElement[] = [];
  private songTimeEl!: HTMLElement;
  private songBarFillEl!: HTMLElement;
  private pauseModal!: HTMLElement;

  // Real-time micro audio spectrum visualizer canvas
  private vizCanvas!: HTMLCanvasElement;
  private vizCtx!: CanvasRenderingContext2D;
  private vizGradient!: CanvasGradient;
  private vizPeaks = new Float32Array(18);

  // Dirty-check caches & zero-reflow dual-keyframe toggle flags
  private lastScoreStr = '';
  private lastProgInt = -1;
  private lastProgRatio = -1;
  private lastTimeStr = '';
  private lastSongBarRatio = -1;
  private lastCombo = -1;
  private lastComboTier = -1;
  private lastRankGrade: RankGrade = 'D';
  private lastFpsText = '';
  private milestoneReached: boolean[] = RANK_MILESTONES.map(() => false);

  private judgeAnimFlip = false;
  private sparkleAnimFlip = false;
  private comboAnimFlip = false;
  private scoreAnimFlip = false;
  private rankAnimFlip = false;

  constructor(
    container: HTMLElement,
    chart: ChartData,
    settings: UserSettings,
    isPlaytest: boolean,
    cb: GameplayHUDCallbacks
  ) {
    this.showFastLate = settings.showFastLate;
    this.showTimingMs = settings.showTimingMs;
    this.showFpsCounter = settings.showFpsCounter;
    this.showVisualizer = settings.showVisualizer;
    this.showFeverAura = settings.showFeverAura;

    const totalDurStr = formatClock(chart.durationMs);
    const diffSlug = resolveDiffSlug(chart.difficulty);

    const ticksHtml = RANK_MILESTONES.map(
      (m) => `<span class="hud-rank-tick" style="left:${m.visualPct}%"></span>`
    ).join('');

    const labelsHtml = RANK_MILESTONES.map(
      (m, idx) =>
        `<span class="hud-rank-label ${m.tierClass}" data-milestone-idx="${idx}" style="left:${m.visualPct}%">${m.label}</span>`
    ).join('');

    container.innerHTML = `
      <section class="screen gameplay-screen" id="gameplay-touch-surface">
        <!-- Optional Background Dim Scrim (controlled by Settings -> Background Dim 0..60%) -->
        <div id="hud-bg-dim" class="hud-bg-dim" style="opacity:${settings.backgroundDim}" aria-hidden="true"></div>

        <!-- Subtle Combo Fever Edge Aura (active at 50+ / 100+ combo, zero interference) -->
        <div id="hud-fever-vignette" class="hud-fever-vignette tier-0 ${settings.showFeverAura ? '' : 'hidden'}" aria-hidden="true"></div>

        <!-- TOP HUD ROW: STRICTLY 2 WINGS ONLY (Top-Left & Top-Right; Top-Center & Bottom-Left 100% CLEAR) -->
        <div class="hud-top">
          <!-- 1. TOP-LEFT WING: Diamond Rank Crest + Game Progress Gauge (C/B/A/A+/S) + 7-Digit Score -->
          <div class="hud-wing-left">
            <div id="hud-rank-crest" class="hud-rank-crest rank-d" aria-label="Live Rank">
              <div class="hud-rank-crest-bg"></div>
              <div class="hud-rank-crest-inner"></div>
              <span id="hud-rank-letter" class="hud-rank-letter">D</span>
            </div>

            <div class="hud-left-telemetry hud-wing-surface">
              <div class="hud-prog-meta-row">
                <span class="hud-micro-label">PROGRES</span>
                <div class="hud-rank-labels" aria-hidden="true">${labelsHtml}</div>
              </div>

              <div class="hud-progress-track">
                <div id="hud-prog-fill" class="hud-progress-fill">
                  <span class="hud-progress-sheen"></span>
                </div>
                <div class="hud-rank-ticks" aria-hidden="true">${ticksHtml}</div>
              </div>

              <div id="hud-score-row" class="hud-score-row">
                <div class="hud-score-group">
                  <span class="hud-score-tag">SCORE</span>
                  <div id="hud-score" class="hud-score-num">
                    <span id="hud-score-z" class="score-z">000000</span><span id="hud-score-v" class="score-v">0</span>
                  </div>
                </div>
                <span id="hud-prog-pct" class="hud-progress-pct mono">0%</span>
              </div>
            </div>
          </div>

          <!-- 2. TOP-RIGHT WING: Song Title + Difficulty + Level + Integrated Song Progress + Tactical Pause -->
          <div class="hud-wing-right-col">
            <div class="hud-wing-right hud-interactive">
              <div class="hud-right-track hud-wing-surface">
                <div class="hud-track-top-row">
                  <canvas id="hud-visualizer" class="hud-visualizer ${settings.showVisualizer ? '' : 'hidden'}" width="56" height="14" aria-hidden="true"></canvas>
                  <div class="hud-song-name" title="${this.esc(chart.title)}">${this.esc(chart.title)}</div>
                </div>

                <div class="hud-track-meta-row">
                  <span class="hud-diff-badge diff-${diffSlug}"><span>${this.esc(chart.difficulty)}</span></span>
                  <span class="hud-song-lv mono">LV.${chart.level}${settings.mirrorMode ? ' • MIRROR' : ''}${isPlaytest ? ' • TEST' : ''}</span>
                  <span class="hud-meta-sep" aria-hidden="true"></span>
                  <span id="hud-song-time" class="hud-song-prog-time mono">00:00 / ${totalDurStr}</span>
                </div>

                <!-- Integrated Hairline Song Progress Bar (compositor scaleX) -->
                <div class="hud-song-prog-track" aria-hidden="true">
                  <div id="hud-song-prog-fill" class="hud-song-prog-fill"></div>
                </div>
              </div>

              <button id="hud-btn-pause" class="hud-pause-btn" aria-label="Jeda">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
                  <rect x="5.5" y="4" width="4.4" height="16" rx="1"/>
                  <rect x="14.1" y="4" width="4.4" height="16" rx="1"/>
                </svg>
              </button>
            </div>

            <!-- Live High-Refresh FPS & Frame-Time Telemetry Badge -->
            <div id="hud-fps-badge" class="hud-fps-badge mono ${settings.showFpsCounter ? '' : 'hidden'}" aria-hidden="true">-- FPS</div>
          </div>
        </div>

        <!-- 3. LOWER-CENTER HIT FEEDBACK STAGE (Anchored right above Judgment Line so ahead runway stays 100% clear) -->
        <div id="hud-judge-stage" class="hud-judge-stage">
          <div id="hud-judge-sparkles" class="hud-judge-sparkles" aria-hidden="true">
            <span class="spark-flare"></span>
            <span class="spark-ring"></span>
            <svg class="spark-star s1" viewBox="0 0 24 24"><path d="M12 1l2.4 7.6L22 11l-7.6 2.4L12 21l-2.4-7.6L2 11l7.6-2.4z"/></svg>
            <svg class="spark-star s2" viewBox="0 0 24 24"><path d="M12 1l2.4 7.6L22 11l-7.6 2.4L12 21l-2.4-7.6L2 11l7.6-2.4z"/></svg>
            <svg class="spark-star s3" viewBox="0 0 24 24"><path d="M12 1l2.4 7.6L22 11l-7.6 2.4L12 21l-2.4-7.6L2 11l7.6-2.4z"/></svg>
            <svg class="spark-star s4" viewBox="0 0 24 24"><path d="M12 1l2.4 7.6L22 11l-7.6 2.4L12 21l-2.4-7.6L2 11l7.6-2.4z"/></svg>
          </div>
          <div id="hud-judge-word" class="hud-judge-word">PERFECT!</div>
          <div id="hud-bias-tag" class="hud-bias-tag"></div>
        </div>

        <!-- 4. RIGHT MARGIN FLOATING COMBO (Centered cleanly between Project SEKAI Highway Edge & Screen Edge) -->
        <div id="hud-floating-combo" class="hud-floating-combo tier-0" style="opacity:0">
          <div id="hud-combo-num" class="hud-combo-num">0</div>
          <div class="hud-combo-rule" aria-hidden="true"></div>
          <div class="hud-combo-label">COMBO</div>
        </div>

        <!-- Pause Modal -->
        <div id="hud-pause-modal" class="overlay-modal hidden hud-interactive">
          <div class="modal-card glass-panel hud-pause-card" style="max-width:360px;text-align:center">
            <div class="hud-pause-kicker">PAUSED</div>
            <h3 style="margin:0;font-family:var(--font-hud);font-size:21px;letter-spacing:0.04em">${this.esc(chart.title)}</h3>
            <p class="muted" style="margin:0;font-size:12px">${this.esc(chart.difficulty.toUpperCase())} • LV.${chart.level}</p>
            <button id="pause-resume" class="btn-primary full-w">▶ Lanjutkan</button>
            <button id="pause-restart" class="btn-glass full-w">↻ Ulangi Lagu</button>
            <button id="pause-quit" class="btn-danger full-w">
              ${isPlaytest ? '← Kembali ke Editor' : '← Kembali ke Daftar Lagu'}
            </button>
          </div>
        </div>
      </section>
    `;

    this.root = container.querySelector('#gameplay-touch-surface') as HTMLElement;
    this.bgDimEl = container.querySelector('#hud-bg-dim')!;
    this.fpsBadgeEl = container.querySelector('#hud-fps-badge')!;
    this.scoreZerosEl = container.querySelector('#hud-score-z')!;
    this.scoreValEl = container.querySelector('#hud-score-v')!;
    this.scoreRowEl = container.querySelector('#hud-score-row')!;
    this.comboWrapEl = container.querySelector('#hud-floating-combo')!;
    this.comboNumEl = container.querySelector('#hud-combo-num')!;
    this.feverVignetteEl = container.querySelector('#hud-fever-vignette')!;
    this.judgeWordEl = container.querySelector('#hud-judge-word')!;
    this.judgeSparklesEl = container.querySelector('#hud-judge-sparkles')!;
    this.biasTagEl = container.querySelector('#hud-bias-tag')!;
    this.progPctEl = container.querySelector('#hud-prog-pct')!;
    this.progFillEl = container.querySelector('#hud-prog-fill')!;
    this.rankCrestEl = container.querySelector('#hud-rank-crest')!;
    this.rankLetterEl = container.querySelector('#hud-rank-letter')!;
    this.songTimeEl = container.querySelector('#hud-song-time')!;
    this.songBarFillEl = container.querySelector('#hud-song-prog-fill')!;
    this.pauseModal = container.querySelector('#hud-pause-modal')!;

    this.milestoneEls = Array.from(container.querySelectorAll<HTMLElement>('[data-milestone-idx]'));

    this.vizCanvas = container.querySelector('#hud-visualizer') as HTMLCanvasElement;
    this.vizCtx = this.vizCanvas.getContext('2d')!;
    this.vizGradient = this.vizCtx.createLinearGradient(0, 0, this.vizCanvas.width, 0);
    this.vizGradient.addColorStop(0, '#38e8ff');
    this.vizGradient.addColorStop(0.55, '#fde047');
    this.vizGradient.addColorStop(1, '#fb7185');

    container.querySelector('#hud-btn-pause')?.addEventListener('click', cb.onPause);
    container.querySelector('#pause-resume')?.addEventListener('click', cb.onResume);
    container.querySelector('#pause-restart')?.addEventListener('click', cb.onRestart);
    container.querySelector('#pause-quit')?.addEventListener('click', cb.onQuit);
  }

  getTouchSurface(): HTMLElement {
    return this.root;
  }

  applySettings(settings: UserSettings): void {
    this.showFastLate = settings.showFastLate;
    this.showTimingMs = settings.showTimingMs;
    this.showFpsCounter = settings.showFpsCounter;
    this.showVisualizer = settings.showVisualizer;
    this.showFeverAura = settings.showFeverAura;
    this.bgDimEl.style.opacity = String(settings.backgroundDim);
    this.fpsBadgeEl.classList.toggle('hidden', !settings.showFpsCounter);
    this.vizCanvas.classList.toggle('hidden', !settings.showVisualizer);
    this.feverVignetteEl.classList.toggle('hidden', !settings.showFeverAura);
  }

  setComboAnchorX(normX: number): void {
    const pct = Math.max(77, Math.min(89, normX * 100));
    this.root.style.setProperty('--hud-combo-x', `${pct.toFixed(2)}%`);
  }

  setJudgeAnchorY(normY: number): void {
    const pct = Math.max(68, Math.min(75, normY * 100));
    this.root.style.setProperty('--hud-judge-y', `${pct.toFixed(2)}%`);
  }

  setPaused(paused: boolean): void {
    this.pauseModal.classList.toggle('hidden', !paused);
  }

  updateStats(
    stats: GameplayStats,
    songTimeMs: number,
    durationMs: number,
    spectrumBars?: Float32Array,
    _beatEnergy = 0,
    dt = 1 / 60,
    perf?: ScenePerfMetrics
  ): void {
    // 0. Live FPS & Frame-Time Telemetry Badge (updates only ~4x/sec when value changes)
    if (this.showFpsCounter && perf && perf.fps > 0) {
      const unlocked = perf.schedulerMode === 'unlocked' && perf.fps > perf.displayHz + 10;
      const fpsText = `${perf.fps} FPS • ${perf.frameTimeMs.toFixed(1)}ms${unlocked ? ' ⚡' : ''}`;
      if (fpsText !== this.lastFpsText) {
        this.lastFpsText = fpsText;
        this.fpsBadgeEl.textContent = fpsText;
        const tier = perf.fps >= 110 ? 'fps-ultra' : perf.fps >= 55 ? 'fps-smooth' : 'fps-low';
        this.fpsBadgeEl.className = `hud-fps-badge mono ${tier}`;
      }
    }

    // 1. 7-Digit Precision Score with muted leading zeros (zero reflow via dual-class pulse toggle)
    const scoreStr = String(stats.score).padStart(7, '0');
    if (scoreStr !== this.lastScoreStr) {
      this.lastScoreStr = scoreStr;
      const activeStr = String(stats.score);
      const zerosCount = Math.max(0, 7 - activeStr.length);
      this.scoreZerosEl.textContent = zerosCount > 0 ? '0'.repeat(zerosCount) : '';
      this.scoreValEl.textContent = activeStr;

      this.scoreAnimFlip = !this.scoreAnimFlip;
      this.scoreRowEl.className = this.scoreAnimFlip
        ? 'hud-score-row pulse-a'
        : 'hud-score-row pulse-b';
    }

    // 2. Game Progress percentage + compositor-only scaleX Rank gauge + Diamond Rank Crest
    const progInt = Math.round(stats.gameProgressPct);
    if (progInt !== this.lastProgInt) {
      this.lastProgInt = progInt;
      this.progPctEl.textContent = `${progInt}%`;
    }
    const visRatio = Math.round(mapProgressToVisualPct(stats.gameProgressPct) * 10) / 1000;
    if (visRatio !== this.lastProgRatio) {
      this.lastProgRatio = visRatio;
      this.progFillEl.style.transform = `scaleX(${visRatio})`;
    }

    const liveGrade = computeRankGrade(stats.gameProgressPct, false, false);
    if (liveGrade !== this.lastRankGrade) {
      this.lastRankGrade = liveGrade;
      this.rankLetterEl.textContent = liveGrade;
      this.rankAnimFlip = !this.rankAnimFlip;
      this.rankCrestEl.className = `hud-rank-crest ${rankTierClass(liveGrade)} ${
        this.rankAnimFlip ? 'rank-up-a' : 'rank-up-b'
      }`;
    }

    for (let i = 0; i < RANK_MILESTONES.length; i++) {
      const reached = stats.gameProgressPct >= RANK_MILESTONES[i].thresholdPct;
      if (reached !== this.milestoneReached[i]) {
        this.milestoneReached[i] = reached;
        this.milestoneEls[i]?.classList.toggle('reached', reached);
      }
    }

    // 3. Integrated Song Progress clock & compositor-only scaleX hairline fill
    const clampedMs = Math.max(0, Math.min(durationMs, songTimeMs));
    const timeStr = `${formatClock(clampedMs)} / ${formatClock(durationMs)}`;
    if (timeStr !== this.lastTimeStr) {
      this.lastTimeStr = timeStr;
      this.songTimeEl.textContent = timeStr;
    }
    const songRatio =
      Math.round(Math.max(0, Math.min(1, clampedMs / Math.max(1, durationMs))) * 1000) / 1000;
    if (songRatio !== this.lastSongBarRatio) {
      this.lastSongBarRatio = songRatio;
      this.songBarFillEl.style.transform = `scaleX(${songRatio})`;
    }

    // 4. Floating Combo Counter + Combo Fever Edge Aura
    if (stats.combo !== this.lastCombo) {
      this.lastCombo = stats.combo;
      if (stats.combo > 0) {
        this.comboNumEl.textContent = String(stats.combo);
        this.comboWrapEl.style.opacity = '1';
      } else {
        this.comboWrapEl.style.opacity = '0';
      }

      const tier = stats.combo >= 100 ? 3 : stats.combo >= 50 ? 2 : stats.combo >= 25 ? 1 : 0;
      if (tier !== this.lastComboTier) {
        this.lastComboTier = tier;
        this.comboWrapEl.className = `hud-floating-combo tier-${tier}`;
        if (this.showFeverAura) {
          this.feverVignetteEl.className = `hud-fever-vignette tier-${tier}`;
        }
      }
    }

    // 5. Micro Real-Time Audio Visualizer Spectrum Strip (throttled ~30Hz by GameController)
    if (this.showVisualizer && spectrumBars) {
      this.renderVisualizer(spectrumBars, dt);
    }
  }

  /**
   * Zero-reflow judgment popup using dual-keyframe CSS class alternation (0 offsetWidth reads!).
   */
  showJudgment(ev: JudgmentEvent): void {
    const displayWord = ev.grade === 'PERFECT' ? 'PERFECT!' : ev.grade;

    this.judgeAnimFlip = !this.judgeAnimFlip;
    this.judgeWordEl.textContent = displayWord;
    this.judgeWordEl.className = `hud-judge-word ${ev.grade} ${
      this.judgeAnimFlip ? 'pop-a' : 'pop-b'
    }`;

    // Prismatic light-slash + 4-point star burst for PERFECT!, clean cyan flare for GREAT
    if (ev.grade === 'PERFECT' || ev.grade === 'GREAT') {
      this.sparkleAnimFlip = !this.sparkleAnimFlip;
      this.judgeSparklesEl.className = `hud-judge-sparkles grade-${ev.grade.toLowerCase()} ${
        this.sparkleAnimFlip ? 'active-a' : 'active-b'
      }`;
    } else {
      this.judgeSparklesEl.className = 'hud-judge-sparkles';
    }

    // Snappy zero-reflow combo scale-bounce animation
    if (ev.combo > 0) {
      this.comboAnimFlip = !this.comboAnimFlip;
      this.comboNumEl.className = this.comboAnimFlip
        ? 'hud-combo-num bounce-a'
        : 'hud-combo-num bounce-b';
    }

    const roundedMs = Math.round(ev.deltaMs);
    const msStr = `${roundedMs >= 0 ? '+' : ''}${roundedMs}ms`;

    if (this.showFastLate && ev.bias !== 'EXACT') {
      this.biasTagEl.textContent = this.showTimingMs ? `${ev.bias} ${msStr}` : ev.bias;
      this.biasTagEl.className = `hud-bias-tag ${ev.bias}`;
    } else if (ev.phase === 'hold-release' && (ev.grade === 'PERFECT' || ev.grade === 'GREAT')) {
      this.biasTagEl.textContent = this.showTimingMs ? `RELEASE ${msStr}` : 'RELEASE +1';
      this.biasTagEl.className = 'hud-bias-tag RELEASE';
    } else if (this.showTimingMs && ev.grade !== 'MISS') {
      this.biasTagEl.textContent = msStr;
      this.biasTagEl.className = 'hud-bias-tag EXACT';
    } else {
      this.biasTagEl.textContent = '';
      this.biasTagEl.className = 'hud-bias-tag';
    }
  }

  private renderVisualizer(bars: Float32Array, dt: number): void {
    const ctx = this.vizCtx;
    const w = this.vizCanvas.width;
    const h = this.vizCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const n = Math.min(12, bars.length);
    const gap = 1.6;
    const barW = Math.max(2, (w - gap * (n - 1)) / n);
    const peakDecay = 1.65 * Math.max(0.016, dt);

    for (let i = 0; i < n; i++) {
      const srcIdx = Math.floor((i / n) * bars.length);
      const amp = Math.max(0.12, Math.min(1, bars[srcIdx]));
      this.vizPeaks[i] = Math.max(amp, this.vizPeaks[i] - peakDecay);

      const barH = Math.max(2, amp * (h - 3));
      const x = i * (barW + gap);
      const y = h - barH;

      ctx.fillStyle = this.vizGradient;
      ctx.fillRect(x, y, barW, barH);

      const peakY = Math.max(0.5, h - Math.max(2.5, this.vizPeaks[i] * (h - 3)) - 1.6);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.fillRect(x, peakY, barW, 1.2);
    }
  }

  private esc(s: string): string {
    return s.replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
    );
  }
}
