import {
  composeAiChartFromFeatures,
  createAiConfigForDifficulty,
  inferAutoDifficultyFromFeatures,
} from '../editor/AiChartComposer';
import { composeChartWithGemini } from '../editor/GeminiChartComposer';
import {
  GEMINI_MODEL_ID,
  GEMINI_THINKING_LEVEL,
  GOOGLE_AI_STUDIO_API_KEY_URL,
  clearGeminiApiKey,
  loadAiPrefs,
  loadGeminiApiKey,
  saveAiPrefs,
  saveGeminiApiKey,
} from '../storage/geminiConfig';
import type { ChartData } from '../types/chart';
import type {
  AiChartConfig,
  AiChartGenerationResult,
  AiChoreographyStyle,
  AiDifficulty,
  AiEngineMode,
  AiFillScope,
  AiIntensityLevel,
  DeepAudioFeatures,
  GeminiChartConfig,
  MusicalSectionKind,
  OptionalAiDifficulty,
} from '../types/editor';

export interface AiChartModalState {
  engine: AiEngineMode;
  geminiConfig: GeminiChartConfig;
  localConfig: AiChartConfig;
  localDifficultyMode: OptionalAiDifficulty;
  lastResult: AiChartGenerationResult | null;
}

export interface AiChartModalCallbacks {
  getChart: () => ChartData;
  getPlayheadMs: () => number;
  ensureDeepFeatures: () => DeepAudioFeatures | null;
  getAudioBuffer: () => AudioBuffer | null;
  getAudioBlob: () => Promise<Blob | null>;
  onApplyResult: (
    result: AiChartGenerationResult,
    opts: { autoSyncTiming: boolean; applyMetadata: boolean; scope: AiFillScope }
  ) => void;
  onToast: (message: string) => void;
  onStateChange: (next: AiChartModalState) => void;
  onClose: () => void;
}

const OPTIONAL_DIFF_OPTIONS: Array<{ id: OptionalAiDifficulty; label: string }> = [
  { id: 'auto', label: 'Abaikan' },
  { id: 'easy', label: 'Easy' },
  { id: 'normal', label: 'Normal' },
  { id: 'hard', label: 'Hard' },
  { id: 'expert', label: 'Expert' },
  { id: 'master', label: 'Master' },
];

const SECTION_LABELS: Record<MusicalSectionKind, string> = {
  intro: 'Intro',
  verse: 'Verse',
  buildup: 'Build',
  chorus: 'Chorus',
  bridge: 'Bridge',
  outro: 'Outro',
};

function formatTimecodeShort(ms: number): string {
  const clamped = Math.max(0, ms);
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
  );
}

function renderIntensityOptions(selected: AiIntensityLevel): string {
  const opts: Array<{ val: AiIntensityLevel; label: string }> = [
    { val: 'off', label: 'Mati' },
    { val: 'low', label: 'Rendah' },
    { val: 'medium', label: 'Sedang' },
    { val: 'high', label: 'Tinggi' },
  ];
  return opts
    .map(
      (o) => `<option value="${o.val}" ${o.val === selected ? 'selected' : ''}>${o.label}</option>`
    )
    .join('');
}

export function createDefaultGeminiChartConfig(): GeminiChartConfig {
  return {
    difficulty: 'auto',
    customInstructions: '',
    scope: 'full',
    autoSyncTiming: false,
    applyMetadata: true,
  };
}

/**
 * On-demand frosted glass modal for Horizon Pulse's optional Dual AI Chart Studio
 * (AI Lokal Offline + Gemini 4 Helium Effort High).
 */
