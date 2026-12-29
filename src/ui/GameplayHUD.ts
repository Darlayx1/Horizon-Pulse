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
        <!-- Subtle Combo Fever Edge Aura (active at 50+ / 100+ combo, zero interference) -->
        <div id="hud-fever-vignette" class="hud-fever-vignette tier-0" aria-hidden="true"></div>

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
                  <span class="hud-progress-tip"></span>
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
          <div class="hud-wing-right hud-interactive">
            <div class="hud-right-track hud-wing-surface">
              <div class="hud-track-top-row">
                <canvas id="hud-visualizer" class="hud-visualizer" width="56" height="14" aria-hidden="true"></canvas>
                <div class="hud-song-name" title="${this.esc(chart.title)}">${this.esc(chart.title)}</div>
              </div>

              <div class="hud-track-meta-row">
                <span class="hud-diff-badge diff-${diffSlug}"><span>${this.esc(chart.difficulty)}</span></span>
                <span class="hud-song-lv mono">LV.${chart.level}${isPlaytest ? ' • TEST' : ''}</span>
                <span class="hud-meta-sep" aria-hidden="true"></span>
                <span id="hud-song-time" class="hud-song-prog-time mono">00:00 / ${totalDurStr}</span>
              </div>

              <!-- Integrated Hairline Song Progress Bar embedded cleanly on bottom rail -->
              <div class="hud-song-prog-track" aria-hidden="true">
                <div id="hud-song-prog-fill" class="hud-song-prog-fill">
                  <span class="hud-song-prog-tip"></span>
                </div>
              </div>
            </div>

            <button id="hud-btn-pause" class="hud-pause-btn" aria-label="Jeda">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
                <rect x="5.5" y="4" width="4.4" height="16" rx="1"/>
                <rect x="14.1" y="4" width="4.4" height="16" rx="1"/>
              </svg>
            </button>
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

  /**
   * Aligns the Combo counter horizontally to the exact midpoint between
   * the 3D note highway's right edge and the right edge of the viewport.
   */
  setComboAnchorX(normX: number): void {
    const pct = Math.max(77, Math.min(89, normX * 100));
    this.root.style.setProperty('--hud-combo-x', `${pct.toFixed(2)}%`);
  }

  /**
   * Anchors the Hit Judgment Feedback stage low, right above the 3D Judgment Line,
   * so incoming notes higher up the runway are never visually obstructed.
   */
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
    beatEnergy = 0
  ): void {
    // 0. Subtle live beat energy variable for breathing metallic rim & glow
    const beatRounded = Math.round(Math.max(0, Math.min(1, beatEnergy)) * 20) / 20;
    if (beatRounded !== this.lastBeatRounded) {
      this.lastBeatRounded = beatRounded;
      this.root.style.setProperty('--hud-beat', String(beatRounded));
    }

    // 1. 7-Digit Precision Score with muted leading zeros (zero innerHTML allocation)
    const scoreStr = String(stats.score).padStart(7, '0');
    if (scoreStr !== this.lastScoreStr) {
      this.lastScoreStr = scoreStr;
      const activeStr = String(stats.score);
      const zerosCount = Math.max(0, 7 - activeStr.length);
      this.scoreZerosEl.textContent = zerosCount > 0 ? '0'.repeat(zerosCount) : '';
      this.scoreValEl.textContent = activeStr;

      this.scoreRowEl.classList.remove('pulse');
      void this.scoreRowEl.offsetWidth;
      this.scoreRowEl.classList.add('pulse');
    }

    // 2. Game Progress percentage + piecewise-linear Rank gauge + Diamond Rank Crest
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
      this.rankLetterEl.textContent = liveGrade;
      this.rankCrestEl.className = `hud-rank-crest ${rankTierClass(liveGrade)}`;
      void this.rankCrestEl.offsetWidth;
      this.rankCrestEl.classList.add('rank-up');
    }

    // Highlight Rank tier labels once crossed
    for (let i = 0; i < RANK_MILESTONES.length; i++) {
      const reached = stats.gameProgressPct >= RANK_MILESTONES[i].thresholdPct;
      if (reached !== this.milestoneReached[i]) {
        this.milestoneReached[i] = reached;
        this.milestoneEls[i]?.classList.toggle('reached', reached);
      }
    }

    // 3. Integrated Song Progress clock & hairline rail fill in Top-Right Wing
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
        this.comboWrapEl.classList.remove('tier-0', 'tier-1', 'tier-2', 'tier-3');
        this.comboWrapEl.classList.add(`tier-${tier}`);
        this.feverVignetteEl.className = `hud-fever-vignette tier-${tier}`;
      }
    }

    // 5. Micro Real-Time Audio Visualizer Spectrum Strip
    if (spectrumBars) {
      this.renderVisualizer(spectrumBars);
    }
  }

  showJudgment(ev: JudgmentEvent): void {
    const displayWord = ev.grade === 'PERFECT' ? 'PERFECT!' : ev.grade;

    this.judgeWordEl.textContent = displayWord;
    this.judgeWordEl.className = `hud-judge-word ${ev.grade}`;
    void this.judgeWordEl.offsetWidth;
    this.judgeWordEl.classList.add('pop');

    // Prismatic light-slash + 4-point star burst for PERFECT!, clean cyan flare for GREAT
    this.judgeSparklesEl.className = 'hud-judge-sparkles';
    if (ev.grade === 'PERFECT' || ev.grade === 'GREAT') {
      void this.judgeSparklesEl.offsetWidth;
      this.judgeSparklesEl.classList.add('active', `grade-${ev.grade.toLowerCase()}`);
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

    const n = Math.min(12, bars.length);
    const gap = 1.6;
    const barW = Math.max(2, (w - gap * (n - 1)) / n);

    for (let i = 0; i < n; i++) {
      const srcIdx = Math.floor((i / n) * bars.length);
      const amp = Math.max(0.12, Math.min(1, bars[srcIdx]));
      this.vizPeaks[i] = Math.max(amp, this.vizPeaks[i] - 0.028);

      const barH = Math.max(2, amp * (h - 3));
      const x = i * (barW + gap);
      const y = h - barH;

      ctx.fillStyle = this.vizGradient;
      ctx.fillRect(x, y, barW, barH);

      // Crisp floating peak-hold tick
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
