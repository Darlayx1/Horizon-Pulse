import type { GameplayResult } from '../types/gameplay';

export interface ResultsViewCallbacks {
  onRetry: () => void;
  onContinue: () => void;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export function renderResultsView(
  container: HTMLElement,
  result: GameplayResult,
  isPlaytest: boolean,
  cb: ResultsViewCallbacks
): void {
  const badgeText = result.allPerfect
    ? 'ALL PERFECT!'
    : result.fullCombo
    ? 'FULL COMBO!'
    : result.isNewBest
    ? 'REKOR BARU'
    : 'SELESAI';

  container.innerHTML = `
    <section class="screen results-screen">
      <div class="results-card glass-panel">
        <div class="results-grade-col">
          <div class="results-grade-letter">${result.grade}</div>
          <span class="results-fc-badge">${badgeText}</span>
          <div class="mono" style="font-size:20px;font-weight:700;margin-top:4px">
            ${result.score.toLocaleString('id-ID')}
          </div>
          <div class="mono muted" style="font-size:12px">Akurasi ${result.accuracy.toFixed(2)}%</div>
        </div>

        <div style="display:flex;flex-direction:column;gap:12px">
          <div>
            <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:var(--accent-warm);font-weight:700">
              ${esc(result.difficulty)} Lv.${result.level}
            </div>
            <h2 style="margin:2px 0;font-family:var(--font-display);font-size:24px">${esc(result.title)}</h2>
            <div class="muted" style="font-size:12px">${esc(result.artist)}</div>
          </div>

          <!-- Combo Progress Bar Summary -->
          <div style="display:flex;flex-direction:column;gap:5px">
            <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:600">
              <span>Combo Progress (Max Combo / Total Note)</span>
              <span class="mono" style="color:#fde047">${result.maxCombo} / ${result.totalJudgments} (${result.comboProgressPct.toFixed(1)}%)</span>
            </div>
            <div class="hud-progress-track" style="height:10px">
              <div class="hud-progress-current" style="width:${result.comboProgressPct.toFixed(1)}%"></div>
            </div>
          </div>

          <div class="results-stats-grid">
            <div class="res-stat-box">
              <div class="lbl" style="color:var(--judge-perfect)">PERFECT</div>
              <div class="val">${result.counts.PERFECT}</div>
            </div>
            <div class="res-stat-box">
              <div class="lbl" style="color:var(--judge-great)">GREAT</div>
              <div class="val">${result.counts.GREAT}</div>
            </div>
            <div class="res-stat-box">
              <div class="lbl" style="color:var(--judge-bad)">BAD</div>
              <div class="val">${result.counts.BAD}</div>
            </div>
            <div class="res-stat-box">
              <div class="lbl" style="color:var(--judge-miss)">MISS</div>
              <div class="val">${result.counts.MISS}</div>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:2px">
            <span class="mono muted" style="font-size:11px">FAST: ${result.fastCount} • LATE: ${result.lateCount}</span>
            <div style="display:flex;gap:8px">
              <button id="res-btn-retry" class="btn-glass btn-compact">↻ Main Lagi</button>
              <button id="res-btn-continue" class="btn-primary btn-compact">
                ${isPlaytest ? 'Kembali ke Editor' : 'Daftar Lagu →'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  `;

  container.querySelector('#res-btn-retry')?.addEventListener('click', cb.onRetry);
  container.querySelector('#res-btn-continue')?.addEventListener('click', cb.onContinue);
}
