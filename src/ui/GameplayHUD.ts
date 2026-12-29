import type { ChartData, RankGrade } from '../types/chart';
import type { GameplayStats, JudgmentEvent } from '../types/gameplay';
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

  private scoreEl!: HTMLElement;
  private scoreBoxEl!: HTMLElement;
  private comboWrapEl!: HTMLElement;
  private comboNumEl!: HTMLElement;
  private judgeWordEl!: HTMLElement;
  private judgeSparklesEl!: HTMLElement;
  private biasTagEl!: HTMLElement;
  private progPctEl!: HTMLElement;
  private progFillEl!: HTMLElement;
  private rankPillEl!: HTMLElement;
  private milestoneEls: HTMLElement[] = [];
  private songTimeEl!: HTMLElement;
  private songBarFillEl!: HTMLElement;
  private pauseModal!: HTMLElement;

  // Real-time audio visualizer canvas with floating peak-hold dots
  private vizCanvas!: HTMLCanvasElement;
  private vizCtx!: CanvasRenderingContext2D;
  private vizGradient!: CanvasGradient;
  private vizPeaks = new Float32Array(22);

  // Dirty-check caches to minimize DOM mutations at 60 FPS
  private lastScoreStr = '';
  private lastProgInt = -1;
  private lastProgVisual = -1;
  private lastTimeStr = '';
  private lastSongBarPct = -1;
  private lastCombo = -1;
  private lastComboTier = -1;
  private lastRankGrade: RankGrade = 'D';
  private lastBeatRounded = -1;
  private milestoneReached: boolean[] = RANK_MILESTONES.map(() => false);

  constructor(
    container: HTMLElement,
    chart: ChartData,
    showFastLate: boolean,
    isPlaytest: boolean,
    cb: GameplayHUDCallbacks
  ) {
    this.showFastLate = showFastLate;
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
        <!-- TOP HUD ROW (Compact, Slim Obsidian Aurora Glass Modules) -->
        <div class="hud-top">
          <!-- 1. Top-Left: Compact Pause + Song Title + Tier Badge + Live Spectrum -->
          <div class="hud-song-pill hud-glass-card hud-interactive">
            <button id="hud-btn-pause" class="hud-pause-btn" aria-label="Jeda">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
                <rect x="6" y="4" width="4.2" height="16" rx="1.5"/>
                <rect x="13.8" y="4" width="4.2" height="16" rx="1.5"/>
              </svg>
            </button>
            <div class="hud-song-text">
              <div class="hud-song-name">${this.esc(chart.title)}</div>
              <div class="hud-song-meta">
                <span class="hud-diff-badge diff-${diffSlug}">${this.esc(chart.difficulty)}</span>
                <span class="hud-song-lv mono">Lv.${chart.level}${isPlaytest ? ' • TEST' : ''}</span>
              </div>
            </div>
            <canvas id="hud-visualizer" class="hud-visualizer" width="76" height="22" aria-hidden="true"></canvas>
          </div>

          <!-- 2. Top-Center: Slim PROGRES Bar + Live Rank Pill + Threshold Ticks -->
          <div class="hud-progress-wrap hud-glass-card">
            <div class="hud-progress-head">
              <span class="hud-progress-title">PROGRES</span>
              <span id="hud-rank-pill" class="hud-rank-pill rank-d">D</span>
              <span id="hud-prog-pct" class="hud-progress-pct mono">0%</span>
            </div>
            <div class="hud-progress-track">
              <div id="hud-prog-fill" class="hud-progress-fill">
                <span class="hud-progress-sheen"></span>
                <span class="hud-progress-tip"></span>
              </div>
              <div class="hud-rank-ticks" aria-hidden="true">${ticksHtml}</div>
            </div>
            <div class="hud-rank-labels" aria-hidden="true">${labelsHtml}</div>
          </div>

          <!-- 3. Top-Right: Slim Precision Score Capsule -->
          <div class="hud-right-stats">
            <div id="hud-score-box" class="hud-score-box hud-glass-card">
              <span class="hud-score-tag">SCORE</span>
              <div id="hud-score" class="hud-score-num mono">0000000</div>
            </div>
          </div>
        </div>

        <!-- 4. Center Lower-Mid Above Perfect Line: Refined Judgment Popup + Sparkles -->
        <div id="hud-judge-stage" class="hud-judge-stage">
          <div id="hud-judge-sparkles" class="hud-judge-sparkles" aria-hidden="true">
            <span class="spark-flare"></span>
            <svg class="spark-star s1" viewBox="0 0 24 24"><path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z"/></svg>
            <svg class="spark-star s2" viewBox="0 0 24 24"><path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z"/></svg>
            <svg class="spark-star s3" viewBox="0 0 24 24"><path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z"/></svg>
            <svg class="spark-star s4" viewBox="0 0 24 24"><path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z"/></svg>
          </div>
          <div id="hud-judge-word" class="hud-judge-word">PERFECT!</div>
          <div id="hud-bias-tag" class="hud-bias-tag"></div>
        </div>

        <!-- 5. Right Side of Highway: Compact Floating Combo (Centered between Highway Edge & Screen Edge) -->
        <div id="hud-floating-combo" class="hud-floating-combo tier-0" style="opacity:0">
          <div id="hud-combo-num" class="hud-combo-num">0</div>
          <div class="hud-combo-label">COMBO</div>
        </div>

        <!-- 6. Bottom-Left: Ultra-Slim Single-Line Song Progress Pill -->
        <div class="hud-song-progress hud-glass-card">
          <div class="hud-song-prog-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
              <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/>
            </svg>
          </div>
          <div class="hud-song-prog-track">
            <div id="hud-song-prog-fill" class="hud-song-prog-fill">
              <span class="hud-progress-tip"></span>
            </div>
          </div>
          <span id="hud-song-time" class="hud-song-prog-time mono">00:00 / ${totalDurStr}</span>
        </div>

        <!-- Pause Modal -->
        <div id="hud-pause-modal" class="overlay-modal hidden hud-interactive">
          <div class="modal-card glass-panel" style="max-width:360px;text-align:center">
            <h3 style="margin:0;font-family:var(--font-display);font-size:20px">Permainan Dijeda</h3>
            <p class="muted" style="margin:0;font-size:12.5px">${this.esc(chart.title)} • ${this.esc(chart.difficulty)} Lv.${chart.level}</p>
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
    this.scoreEl = container.querySelector('#hud-score')!;
    this.scoreBoxEl = container.querySelector('#hud-score-box')!;
    this.comboWrapEl = container.querySelector('#hud-floating-combo')!;
    this.comboNumEl = container.querySelector('#hud-combo-num')!;
    this.judgeWordEl = container.querySelector('#hud-judge-word')!;
    this.judgeSparklesEl = container.querySelector('#hud-judge-sparkles')!;
    this.biasTagEl = container.querySelector('#hud-bias-tag')!;
    this.progPctEl = container.querySelector('#hud-prog-pct')!;
    this.progFillEl = container.querySelector('#hud-prog-fill')!;
    this.rankPillEl = container.querySelector('#hud-rank-pill')!;
    this.songTimeEl = container.querySelector('#hud-song-time')!;
    this.songBarFillEl = container.querySelector('#hud-song-prog-fill')!;
    this.pauseModal = container.querySelector('#hud-pause-modal')!;

    this.milestoneEls = Array.from(container.querySelectorAll<HTMLElement>('[data-milestone-idx]'));

    this.vizCanvas = container.querySelector('#hud-visualizer') as HTMLCanvasElement;
    this.vizCtx = this.vizCanvas.getContext('2d')!;
    this.vizGradient = this.vizCtx.createLinearGradient(0, 0, this.vizCanvas.width, 0);
    this.vizGradient.addColorStop(0, '#38bdf8');
    this.vizGradient.addColorStop(0.48, '#e879f9');
    this.vizGradient.addColorStop(1, '#fde047');

    container.querySelector('#hud-btn-pause')?.addEventListener('click', cb.onPause);
    container.querySelector('#pause-resume')?.addEventListener('click', cb.onResume);
    container.querySelector('#pause-restart')?.addEventListener('click', cb.onRestart);
    container.querySelector('#pause-quit')?.addEventListener('click', cb.onQuit);
  }

  getTouchSurface(): HTMLElement {
    return this.root;
  }

  /**
   * Aligns the Combo counter horizontally to the exact midpoint between
   * the 3D note highway's right edge and the right edge of the viewport.
   */
  setComboAnchorX(normX: number): void {
    const pct = Math.max(70, Math.min(87, normX * 100));
    this.root.style.setProperty('--hud-combo-x', `${pct.toFixed(2)}%`);
  }

  setPaused(paused: boolean): void {
    this.pauseModal.classList.toggle('hidden', !paused);
  }

  updateStats(
    stats: GameplayStats,
    songTimeMs: number,
    durationMs: number,
    spectrumBars?: Float32Array,
    beatEnergy = 0
  ): void {
    // 0. Subtle live beat energy variable for breathing glass rim & glow
    const beatRounded = Math.round(Math.max(0, Math.min(1, beatEnergy)) * 20) / 20;
    if (beatRounded !== this.lastBeatRounded) {
      this.lastBeatRounded = beatRounded;
      this.root.style.setProperty('--hud-beat', String(beatRounded));
    }

    // 1. 7-Digit Score (dirty-checked with subtle tick pulse)
    const scoreStr = String(stats.score).padStart(7, '0');
    if (scoreStr !== this.lastScoreStr) {
      this.lastScoreStr = scoreStr;
      this.scoreEl.textContent = scoreStr;
      this.scoreBoxEl.classList.remove('pulse');
      void this.scoreBoxEl.offsetWidth;
      this.scoreBoxEl.classList.add('pulse');
    }

    // 2. PROGRES percentage + piecewise-linear Rank threshold bar + live Rank Pill
    const progInt = Math.round(stats.gameProgressPct);
    if (progInt !== this.lastProgInt) {
      this.lastProgInt = progInt;
      this.progPctEl.textContent = `${progInt}%`;
    }
    const visPct = Math.round(mapProgressToVisualPct(stats.gameProgressPct) * 10) / 10;
    if (visPct !== this.lastProgVisual) {
      this.lastProgVisual = visPct;
      this.progFillEl.style.width = `${visPct}%`;
    }

    const liveGrade = computeRankGrade(stats.gameProgressPct, false, false);
    if (liveGrade !== this.lastRankGrade) {
      this.lastRankGrade = liveGrade;
      this.rankPillEl.textContent = liveGrade;
      this.rankPillEl.className = `hud-rank-pill ${rankTierClass(liveGrade)}`;
      void this.rankPillEl.offsetWidth;
      this.rankPillEl.classList.add('rank-up');
    }

    // Highlight Rank tier labels once crossed
    for (let i = 0; i < RANK_MILESTONES.length; i++) {
      const reached = stats.gameProgressPct >= RANK_MILESTONES[i].thresholdPct;
      if (reached !== this.milestoneReached[i]) {
        this.milestoneReached[i] = reached;
        this.milestoneEls[i]?.classList.toggle('reached', reached);
      }
    }

    // 3. Single-Line Song Progress duration clock & gradient fill
    const clampedMs = Math.max(0, Math.min(durationMs, songTimeMs));
    const timeStr = `${formatClock(clampedMs)} / ${formatClock(durationMs)}`;
    if (timeStr !== this.lastTimeStr) {
      this.lastTimeStr = timeStr;
      this.songTimeEl.textContent = timeStr;
    }
    const songPct =
      Math.round(Math.max(0, Math.min(100, (clampedMs / Math.max(1, durationMs)) * 100)) * 10) / 10;
    if (songPct !== this.lastSongBarPct) {
      this.lastSongBarPct = songPct;
      this.songBarFillEl.style.width = `${songPct}%`;
    }

    // 4. Floating Combo Counter (Right Side, Centered between Highway & Screen Edge)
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
        this.comboWrapEl.classList.remove('tier-0', 'tier-1', 'tier-2', 'tier-3');
        this.comboWrapEl.classList.add(`tier-${tier}`);
      }
    }

    // 5. Real-Time Audio Visualizer Spectrum Bars + Peak Dots
    if (spectrumBars) {
      this.renderVisualizer(spectrumBars);
    }
  }

  showJudgment(ev: JudgmentEvent): void {
    const displayWord =
      ev.grade === 'PERFECT'
        ? 'PERFECT!'
        : ev.grade === 'BAD'
        ? 'GOOD'
        : ev.grade;

    this.judgeWordEl.textContent = displayWord;
    this.judgeWordEl.className = `hud-judge-word ${ev.grade}`;
    void this.judgeWordEl.offsetWidth;
    this.judgeWordEl.classList.add('pop');

    // Sparkle star burst + light streak exclusively for PERFECT!
    this.judgeSparklesEl.classList.remove('active');
    if (ev.grade === 'PERFECT') {
      void this.judgeSparklesEl.offsetWidth;
      this.judgeSparklesEl.classList.add('active');
    }

    // Snappy combo scale-bounce animation
    if (ev.combo > 0) {
      this.comboNumEl.classList.remove('bounce');
      void this.comboNumEl.offsetWidth;
      this.comboNumEl.classList.add('bounce');
    }

    if (this.showFastLate && ev.bias !== 'EXACT') {
      this.biasTagEl.textContent = ev.bias;
      this.biasTagEl.className = `hud-bias-tag ${ev.bias}`;
    } else if (ev.phase === 'hold-release' && (ev.grade === 'PERFECT' || ev.grade === 'GREAT')) {
      this.biasTagEl.textContent = 'RELEASE +1';
      this.biasTagEl.className = 'hud-bias-tag RELEASE';
    } else {
      this.biasTagEl.textContent = '';
      this.biasTagEl.className = 'hud-bias-tag';
    }
  }

  private renderVisualizer(bars: Float32Array): void {
    const ctx = this.vizCtx;
    const w = this.vizCanvas.width;
    const h = this.vizCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const n = Math.min(16, bars.length);
    const gap = 1.6;
    const barW = Math.max(2, (w - gap * (n - 1)) / n);

    for (let i = 0; i < n; i++) {
      const srcIdx = Math.floor((i / n) * bars.length);
      const amp = Math.max(0.1, Math.min(1, bars[srcIdx]));
      this.vizPeaks[i] = Math.max(amp, this.vizPeaks[i] - 0.022);

      const barH = Math.max(2.5, amp * (h - 5));
      const x = i * (barW + gap);
      const y = h - barH;
      const r = barW * 0.5;

      ctx.fillStyle = this.vizGradient;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, [r, r, 1, 1]);
      ctx.fill();

      // Delicate glowing floating peak-hold dot
      const peakY = Math.max(1.5, h - Math.max(3, this.vizPeaks[i] * (h - 5)) - 2.2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.fillRect(x, peakY, barW, 1.4);
    }
  }

  private esc(s: string): string {
    return s.replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
    );
  }
}
