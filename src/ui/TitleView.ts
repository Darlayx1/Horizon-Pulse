import { BIOME_LIST } from '../data/biomes';
import type { BiomeId } from '../types/chart';

export interface TitleViewCallbacks {
  onPlay: () => void;
  onImport: () => void;
  onSettings: () => void;
  onFullscreen: () => void;
  onSelectBiome: (biome: BiomeId) => void;
}

export function renderTitleView(
  container: HTMLElement,
  activeBiome: BiomeId,
  cb: TitleViewCallbacks
): void {
  container.innerHTML = `
    <section class="screen title-screen">
      <header class="title-top">
        <div class="brand-mark">
          <img src="./icons/icon-192.png" alt="Horizon Pulse" />
          <span>Horizon Pulse</span>
        </div>
        <div class="title-actions-top">
          <button id="title-btn-fs" class="btn-glass btn-compact" aria-label="Layar Penuh">⛶ Layar Penuh</button>
          <button id="title-btn-settings" class="btn-glass btn-compact" aria-label="Pengaturan">⚙ Pengaturan</button>
        </div>
      </header>

      <div class="title-hero">
        <h1>Horizon<br />Pulse</h1>
        <p class="title-sub">
          Rasakan irama 4 lajur melintasi jalanan 3D yang hidup. Ketuk tepat di garis Perfect, tahan & lepas presisi, geser antar lajur, atau buat chart dari lagumu sendiri.
        </p>
        <div class="title-cta-row">
          <button id="title-btn-play" class="btn-primary">▶ Mulai Bermain</button>
          <button id="title-btn-import" class="btn-glass">＋ Impor Lagu & Editor</button>
        </div>
      </div>

      <footer class="title-footer">
        <div class="biome-switcher-pills" aria-label="Pratinjau Dunia 3D">
          ${BIOME_LIST.map(
            (b) => `
            <button class="biome-dot-btn ${b.id === activeBiome ? 'active' : ''}" data-biome="${b.id}">
              ${b.name.split(' ')[0]}
            </button>
          `
          ).join('')}
        </div>
        <span class="mono" style="opacity:0.75">4-Lane 3D • Tap / Hold / Slide</span>
      </footer>
    </section>
  `;

  container.querySelector('#title-btn-play')?.addEventListener('click', cb.onPlay);
  container.querySelector('#title-btn-import')?.addEventListener('click', cb.onImport);
  container.querySelector('#title-btn-settings')?.addEventListener('click', cb.onSettings);
  container.querySelector('#title-btn-fs')?.addEventListener('click', cb.onFullscreen);

  container.querySelectorAll<HTMLButtonElement>('[data-biome]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.biome as BiomeId;
      container.querySelectorAll('[data-biome]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      cb.onSelectBiome(id);
    });
  });
}
