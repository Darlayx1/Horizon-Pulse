import type { ChartData } from '../types/chart';
import type { GameplayStats, JudgmentEvent } from '../types/gameplay';

export interface GameplayHUDCallbacks {
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
  onQuit: () => void;
}

export class GameplayHUD {
  private root: HTMLElement;
  private showFastLate: boolean;

  private scoreEl!: HTMLElement;
  private accEl!: HTMLElement;
  private comboNumEl!: HTMLElement;
  private comboLabelEl!: HTMLElement;
  private judgeWordEl!: HTMLElement;
  private biasTagEl!: HTMLElement;
  private progTextEl!: HTMLElement;
  private progCurrentBar!: HTMLElement;
  private progMaxBar!: HTMLElement;
  private timelineFill!: HTMLElement;
  private pauseModal!: HTMLElement;

  constructor(
    container: HTMLElement,
    chart: ChartData,
    showFastLate: boolean,
    isPlaytest: boolean,
    cb: GameplayHUDCallbacks
  ) {
    this.showFastLate = showFastLate;
    container.innerHTML = `
      <section class="screen gameplay-screen" id="gameplay-touch-surface">
        <div class="hud-top">
          <div class="hud-song-pill hud-interactive">
            <button id="hud-btn-pause" class="btn-icon" style="width:34px;height:34px;border-radius:99px" aria-label="Jeda">❚❚</button>
            <div class="hud-song-text">
              <div class="hud-song-name">${this.esc(chart.title)}</div>
              <div class="hud-song-diff">${this.esc(chart.difficulty)} Lv.${chart.level}${isPlaytest ? ' • TEST EDITOR' : ''}</div>
            </div>
          </div>

          <div class="hud-progress-wrap">
            <div class="hud-progress-head">
              <span>Combo Progress</span>
              <span id="hud-prog-text" class="mono">0 / ${chart.totalJudgments} (0%)</span>
            </div>
            <div class="hud-progress-track">
              <div id="hud-prog-max" class="hud-progress-max"></div>
              <div id="hud-prog-current" class="hud-progress-current"></div>
            </div>
          </div>

          <div class="hud-right-stats">
            <div class="hud-score-box">
              <div id="hud-score" class="hud-score-num">0000000</div>
              <div id="hud-acc" class="hud-acc-num">100.00%</div>
            </div>
          </div>
        </div>

        <div class="hud-center-stage">
          <div id="hud-combo-num" class="hud-combo-num" style="opacity:0">0</div>
          <div id="hud-combo-label" class="hud-combo-label" style="opacity:0">COMBO</div>
          <div id="hud-judge-word" class="hud-judge-word">PERFECT</div>
          <div id="hud-bias-tag" class="hud-bias-tag"></div>
        </div>

        <div class="hud-song-timeline">
          <div id="hud-timeline-fill" class="hud-song-timeline-fill"></div>
        </div>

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
    this.accEl = container.querySelector('#hud-acc')!;
    this.comboNumEl = container.querySelector('#hud-combo-num')!;
    this.comboLabelEl = container.querySelector('#hud-combo-label')!;
    this.judgeWordEl = container.querySelector('#hud-judge-word')!;
    this.biasTagEl = container.querySelector('#hud-bias-tag')!;
    this.progTextEl = container.querySelector('#hud-prog-text')!;
    this.progCurrentBar = container.querySelector('#hud-prog-current')!;
    this.progMaxBar = container.querySelector('#hud-prog-max')!;
    this.timelineFill = container.querySelector('#hud-timeline-fill')!;
    this.pauseModal = container.querySelector('#hud-pause-modal')!;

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

  updateStats(stats: GameplayStats, songTimeMs: number, durationMs: number): void {
    this.scoreEl.textContent = String(stats.score).padStart(7, '0');
    this.accEl.textContent = `${stats.accuracy.toFixed(2)}%`;

    this.progTextEl.textContent = `${stats.maxCombo} / ${stats.totalJudgments} (${Math.round(stats.comboProgressPct)}%)`;
    this.progMaxBar.style.width = `${stats.comboProgressPct.toFixed(1)}%`;
    this.progCurrentBar.style.width = `${stats.currentComboPct.toFixed(1)}%`;

    const songPct = Math.max(0, Math.min(100, (songTimeMs / Math.max(1, durationMs)) * 100));
    this.timelineFill.style.width = `${songPct.toFixed(2)}%`;

    if (stats.combo > 0) {
      this.comboNumEl.textContent = String(stats.combo);
      this.comboNumEl.style.opacity = '1';
      this.comboLabelEl.style.opacity = '1';
    } else {
      this.comboNumEl.style.opacity = '0';
      this.comboLabelEl.style.opacity = '0';
    }
  }

  showJudgment(ev: JudgmentEvent): void {
    this.judgeWordEl.textContent = ev.grade;
    this.judgeWordEl.className = `hud-judge-word ${ev.grade}`;
    // Restart keyframe cleanly
    void this.judgeWordEl.offsetWidth;
    this.judgeWordEl.classList.add('pop');

    if (ev.combo > 0) {
      this.comboNumEl.style.transform = 'scale(1.16)';
      setTimeout(() => {
        this.comboNumEl.style.transform = 'scale(1)';
      }, 65);
    }

    if (this.showFastLate && ev.bias !== 'EXACT') {
      this.biasTagEl.textContent = ev.bias;
      this.biasTagEl.className = `hud-bias-tag ${ev.bias}`;
    } else if (ev.phase === 'hold-release' && (ev.grade === 'PERFECT' || ev.grade === 'GREAT')) {
      this.biasTagEl.textContent = 'RELEASE +1';
      this.biasTagEl.className = 'hud-bias-tag';
      this.biasTagEl.style.color = '#6ee7b7';
    } else {
      this.biasTagEl.textContent = '';
    }
  }

  private esc(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  }
}
