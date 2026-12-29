import { BIOMES } from '../data/biomes';
import {
  BUILTIN_DIFFICULTIES,
  type BuiltinDifficultyKey,
  type ChartData,
  type DifficultySelection,
  type ScoreRecord,
  type SongListItem,
} from '../types/chart';

export interface SongSelectState {
  songs: SongListItem[];
  selectedSongId: string;
  selectedDiff: DifficultySelection;
  scores: Record<string, ScoreRecord>;
}

export interface SongSelectCallbacks {
  onBack: () => void;
  onSelectSong: (song: SongListItem) => void;
  onSelectDiff: (diff: DifficultySelection) => void;
  onPlay: (song: SongListItem, chart: ChartData) => void;
  onOpenEditor: (song: SongListItem, chart: ChartData) => void;
  onImport: () => void;
  onDeleteCustom: (song: SongListItem) => void;
  onSettings: () => void;
}

const DIFF_META: Record<BuiltinDifficultyKey, { label: string; short: string }> = {
  easy: { label: 'Easy', short: 'EZ' },
  normal: { label: 'Normal', short: 'NM' },
  hard: { label: 'Hard', short: 'HD' },
  expert: { label: 'Expert', short: 'EX' },
};

function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function getBestSongScore(song: SongListItem, scores: Record<string, ScoreRecord>): ScoreRecord | undefined {
  if (song.isCustom) {
    return song.charts.custom ? scores[song.charts.custom.id] : undefined;
  }
  let best: ScoreRecord | undefined;
  for (const key of ['expert', 'hard', 'normal', 'easy'] as const) {
    const ch = song.charts[key];
    const sc = ch ? scores[ch.id] : undefined;
    if (sc && (!best || sc.bestScore > best.bestScore)) {
      best = sc;
    }
  }
  return best;
}

