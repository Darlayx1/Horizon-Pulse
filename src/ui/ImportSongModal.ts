import { BIOME_LIST } from '../data/biomes';
import { extractDeepAudioFeatures } from '../audio/AudioAnalyzer';
import type { AudioEngine } from '../audio/AudioEngine';
import {
  composeAiChartFromFeatures,
  createAiConfigForDifficulty,
} from '../editor/AiChartComposer';
import {
  computeTotalJudgments,
  type BiomeId,
  type CustomSongRecord,
} from '../types/chart';
import type { AiDifficulty, DeepAudioFeatures } from '../types/editor';

export interface ImportSongModalCallbacks {
  onImported: (record: CustomSongRecord, openEditor: boolean) => Promise<void>;
  onClose: () => void;
}

export function openImportSongModal(
  parent: HTMLElement,
  audio: AudioEngine,
  cb: ImportSongModalCallbacks
): () => void {
  let selectedFile: File | null = null;
  let features: DeepAudioFeatures | null = null;
  let durationMs = 0;

  const overlay = document.createElement('div');
  overlay.className = 'overlay-modal';
  overlay.innerHTML = `
    <div class="modal-card glass-panel">
      <div class="modal-head">
        <h3>Impor Lagu dari Perangkat</h3>
        <button id="imp-close" class="btn-icon" aria-label="Tutup">✕</button>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px">
        <label class="btn-glass full-w" style="cursor:pointer;min-height:40px;border-style:dashed;font-size:13px">
          <span id="imp-file-label">📁 Pilih Berkas Audio (.mp3, .wav, .ogg, .m4a, .flac)</span>
          <input type="file" id="imp-file-input" accept="audio/*" hidden />
        </label>

        <div id="imp-status" class="muted" style="font-size:12px">
          Pilih lagu dari HP/tablet untuk mendeteksi BPM & Offset secara otomatis.
        </div>

        <div class="settings-grid" id="imp-form" style="opacity:0.5;pointer-events:none">
          <label class="field-label">Judul Lagu
            <input type="text" id="imp-title" class="input-compact" placeholder="Judul Lagu" />
          </label>
          <label class="field-label">Artis
            <input type="text" id="imp-artist" class="input-compact" value="Custom Track" />
          </label>
          <label class="field-label">BPM (Terdeteksi Otomatis)
            <input type="number" id="imp-bpm" class="input-compact mono" step="0.5" min="40" max="300" value="120" />
          </label>
          <label class="field-label">Offset Awal (ms)
            <input type="number" id="imp-offset" class="input-compact mono" step="1" value="0" />
          </label>
          <label class="field-label">Tema Dunia 3D
            <select id="imp-biome" class="input-compact">
              ${BIOME_LIST.map((b) => `<option value="${b.id}">${b.name}</option>`).join('')}
            </select>
          </label>
          <label class="field-label">Chart Awal (AI Architect)
            <select id="imp-draft" class="input-compact">
              <option value="easy">AI Easy (Santai & Mengalir)</option>
              <option value="normal" selected>AI Normal (Seimbang & Musikal)</option>
              <option value="hard">AI Hard (Dinamis & Berpola)</option>
              <option value="expert">AI Expert (Cepat & Artistik)</option>
              <option value="empty">Kosong (Susun Manual dari Nol)</option>
            </select>
          </label>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px">
          <button id="imp-btn-play" class="btn-glass btn-compact" disabled>Simpan & Mainkan</button>
          <button id="imp-btn-editor" class="btn-primary btn-compact" disabled>Buka di Track Editor →</button>
        </div>
      </div>
    </div>
  `;

  parent.appendChild(overlay);

  const cleanup = () => {
    overlay.remove();
    cb.onClose();
  };

  overlay.querySelector('#imp-close')?.addEventListener('click', cleanup);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) cleanup();
  });

  const fileInput = overlay.querySelector('#imp-file-input') as HTMLInputElement;
  const statusEl = overlay.querySelector('#imp-status')!;
  const fileLabel = overlay.querySelector('#imp-file-label')!;
  const formEl = overlay.querySelector('#imp-form') as HTMLElement;
  const titleIn = overlay.querySelector('#imp-title') as HTMLInputElement;
  const artistIn = overlay.querySelector('#imp-artist') as HTMLInputElement;
  const bpmIn = overlay.querySelector('#imp-bpm') as HTMLInputElement;
  const offsetIn = overlay.querySelector('#imp-offset') as HTMLInputElement;
  const biomeSel = overlay.querySelector('#imp-biome') as HTMLSelectElement;
  const draftSel = overlay.querySelector('#imp-draft') as HTMLSelectElement;
  const btnEditor = overlay.querySelector('#imp-btn-editor') as HTMLButtonElement;
  const btnPlay = overlay.querySelector('#imp-btn-play') as HTMLButtonElement;

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    selectedFile = file;
    fileLabel.textContent = `🎵 ${file.name}`;
    statusEl.textContent = 'Mendekode audio & menganalisis spektrum melodi + BPM...';
    btnEditor.disabled = true;
    btnPlay.disabled = true;

    try {
      const tempKey = `import-preview-${Date.now()}`;
      const decoded = await audio.loadFromBlob(tempKey, file);
      durationMs = Math.round(decoded.duration * 1000);
      features = extractDeepAudioFeatures(decoded);

      const cleanTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      titleIn.value = cleanTitle || 'Lagu Impor';
      bpmIn.value = String(features.estimatedBpm);
      offsetIn.value = String(features.estimatedOffsetMs);

      formEl.style.opacity = '1';
      formEl.style.pointerEvents = 'auto';
      btnEditor.disabled = false;
      btnPlay.disabled = false;
      statusEl.textContent = `Siap! Durasi ${(durationMs / 1000).toFixed(1)} dtk • Deteksi ~${features.estimatedBpm} BPM (Offset ${features.estimatedOffsetMs}ms • ${features.sections.length} segmen).`;
    } catch {
      statusEl.textContent = 'Gagal membaca berkas audio. Pastikan format didukung oleh browser (MP3/WAV/OGG/M4A).';
      selectedFile = null;
    }
  });

  const submit = async (openEditor: boolean) => {
    if (!selectedFile) return;
    const id = `custom-${Date.now().toString(36)}`;
    const title = titleIn.value.trim() || 'Lagu Impor';
    const artist = artistIn.value.trim() || 'Custom Track';
    const bpm = Math.max(40, Math.min(300, parseFloat(bpmIn.value) || 120));
    const offsetMs = Math.round(parseFloat(offsetIn.value) || 0);
    const biome = biomeSel.value as BiomeId;
    const draftMode = draftSel.value as AiDifficulty | 'empty';

    const aiRes =
      draftMode !== 'empty' && features
        ? composeAiChartFromFeatures(features, {
            bpm,
            offsetMs,
            config: createAiConfigForDifficulty(draftMode),
          })
        : null;
    const notes = aiRes ? aiRes.notes : [];

    const coverMap: Record<BiomeId, string> = {
      'sunlit-morning': './covers/sunlit-morning.jpg',
      'sakura-breeze': './covers/sakura-drift.jpg',
      'amber-sunset': './covers/amber-boulevard.jpg',
      'alpine-autumn': './covers/autumn-velocity.jpg',
      'starlight-twilight': './covers/starlight-overdrive.jpg',
    };

    const record: CustomSongRecord = {
      id,
      title,
      artist,
      genre: 'Custom',
      bpm,
      offsetMs,
      durationMs,
      biome,
      coverDataUrl: coverMap[biome],
      audioBlob: selectedFile,
      audioFileName: selectedFile.name,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      chart: {
        id: `${id}-custom`,
        songId: id,
        title,
        artist,
        difficulty: aiRes ? aiRes.suggestedDifficulty : 'Custom',
        level: aiRes ? aiRes.suggestedLevel : 5,
        bpm,
        offsetMs,
        durationMs,
        biome,
        cover: coverMap[biome],
        totalJudgments: computeTotalJudgments(notes),
        notes,
      },
    };

    btnEditor.disabled = true;
    btnPlay.disabled = true;
    await cb.onImported(record, openEditor);
    overlay.remove();
  };

  btnEditor.addEventListener('click', () => void submit(true));
  btnPlay.addEventListener('click', () => void submit(false));

  return cleanup;
}
