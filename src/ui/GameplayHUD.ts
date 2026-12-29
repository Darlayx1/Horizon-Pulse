import type { ChartData } from '../types/chart';
import type { GameplayStats, JudgmentEvent } from '../types/gameplay';
import { RANK_THRESHOLDS } from '../gameplay/JudgmentEngine';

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

export class GameplayHUD {
  private root: HTMLElement;
  private showFastLate: boolean;

  private scoreEl!: HTMLElement;
  private comboWrapEl!: HTMLElement;
  private comboNumEl!: HTMLElement;
  private judgeWordEl!: HTMLElement;
  private judgeSparklesEl!: HTMLElement;
  private biasTagEl!: HTMLElement;
  private progPctEl!: HTMLElement;
  private progFillEl!: HTMLElement;
  private milestoneEls: HTMLElement[] = [];
  private songTimeEl!: HTMLElement;
  private songBarFillEl!: HTMLElement;
  private pauseModal!: HTMLElement;

  // Real-time audio visualizer canvas
  private vizCanvas!: HTMLCanvasElement;
  private vizCtx!: CanvasRenderingContext2D;
  private vizGradient!: CanvasGradient;

  // Dirty-check caches to minimize DOM mutations at 60 FPS
  private lastScoreStr = '';
  private lastProgInt = -1;
  private lastProgVisual = -1;
  private lastTimeStr = '';
  private lastSongBarPct = -1;
  private lastCombo = -1;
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

    const ticksHtml = RANK_MILESTONES.map(
      (m) => `<span class="hud-rank-tick" style="left:${m.visualPct}%"></span>`
    ).join('');

    const labelsHtml = RANK_MILESTONES.map(
      (m, idx) =>
        `<span class="hud-rank-label ${m.tierClass}" data-milestone-idx="${idx}" style="left:${m.visualPct}%">${m.label}</span>`
    ).join('');