export function renderSongSelectView(
  container: HTMLElement,
  state: SongSelectState,
  cb: SongSelectCallbacks
): void {
  const selectedSong =
    state.songs.find((s) => s.id === state.selectedSongId) ?? state.songs[0];

  const activeDiff: DifficultySelection = selectedSong.isCustom
    ? 'custom'
    : state.selectedDiff !== 'custom' && selectedSong.charts[state.selectedDiff]
    ? state.selectedDiff
    : selectedSong.charts.normal
    ? 'normal'
    : selectedSong.charts.easy
    ? 'easy'
    : 'hard';

  const activeChart: ChartData | undefined = selectedSong.isCustom
    ? selectedSong.charts.custom
    : selectedSong.charts[activeDiff as BuiltinDifficultyKey];

  const activeScore = activeChart ? state.scores[activeChart.id] : undefined;
  const biomeCfg = BIOMES[selectedSong.biome];

  container.innerHTML = `
    <section class="screen select-screen">
      <header class="select-header">
        <div class="select-header-left">
          <button id="sel-btn-back" class="btn-icon" aria-label="Kembali">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg>
          </button>
          <h2>Pilih Lagu</h2>
        </div>
        <div class="select-header-right">
          <button id="sel-btn-import" class="btn-accent-warm btn-compact">＋ Impor Lagu</button>
          <button id="sel-btn-settings" class="btn-icon" aria-label="Pengaturan">⚙</button>
        </div>
      </header>

      <div class="select-body">
        <!-- Left Song List -->
        <div class="song-list-pane" id="sel-song-list">
          ${state.songs
            .map((song) => {
              const isAct = song.id === selectedSong.id;
              const sc = getBestSongScore(song, state.scores);
              const minLv = song.charts.easy?.level ?? song.charts.normal?.level;
              const maxLv = song.charts.expert?.level ?? song.charts.hard?.level;
              const lvRange = !song.isCustom && minLv && maxLv ? `Lv.${minLv}–${maxLv}` : formatDuration(song.durationMs);
              const badgeHtml = song.isCustom
                ? '<span class="tag-badge custom">IMPOR</span>'
                : song.tierTag
                ? `<span class="tag-badge tier-${song.tierTag.toLowerCase()}">${song.tierTag}</span>`
                : `<span class="tag-badge">${esc(song.genre)}</span>`;
              return `
                <button class="song-card ${isAct ? 'active' : ''}" data-song-id="${esc(song.id)}">
                  <img class="song-card-thumb" src="${esc(song.cover)}" alt="${esc(song.title)}" onerror="this.style.visibility='hidden'" />
                  <div class="song-card-meta">
                    <div class="song-card-title">${esc(song.title)}</div>
                    <div class="song-card-sub">${esc(song.artist)} • ${song.bpm} BPM</div>
                  </div>
                  <div class="song-card-right">
                    ${badgeHtml}
                    ${sc ? `<span class="grade-chip">${sc.grade}</span>` : `<span class="mono muted" style="font-size:11px">${lvRange}</span>`}
                  </div>
                </button>
              `;
            })
            .join('')}
        </div>

        <!-- Right Song Detail & Play / Edit Showcase -->
        <div class="song-detail-pane glass-panel">
          <div class="detail-top">
            <img class="detail-cover" src="${esc(selectedSong.cover)}" alt="${esc(selectedSong.title)}" onerror="this.style.visibility='hidden'" />
            <div class="detail-info">
              <div class="detail-genre">${esc(selectedSong.genre)} • ${esc(biomeCfg.name)}</div>
              <h3 class="detail-title">${esc(selectedSong.title)}</h3>
              <div class="detail-artist">${esc(selectedSong.artist)}</div>
              <div class="detail-specs mono">
                <span class="spec-chip">${selectedSong.bpm} BPM</span>
                <span class="spec-chip">${formatDuration(selectedSong.durationMs)}</span>
                <span class="spec-chip">${activeChart?.totalJudgments ?? 0} Note</span>
              </div>
            </div>
          </div>

          ${
            !selectedSong.isCustom
              ? `
            <div class="diff-selector diff-selector-4">
              ${BUILTIN_DIFFICULTIES.map((key) => {
                const ch = selectedSong.charts[key];
                const meta = DIFF_META[key];
                const sc = ch ? state.scores[ch.id] : undefined;
                return `
                  <button class="diff-btn diff-${key} ${activeDiff === key ? 'active' : ''}" data-diff="${key}">
                    <span class="diff-btn-name">${meta.label}</span>
                    <span class="diff-btn-meta mono">
                      <strong>Lv.${ch?.level ?? 1}</strong>${sc ? ` <em>${sc.grade}</em>` : ''}
                    </span>
                  </button>
                `;
              }).join('')}
            </div>
          `
              : `
            <div class="diff-selector">
              <div class="diff-btn active" style="cursor:default">
                <span>${esc(activeChart?.difficulty ?? 'Custom')}</span>
                <strong class="mono">Lv.${activeChart?.level ?? 5}</strong>
              </div>
            </div>
          `
          }

          <div class="best-score-bar">
            <div>
              <div class="best-stat-label">Skor Terbaik</div>
              <div class="best-stat-val">${activeScore ? activeScore.bestScore.toLocaleString('id-ID') : '—'}</div>
            </div>
            <div>
              <div class="best-stat-label">Akurasi</div>
              <div class="best-stat-val">${activeScore ? `${activeScore.bestAccuracy.toFixed(1)}%` : '—'}</div>
            </div>
            <div>
              <div class="best-stat-label">Combo Progress</div>
              <div class="best-stat-val" style="color:${activeScore?.fullCombo ? '#fde047' : 'inherit'}">
                ${activeScore ? `${Math.round(activeScore.bestProgressPct)}%${activeScore.fullCombo ? ' FC' : ''}` : '0%'}
              </div>
            </div>
          </div>

          <div class="detail-cta-row">
            <button id="sel-btn-play" class="btn-primary">▶ Mainkan</button>
            <button id="sel-btn-edit" class="btn-glass">
              ✎ ${selectedSong.isCustom ? 'Edit Track' : 'Remix di Editor'}
            </button>
            ${
              selectedSong.isCustom
                ? `<button id="sel-btn-delete" class="btn-danger" title="Hapus lagu impor" aria-label="Hapus">🗑</button>`
                : ''
            }
          </div>
        </div>
      </div>
    </section>
  `;

  container.querySelector('#sel-btn-back')?.addEventListener('click', cb.onBack);
  container.querySelector('#sel-btn-import')?.addEventListener('click', cb.onImport);
  container.querySelector('#sel-btn-settings')?.addEventListener('click', cb.onSettings);

  container.querySelectorAll<HTMLButtonElement>('[data-song-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const song = state.songs.find((s) => s.id === btn.dataset.songId);
      if (song) cb.onSelectSong(song);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cb.onSelectDiff(btn.dataset.diff as BuiltinDifficultyKey);
    });
  });

  container.querySelector('#sel-btn-play')?.addEventListener('click', () => {
    if (activeChart) cb.onPlay(selectedSong, activeChart);
  });

  container.querySelector('#sel-btn-edit')?.addEventListener('click', () => {
    if (activeChart) cb.onOpenEditor(selectedSong, activeChart);
  });

  container.querySelector('#sel-btn-delete')?.addEventListener('click', () => {
    cb.onDeleteCustom(selectedSong);
  });
}