export function openAiChartModal(
  parent: HTMLElement,
  initialState: AiChartModalState,
  cb: AiChartModalCallbacks
): () => void {
  const prefs = loadAiPrefs();
  let state: AiChartModalState = {
    engine: initialState.engine || prefs.lastEngine,
    geminiConfig: { ...initialState.geminiConfig },
    localConfig: { ...initialState.localConfig },
    localDifficultyMode: initialState.localDifficultyMode,
    lastResult: initialState.lastResult,
  };

  let apiKey = loadGeminiApiKey();
  let rememberKey = prefs.rememberKey;
  let revealKey = false;

  let busy = false;
  let progressText = '';
  let errorText = '';
  let abortCtrl: AbortController | null = null;
  let closed = false;

  const overlay = document.createElement('div');
  overlay.className = 'overlay-modal ai-modal-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Asisten Chart AI');

  const syncState = () => {
    cb.onStateChange({
      engine: state.engine,
      geminiConfig: { ...state.geminiConfig },
      localConfig: { ...state.localConfig },
      localDifficultyMode: state.localDifficultyMode,
      lastResult: state.lastResult,
    });
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    abortCtrl?.abort();
    abortCtrl = null;
    window.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    cb.onClose();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
    }
  };
  window.addEventListener('keydown', onKeyDown, true);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && !busy) {
      cleanup();
    }
  });

  const renderResultSummary = (): string => {
    const res = state.lastResult;
    const features = cb.ensureDeepFeatures();
    const chart = cb.getChart();
    const sections = res?.sections ?? features?.sections ?? [];
    const dur = Math.max(1000, features?.durationMs ?? chart.durationMs);

    const sectionBar =
      sections.length > 0
        ? `<div class="ai-section-bar" title="Peta segmen musik">
            ${sections
              .map((s) => {
                const wPct = Math.max(2, ((s.endMs - s.startMs) / dur) * 100);
                const lbl = `${SECTION_LABELS[s.kind]}${s.isRepeatClimax ? ' (Mirror)' : ''}`;
                return `<span class="ai-sec-seg sec-${s.kind}" style="width:${wPct.toFixed(2)}%" title="${lbl} (${formatTimecodeShort(s.startMs)})"></span>`;
              })
              .join('')}
           </div>
           <div class="ai-sec-legend">
             <span><i class="ai-sec-dot" style="background:#64748b"></i>Intro/Outro</span>
             <span><i class="ai-sec-dot" style="background:#38bdf8"></i>Verse</span>
             <span><i class="ai-sec-dot" style="background:#f59e0b"></i>Build</span>
             <span><i class="ai-sec-dot" style="background:#f43f5e"></i>Chorus</span>
             <span><i class="ai-sec-dot" style="background:#a855f7"></i>Bridge</span>
           </div>`
        : '';

    if (!res) {
      if (!sectionBar) return '';
      return `
        <div class="ai-summary-card">
          <div class="insp-row-head"><span>Peta Struktur Terdeteksi</span><span class="mono" style="font-size:10px">${sections.length} Segmen</span></div>
          ${sectionBar}
        </div>
      `;
    }

    const engineBadge =
      res.engine === 'gemini'
        ? `Gemini 4 Helium`
        : 'AI Lokal';

    const conceptHtml = res.artisticConcept
      ? `<div class="ai-concept-box"><strong>Konsep Seni:</strong> ${escapeHtml(res.artisticConcept)}</div>`
      : '';

    const tokenParts: string[] = [];
    if (res.tokenUsage?.inputTokens) tokenParts.push(`In ${res.tokenUsage.inputTokens.toLocaleString('id-ID')}`);
    if (res.tokenUsage?.thoughtTokens) tokenParts.push(`Think ${res.tokenUsage.thoughtTokens.toLocaleString('id-ID')}`);
    if (res.tokenUsage?.outputTokens) tokenParts.push(`Out ${res.tokenUsage.outputTokens.toLocaleString('id-ID')}`);
    const tokenHtml =
      tokenParts.length > 0 ? `<div class="ai-token-note mono">${tokenParts.join(' • ')} token</div>` : '';

    return `
      <div class="ai-summary-card">
        <div class="insp-row-head">
          <span>Hasil Terakhir • ${engineBadge}</span>
          <span class="mono" style="font-size:10.5px">${escapeHtml(res.suggestedDifficulty)} LV.${res.suggestedLevel}</span>
        </div>
        ${sectionBar}
        <div class="stats-mini mono">
          <span>Total Note: <b>${res.stats.totalNotes}</b></span>
          <span>Combo: <b>${res.stats.totalJudgments}</b></span>
          <span>Tap/Spec: <b>${res.stats.tapCount} (${res.stats.specialCount}✦)</b></span>
          <span>Hold/Slide: <b>${res.stats.holdCount}H / ${res.stats.slideCount}S</b></span>
          <span>Double: <b>${res.stats.doubleCount}×</b></span>
          <span>Peak NPS: <b>${res.stats.peakNps}/dtk</b></span>
        </div>
        ${conceptHtml}
        ${tokenHtml}
      </div>
    `;
  };

  const renderGeminiBody = (): string => {
    const cfg = state.geminiConfig;
    const diffHelp =
      cfg.difficulty === 'auto'
        ? 'Diabaikan — Gemini menentukan kesulitan & level paling alami sesuai lagu.'
        : `Target diarahkan ke ${cfg.difficulty.charAt(0).toUpperCase() + cfg.difficulty.slice(1)}.`;

    return `
      <div class="ai-panel-stack">
        <div class="ai-key-box">
          <div class="ai-key-head">
            <label for="ai-gem-key" class="ai-field-title">API Key Gemini (Custom)</label>
            <a href="${GOOGLE_AI_STUDIO_API_KEY_URL}" target="_blank" rel="noopener noreferrer" class="ai-studio-link">
              Dapatkan API Key di Google AI Studio ↗
            </a>
          </div>
          <div class="ai-apikey-row">
            <input
              type="${revealKey ? 'text' : 'password'}"
              id="ai-gem-key"
              class="input-compact mono"
              placeholder="Tempel API Key Anda di sini (disimpan lokal di browser)"
              value="${escapeHtml(apiKey)}"
              autocomplete="off"
              spellcheck="false"
              ${busy ? 'disabled' : ''}
            />
            <button type="button" id="ai-gem-key-toggle" class="btn-mini" title="${revealKey ? 'Sembunyikan' : 'Tampilkan'} API Key">
              ${revealKey ? '🙈' : '👁'}
            </button>
            ${
              apiKey
                ? `<button type="button" id="ai-gem-key-clear" class="btn-mini" title="Hapus API Key tersimpan" ${busy ? 'disabled' : ''}>✕</button>`
                : ''
            }
          </div>
          <div class="ai-key-meta">
            <label class="ai-check-inline">
              <input type="checkbox" id="ai-gem-remember" ${rememberKey ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Ingat API Key di browser ini</span>
            </label>
            <span class="ai-model-chip mono">${GEMINI_MODEL_ID} • effort: ${GEMINI_THINKING_LEVEL}</span>
          </div>
        </div>

        <div class="ai-form-group">
          <div class="insp-row-head">
            <span>Tingkat Kesulitan <span class="muted" style="font-weight:400">(opsional)</span></span>
          </div>
          <div class="ai-diff-pills-6">
            ${OPTIONAL_DIFF_OPTIONS.map(
              (d) =>
                `<button type="button" class="ai-diff-pill diff-${d.id} ${cfg.difficulty === d.id ? 'active' : ''}" data-gem-diff="${d.id}" ${busy ? 'disabled' : ''}>${d.label}</button>`
            ).join('')}
          </div>
          <p class="insp-help">${diffHelp}</p>
        </div>

        <label class="field-label">
          <span>Instruksi Tambahan <span class="muted" style="font-weight:400">(opsional)</span></span>
          <textarea
            id="ai-gem-prompt"
            class="input-compact ai-textarea"
            rows="3"
            maxlength="1000"
            placeholder="Contoh: Fokus ke vokal & melodi piano, beri banyak slide halus di reff, minimalkan double chord di verse, buat klimaks dramatis."
            ${busy ? 'disabled' : ''}
          >${escapeHtml(cfg.customInstructions)}</textarea>
        </label>

        <div class="ai-options-row">
          <div class="ai-scope-pills">
            <button type="button" class="ai-scope-pill ${cfg.scope === 'full' ? 'active' : ''}" data-gem-scope="full" ${busy ? 'disabled' : ''}>Seluruh Lagu</button>
            <button type="button" class="ai-scope-pill ${cfg.scope === 'from-playhead' ? 'active' : ''}" data-gem-scope="from-playhead" ${busy ? 'disabled' : ''}>Playhead → Akhir</button>
          </div>
          <div class="ai-inline-toggles">
            <label class="ai-check-inline">
              <input type="checkbox" id="ai-gem-autosync" ${cfg.autoSyncTiming ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Auto-BPM & Offset</span>
            </label>
            <label class="ai-check-inline">
              <input type="checkbox" id="ai-gem-meta" ${cfg.applyMetadata ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Update Level</span>
            </label>
          </div>
        </div>

        ${
          progressText
            ? `<div class="ai-progress-box">
                <span class="ai-spinner" aria-hidden="true"></span>
                <span>${escapeHtml(progressText)}</span>
               </div>`
            : ''
        }

        ${
          errorText
            ? `<div class="ai-error-box">
                <span>${escapeHtml(errorText)}</span>
                <button type="button" id="ai-err-switch-local" class="btn-glass btn-sm">Gunakan AI Lokal</button>
               </div>`
            : ''
        }

        <div class="ai-modal-cta">
          <button type="button" id="ai-gem-run" class="ai-btn-submit" ${busy ? 'disabled' : ''}>
            ${busy ? 'Menyusun dengan Gemini...' : '✦ Susun Chart dengan Gemini 4 Helium'}
          </button>
          ${
            busy
              ? `<button type="button" id="ai-gem-cancel" class="btn-danger btn-sm">Batal</button>`
              : ''
          }
        </div>
      </div>
    `;
  };

  const renderLocalBody = (): string => {
    const cfg = state.localConfig;
    const diffMode = state.localDifficultyMode;
    const diffHelp =
      diffMode === 'auto'
        ? 'Diabaikan — AI Lokal memilih kesulitan otomatis dari BPM & energi audio.'
        : `Preset kesulitan ${diffMode.charAt(0).toUpperCase() + diffMode.slice(1)} aktif.`;

    return `
      <div class="ai-panel-stack">
        <div class="ai-form-group">
          <div class="insp-row-head">
            <span>Tingkat Kesulitan <span class="muted" style="font-weight:400">(opsional)</span></span>
            <span class="mono muted" style="font-size:10px">Seed #${cfg.seed}</span>
          </div>
          <div class="ai-diff-pills-6">
            ${OPTIONAL_DIFF_OPTIONS.map(
              (d) =>
                `<button type="button" class="ai-diff-pill diff-${d.id} ${diffMode === d.id ? 'active' : ''}" data-loc-diff="${d.id}" ${busy ? 'disabled' : ''}>${d.label}</button>`
            ).join('')}
          </div>
          <p class="insp-help">${diffHelp}</p>
        </div>

        <div class="ai-local-grid">
          <label class="field-label">Gaya Koreografi
            <select id="ai-loc-style" class="input-compact" ${busy ? 'disabled' : ''}>
              <option value="balanced" ${cfg.style === 'balanced' ? 'selected' : ''}>Seimbang (Artistik & Musikal)</option>
              <option value="melodic" ${cfg.style === 'melodic' ? 'selected' : ''}>Melodi & Flow (Kontur & Slide)</option>
              <option value="technical" ${cfg.style === 'technical' ? 'selected' : ''}>Teknis & Stream (Anti-Jack & Trill)</option>
              <option value="dynamic" ${cfg.style === 'dynamic' ? 'selected' : ''}>Groove & Chord (Aksen & Double)</option>
            </select>
          </label>

          <div>
            <div class="insp-row-head" style="margin-bottom:3px">
              <span>Kepadatan</span>
              <strong class="mono" id="ai-loc-density-val">${Math.round(cfg.densityScale * 100)}%</strong>
            </div>
            <input type="range" id="ai-loc-density" class="range-slider" min="0.7" max="1.3" step="0.05" value="${cfg.densityScale}" ${busy ? 'disabled' : ''} />
          </div>
        </div>

        <div class="ai-mix-grid-4">
          <label class="field-label">Hold Emas
            <select id="ai-loc-hold" class="input-compact" ${busy ? 'disabled' : ''}>${renderIntensityOptions(cfg.holdIntensity)}</select>
          </label>
          <label class="field-label">Slide Pink
            <select id="ai-loc-slide" class="input-compact" ${busy ? 'disabled' : ''}>${renderIntensityOptions(cfg.slideIntensity)}</select>
          </label>
          <label class="field-label">Double Chord
            <select id="ai-loc-chord" class="input-compact" ${busy ? 'disabled' : ''}>${renderIntensityOptions(cfg.chordIntensity)}</select>
          </label>
          <label class="field-label">Special Cyan
            <select id="ai-loc-special" class="input-compact" ${busy ? 'disabled' : ''}>${renderIntensityOptions(cfg.specialIntensity)}</select>
          </label>
        </div>

        <div class="ai-options-row">
          <div class="ai-scope-pills">
            <button type="button" class="ai-scope-pill ${cfg.scope === 'full' ? 'active' : ''}" data-loc-scope="full" ${busy ? 'disabled' : ''}>Seluruh Lagu</button>
            <button type="button" class="ai-scope-pill ${cfg.scope === 'from-playhead' ? 'active' : ''}" data-loc-scope="from-playhead" ${busy ? 'disabled' : ''}>Playhead → Akhir</button>
          </div>
          <div class="ai-inline-toggles">
            <label class="ai-check-inline">
              <input type="checkbox" id="ai-loc-mirror" ${cfg.motifMirroring ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Mirror Chorus</span>
            </label>
            <label class="ai-check-inline">
              <input type="checkbox" id="ai-loc-indep" ${cfg.handIndependence ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Hold+Tap</span>
            </label>
            <label class="ai-check-inline">
              <input type="checkbox" id="ai-loc-autosync" ${cfg.autoSyncTiming ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Auto-BPM</span>
            </label>
            <label class="ai-check-inline">
              <input type="checkbox" id="ai-loc-meta" ${cfg.applyMetadata ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Update Level</span>
            </label>
          </div>
        </div>

        ${
          errorText
            ? `<div class="ai-error-box"><span>${escapeHtml(errorText)}</span></div>`
            : ''
        }

        <div class="ai-modal-cta">
          <button type="button" id="ai-loc-run" class="ai-btn-submit" ${busy ? 'disabled' : ''}>
            ${busy ? 'Menyusun...' : 'Generate Chart AI Lokal'}
          </button>
          <button type="button" id="ai-loc-var" class="btn-glass btn-sm" title="Buat variasi seni baru" ${busy ? 'disabled' : ''}>🎲 Variasi</button>
        </div>
      </div>
    `;
  };

  const render = () => {
    if (closed) return;
    const chart = cb.getChart();
    overlay.innerHTML = `
      <div class="modal-card glass-panel ai-modal-card">
        <div class="modal-head">
          <div class="ai-modal-title-group">
            <h3>Asisten Chart AI</h3>
            <span class="muted ai-modal-sub">${escapeHtml(chart.title)} • ${chart.bpm} BPM • Opsional</span>
          </div>
          <button type="button" id="ai-modal-close" class="btn-icon" aria-label="Tutup">✕</button>
        </div>

        <div class="ai-engine-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="${state.engine === 'gemini'}" class="ai-engine-tab ${state.engine === 'gemini' ? 'active' : ''}" data-engine="gemini" ${busy ? 'disabled' : ''}>
            <span>✦ Gemini 4 Helium</span>
            <small>Cloud • Effort High</small>
          </button>
          <button type="button" role="tab" aria-selected="${state.engine === 'local'}" class="ai-engine-tab ${state.engine === 'local' ? 'active' : ''}" data-engine="local" ${busy ? 'disabled' : ''}>
            <span>AI Lokal</span>
            <small>Offline • Instan</small>
          </button>
        </div>

        ${state.engine === 'gemini' ? renderGeminiBody() : renderLocalBody()}
        ${renderResultSummary()}
      </div>
    `;

    bindEvents();
  };

  const runGemini = async () => {
    if (busy) return;
    errorText = '';

    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      errorText = 'Masukkan Gemini API Key terlebih dahulu atau buka link Google AI Studio di atas.';
      render();
      return;
    }

    if (rememberKey) {
      saveGeminiApiKey(trimmedKey);
    } else {
      clearGeminiApiKey();
    }
    saveAiPrefs({ rememberKey, lastEngine: 'gemini' });

    const features = cb.ensureDeepFeatures();
    if (!features) {
      errorText = 'Audio belum selesai dimuat untuk dianalisis.';
      render();
      return;
    }

    busy = true;
    progressText = 'Menyiapkan audio lagu...';
    abortCtrl = new AbortController();
    render();

    try {
      const audioBlob = await cb.getAudioBlob();
      const chart = cb.getChart();
      const result = await composeChartWithGemini({
        apiKey: trimmedKey,
        features,
        chartMeta: {
          title: chart.title,
          artist: chart.artist,
          bpm: chart.bpm,
          offsetMs: chart.offsetMs,
          durationMs: chart.durationMs,
        },
        config: { ...state.geminiConfig },
        audioBlob,
        audioBuffer: cb.getAudioBuffer(),
        audioFileName: `${chart.title}.mp3`,
        existingNotes: chart.notes,
        playheadMs: cb.getPlayheadMs(),
        signal: abortCtrl.signal,
        onProgress: (msg) => {
          if (closed) return;
          progressText = msg;
          const box = overlay.querySelector('.ai-progress-box span:last-child');
          if (box) box.textContent = msg;
        },
      });

      if (closed) return;
      state.lastResult = result;
      syncState();
      cb.onApplyResult(result, {
        autoSyncTiming: state.geminiConfig.autoSyncTiming,
        applyMetadata: state.geminiConfig.applyMetadata,
        scope: state.geminiConfig.scope,
      });
      progressText = '';
      errorText = '';
      cb.onToast(
        `Gemini 4 Helium (${result.suggestedDifficulty} LV.${result.suggestedLevel}): ${result.stats.totalNotes} note (Undo untuk batal)`
      );
    } catch (err) {
      if (closed) return;
      progressText = '';
      if (err instanceof DOMException && err.name === 'AbortError') {
        cb.onToast('Pembuatan chart Gemini dibatalkan');
      } else {
        errorText = err instanceof Error ? err.message : 'Gagal membuat chart dengan Gemini.';
      }
    } finally {
      busy = false;
      abortCtrl = null;
      if (!closed) render();
    }
  };

  const runLocal = (incrementSeed: boolean) => {
    if (busy) return;
    errorText = '';
    if (incrementSeed) {
      state.localConfig.seed = ((state.localConfig.seed + 1) % 999) + 1;
    }
    saveAiPrefs({ lastEngine: 'local' });

    const features = cb.ensureDeepFeatures();
    if (!features) {
      errorText = 'Audio belum selesai dimuat untuk dianalisis.';
      render();
      return;
    }

    busy = true;
    render();

    window.setTimeout(() => {
      if (closed) return;
      try {
        const effectiveDiff: AiDifficulty =
          state.localDifficultyMode === 'auto'
            ? inferAutoDifficultyFromFeatures(features)
            : state.localDifficultyMode;
        const chart = cb.getChart();
        const cfgToUse: AiChartConfig = {
          ...state.localConfig,
          difficulty: effectiveDiff,
        };
        const result = composeAiChartFromFeatures(features, {
          bpm: chart.bpm,
          offsetMs: chart.offsetMs,
          config: cfgToUse,
          existingNotes: chart.notes,
          playheadMs: cb.getPlayheadMs(),
        });
        result.engine = 'local';
        state.lastResult = result;
        syncState();
        cb.onApplyResult(result, {
          autoSyncTiming: state.localConfig.autoSyncTiming,
          applyMetadata: state.localConfig.applyMetadata,
          scope: state.localConfig.scope,
        });
        cb.onToast(
          `AI Lokal (${result.suggestedDifficulty} LV.${result.suggestedLevel}): ${result.stats.totalNotes} note (Undo untuk batal)`
        );
      } catch (err) {
        errorText = err instanceof Error ? err.message : 'Gagal menyusun chart lokal.';
      } finally {
        busy = false;
        if (!closed) render();
      }
    }, 16);
  };

  const bindEvents = () => {
    overlay.querySelector('#ai-modal-close')?.addEventListener('click', () => cleanup());

    overlay.querySelectorAll<HTMLButtonElement>('[data-engine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return;
        state.engine = btn.dataset.engine as AiEngineMode;
        errorText = '';
        progressText = '';
        saveAiPrefs({ lastEngine: state.engine });
        syncState();
        render();
      });
    });

    if (state.engine === 'gemini') {
      overlay.querySelector<HTMLInputElement>('#ai-gem-key')?.addEventListener('input', (e) => {
        apiKey = (e.target as HTMLInputElement).value;
        if (rememberKey) saveGeminiApiKey(apiKey);
      });
      overlay.querySelector('#ai-gem-key-toggle')?.addEventListener('click', () => {
        revealKey = !revealKey;
        render();
      });
      overlay.querySelector('#ai-gem-key-clear')?.addEventListener('click', () => {
        apiKey = '';
        clearGeminiApiKey();
        cb.onToast('API Key Gemini dihapus dari browser ini');
        render();
      });
      overlay.querySelector<HTMLInputElement>('#ai-gem-remember')?.addEventListener('change', (e) => {
        rememberKey = (e.target as HTMLInputElement).checked;
        saveAiPrefs({ rememberKey });
        if (rememberKey) saveGeminiApiKey(apiKey);
        else clearGeminiApiKey();
      });

      overlay.querySelectorAll<HTMLButtonElement>('[data-gem-diff]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.geminiConfig.difficulty = btn.dataset.gemDiff as OptionalAiDifficulty;
          syncState();
          render();
        });
      });

      overlay.querySelector<HTMLTextAreaElement>('#ai-gem-prompt')?.addEventListener('input', (e) => {
        state.geminiConfig.customInstructions = (e.target as HTMLTextAreaElement).value;
        syncState();
      });

      overlay.querySelectorAll<HTMLButtonElement>('[data-gem-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.geminiConfig.scope = btn.dataset.gemScope as AiFillScope;
          syncState();
          render();
        });
      });

      overlay.querySelector<HTMLInputElement>('#ai-gem-autosync')?.addEventListener('change', (e) => {
        state.geminiConfig.autoSyncTiming = (e.target as HTMLInputElement).checked;
        syncState();
      });
      overlay.querySelector<HTMLInputElement>('#ai-gem-meta')?.addEventListener('change', (e) => {
        state.geminiConfig.applyMetadata = (e.target as HTMLInputElement).checked;
        syncState();
      });

      overlay.querySelector('#ai-gem-run')?.addEventListener('click', () => void runGemini());
      overlay.querySelector('#ai-gem-cancel')?.addEventListener('click', () => {
        abortCtrl?.abort();
      });
      overlay.querySelector('#ai-err-switch-local')?.addEventListener('click', () => {
        state.engine = 'local';
        errorText = '';
        saveAiPrefs({ lastEngine: 'local' });
        syncState();
        render();
      });
    } else {
      overlay.querySelectorAll<HTMLButtonElement>('[data-loc-diff]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const picked = btn.dataset.locDiff as OptionalAiDifficulty;
          state.localDifficultyMode = picked;
          if (picked !== 'auto') {
            state.localConfig = createAiConfigForDifficulty(picked, {
              style: state.localConfig.style,
              densityScale: state.localConfig.densityScale,
              scope: state.localConfig.scope,
              autoSyncTiming: state.localConfig.autoSyncTiming,
              motifMirroring: state.localConfig.motifMirroring,
              applyMetadata: state.localConfig.applyMetadata,
              seed: state.localConfig.seed,
            });
          }
          syncState();
          render();
        });
      });

      overlay.querySelector<HTMLSelectElement>('#ai-loc-style')?.addEventListener('change', (e) => {
        state.localConfig.style = (e.target as HTMLSelectElement).value as AiChoreographyStyle;
        syncState();
      });
      const densVal = overlay.querySelector('#ai-loc-density-val');
      overlay.querySelector<HTMLInputElement>('#ai-loc-density')?.addEventListener('input', (e) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        state.localConfig.densityScale = val;
        if (densVal) densVal.textContent = `${Math.round(val * 100)}%`;
        syncState();
      });
      overlay.querySelector<HTMLSelectElement>('#ai-loc-hold')?.addEventListener('change', (e) => {
        state.localConfig.holdIntensity = (e.target as HTMLSelectElement).value as AiIntensityLevel;
        syncState();
      });
      overlay.querySelector<HTMLSelectElement>('#ai-loc-slide')?.addEventListener('change', (e) => {
        state.localConfig.slideIntensity = (e.target as HTMLSelectElement).value as AiIntensityLevel;
        syncState();
      });
      overlay.querySelector<HTMLSelectElement>('#ai-loc-chord')?.addEventListener('change', (e) => {
        state.localConfig.chordIntensity = (e.target as HTMLSelectElement).value as AiIntensityLevel;
        syncState();
      });
      overlay.querySelector<HTMLSelectElement>('#ai-loc-special')?.addEventListener('change', (e) => {
        state.localConfig.specialIntensity = (e.target as HTMLSelectElement).value as AiIntensityLevel;
        syncState();
      });
      overlay.querySelectorAll<HTMLButtonElement>('[data-loc-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.localConfig.scope = btn.dataset.locScope as AiFillScope;
          syncState();
          render();
        });
      });
      overlay.querySelector<HTMLInputElement>('#ai-loc-mirror')?.addEventListener('change', (e) => {
        state.localConfig.motifMirroring = (e.target as HTMLInputElement).checked;
        syncState();
      });
      overlay.querySelector<HTMLInputElement>('#ai-loc-indep')?.addEventListener('change', (e) => {
        state.localConfig.handIndependence = (e.target as HTMLInputElement).checked;
        syncState();
      });
      overlay.querySelector<HTMLInputElement>('#ai-loc-autosync')?.addEventListener('change', (e) => {
        state.localConfig.autoSyncTiming = (e.target as HTMLInputElement).checked;
        syncState();
      });
      overlay.querySelector<HTMLInputElement>('#ai-loc-meta')?.addEventListener('change', (e) => {
        state.localConfig.applyMetadata = (e.target as HTMLInputElement).checked;
        syncState();
      });
      overlay.querySelector('#ai-loc-run')?.addEventListener('click', () => runLocal(false));
      overlay.querySelector('#ai-loc-var')?.addEventListener('click', () => runLocal(true));
    }
  };

  parent.appendChild(overlay);
  render();

  return cleanup;
}