    container.innerHTML = `
      <section class="screen gameplay-screen" id="gameplay-touch-surface">
        <!-- TOP HUD ROW (3 Glassmorphism Modules) -->
        <div class="hud-top">
          <!-- 1. Top-Left: Pause + Song Info + Real-Time Audio Visualizer -->
          <div class="hud-song-pill hud-glass-card hud-interactive">
            <button id="hud-btn-pause" class="hud-pause-btn" aria-label="Jeda">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
                <rect x="6" y="4" width="4.2" height="16" rx="1.6"/>
                <rect x="13.8" y="4" width="4.2" height="16" rx="1.6"/>
              </svg>
            </button>
            <div class="hud-song-text">
              <div class="hud-song-name">${this.esc(chart.title)}</div>
              <div class="hud-song-diff">${this.esc(chart.difficulty)} Lv.${chart.level}${isPlaytest ? ' • TEST' : ''}</div>
            </div>
            <canvas id="hud-visualizer" class="hud-visualizer" width="96" height="28" aria-hidden="true"></canvas>
          </div>

          <!-- 2. Top-Center: PROGRES GAME + Glowing Gradient Bar with Rank Threshold Lines -->
          <div class="hud-progress-wrap hud-glass-card">
            <div class="hud-progress-head">
              <span class="hud-progress-title">PROGRES GAME</span>
              <span id="hud-prog-pct" class="hud-progress-pct mono">0%</span>
            </div>
            <div class="hud-progress-track">
              <div id="hud-prog-fill" class="hud-progress-fill">
                <span class="hud-progress-tip"></span>
              </div>
              <div class="hud-rank-ticks" aria-hidden="true">${ticksHtml}</div>
            </div>
            <div class="hud-rank-labels" aria-hidden="true">${labelsHtml}</div>
          </div>

          <!-- 3. Top-Right: Clean 7-Digit Score Only (No Duplicate %/Rank) -->
          <div class="hud-right-stats">
            <div class="hud-score-box hud-glass-card">
              <div id="hud-score" class="hud-score-num mono">0000000</div>
            </div>
          </div>
        </div>

        <!-- 4. Center Above Highway: Dynamic Judgment Popup + Sparkles -->
        <div id="hud-judge-stage" class="hud-judge-stage">
          <div id="hud-judge-sparkles" class="hud-judge-sparkles" aria-hidden="true">
            <svg class="spark-star s1" viewBox="0 0 24 24"><path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z"/></svg>
            <svg class="spark-star s2" viewBox="0 0 24 24"><path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z"/></svg>
            <svg class="spark-star s3" viewBox="0 0 24 24"><path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z"/></svg>
            <svg class="spark-star s4" viewBox="0 0 24 24"><path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z"/></svg>
          </div>
          <div id="hud-judge-word" class="hud-judge-word">PERFECT!</div>
          <div id="hud-bias-tag" class="hud-bias-tag"></div>
        </div>

        <!-- 5. Right Side of Highway: Floating Combo Counter -->
        <div id="hud-floating-combo" class="hud-floating-combo" style="opacity:0">
          <div id="hud-combo-num" class="hud-combo-num">0</div>
          <div class="hud-combo-label">COMBO</div>
        </div>

        <!-- 6. Bottom-Left: PROGRES LAGU Module (Replaces old thin line; no Fever bar) -->
        <div class="hud-song-progress hud-glass-card">
          <div class="hud-song-prog-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/>
            </svg>
          </div>
          <div class="hud-song-prog-body">
            <div class="hud-song-prog-head">
              <span class="hud-song-prog-title">PROGRES LAGU</span>
              <span id="hud-song-time" class="hud-song-prog-time mono">00:00 / ${totalDurStr}</span>
            </div>
            <div class="hud-song-prog-track">
              <div id="hud-song-prog-fill" class="hud-song-prog-fill">
                <span class="hud-progress-tip"></span>
              </div>
            </div>
          </div>
        </div>

        <!-- Pause Modal -->
        <div id="hud-pause-modal" class="overlay-modal hidden hud-interactive">
          <div class="modal-card glass-panel" style="max-width:380px;text-align:center">
            <h3 style="margin:0;font-family:var(--font-display);font-size:22px">Permainan Dijeda</h3>
            <p class="muted" style="margin:0;font-size:13px">${this.esc(chart.title)} • ${this.esc(chart.difficulty)}</p>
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
    this.comboWrapEl = container.querySelector('#hud-floating-combo')!;
    this.comboNumEl = container.querySelector('#hud-combo-num')!;
    this.judgeWordEl = container.querySelector('#hud-judge-word')!;
    this.judgeSparklesEl = container.querySelector('#hud-judge-sparkles')!;
    this.biasTagEl = container.querySelector('#hud-bias-tag')!;
    this.progPctEl = container.querySelector('#hud-prog-pct')!;
    this.progFillEl = container.querySelector('#hud-prog-fill')!;
    this.songTimeEl = container.querySelector('#hud-song-time')!;
    this.songBarFillEl = container.querySelector('#hud-song-prog-fill')!;
    this.pauseModal = container.querySelector('#hud-pause-modal')!;

    this.milestoneEls = Array.from(container.querySelectorAll<HTMLElement>('[data-milestone-idx]'));

    this.vizCanvas = container.querySelector('#hud-visualizer') as HTMLCanvasElement;
    this.vizCtx = this.vizCanvas.getContext('2d')!;
    this.vizGradient = this.vizCtx.createLinearGradient(0, 0, this.vizCanvas.width, 0);
    this.vizGradient.addColorStop(0, '#60a5fa');
    this.vizGradient.addColorStop(0.45, '#f472b6');
    this.vizGradient.addColorStop(1, '#fde047');

    container.querySelector('#hud-btn-pause')?.addEventListener('click', cb.onPause);
    container.querySelector('#pause-resume')?.addEventListener('click', cb.onResume);
    container.querySelector('#pause-restart')?.addEventListener('click', cb.onRestart);
    container.querySelector('#pause-quit')?.addEventListener('click', cb.onQuit);
  }

  getTouchSurface(): HTMLElement {
    return this.root;
  }

  setPaused(paused: boolean): void {
    this.pauseModal.classList.toggle('hidden', !paused);
  }

  updateStats(
    stats: GameplayStats,
    songTimeMs: number,
    durationMs: number,
    spectrumBars?: Float32Array
  ): void {
    // 1. 7-Digit Score (dirty-checked)
    const scoreStr = String(stats.score).padStart(7, '0');
    if (scoreStr !== this.lastScoreStr) {
      this.lastScoreStr = scoreStr;
      this.scoreEl.textContent = scoreStr;
    }

    // 2. PROGRES GAME percentage + piecewise-linear Rank threshold bar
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

    // Highlight Rank tier labels once crossed
    for (let i = 0; i < RANK_MILESTONES.length; i++) {
      const reached = stats.gameProgressPct >= RANK_MILESTONES[i].thresholdPct;
      if (reached !== this.milestoneReached[i]) {
        this.milestoneReached[i] = reached;
        this.milestoneEls[i]?.classList.toggle('reached', reached);
      }
    }

    // 3. PROGRES LAGU duration clock & gradient fill
    const clampedMs = Math.max(0, Math.min(durationMs, songTimeMs));
    const timeStr = `${formatClock(clampedMs)} / ${formatClock(durationMs)}`;
    if (timeStr !== this.lastTimeStr) {
      this.lastTimeStr = timeStr;
      this.songTimeEl.textContent = timeStr;
    }
    const songPct = Math.round(Math.max(0, Math.min(100, (clampedMs / Math.max(1, durationMs)) * 100)) * 10) / 10;
    if (songPct !== this.lastSongBarPct) {
      this.lastSongBarPct = songPct;
      this.songBarFillEl.style.width = `${songPct}%`;
    }

    // 4. Floating Combo Counter (Right Side)
    if (stats.combo !== this.lastCombo) {
      this.lastCombo = stats.combo;
      if (stats.combo > 0) {
        this.comboNumEl.textContent = String(stats.combo);
        this.comboWrapEl.style.opacity = '1';
      } else {
        this.comboWrapEl.style.opacity = '0';
      }
    }

    // 5. Real-Time Audio Visualizer Spectrum Bars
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

    // Sparkle star burst exclusively for PERFECT!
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

    const n = bars.length;
    const gap = 1.6;
    const barW = Math.max(2, (w - gap * (n - 1)) / n);
    ctx.fillStyle = this.vizGradient;

    for (let i = 0; i < n; i++) {
      const amp = Math.max(0.12, Math.min(1, bars[i]));
      const barH = Math.max(3, amp * (h - 3));
      const x = i * (barW + gap);
      const y = h - barH;
      const r = barW * 0.5;

      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, [r, r, 1, 1]);
      ctx.fill();
    }
  }

  private esc(s: string): string {
    return s.replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
    );
  }
}
