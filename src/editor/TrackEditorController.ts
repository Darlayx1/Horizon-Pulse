import { BIOME_LIST } from '../data/biomes';
import {
  extractDeepAudioFeatures,
  extractWaveform,
} from '../audio/AudioAnalyzer';
import type { AudioEngine } from '../audio/AudioEngine';
import type { BiomeId, ChartData, LaneIndex } from '../types/chart';
import type {
  AiChartConfig,
  AiChartGenerationResult,
  AiChoreographyStyle,
  AiDifficulty,
  AiFillScope,
  AiIntensityLevel,
  DeepAudioFeatures,
  EditorTab,
  EditorTool,
  MusicalSectionKind,
  SnapDivision,
} from '../types/editor';
import {
  composeAiChartFromFeatures,
  createAiConfigForDifficulty,
} from './AiChartComposer';
import { EditorStateStore } from './EditorStateStore';
import { TimelineCanvas } from './TimelineCanvas';
import { LiveRecorder } from './LiveRecorder';

export interface TrackEditorHostCallbacks {
  onSave: (chart: ChartData) => Promise<void>;
  onPlaytest: (chart: ChartData, fromMs: number) => void;
  onExit: () => void;
  onToast: (message: string) => void;
}

const SNAP_OPTIONS: Array<{ value: SnapDivision; label: string }> = [
  { value: 1, label: '1/1' },
  { value: 2, label: '1/2' },
  { value: 3, label: '1/3' },
  { value: 4, label: '1/4' },
  { value: 6, label: '1/6' },
  { value: 8, label: '1/8' },
  { value: 12, label: '1/12' },
  { value: 16, label: '1/16' },
  { value: 0, label: 'Bebas' },
];

const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25];

const AI_DIFF_OPTIONS: Array<{ id: AiDifficulty; label: string }> = [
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

function formatTimecode(ms: number): string {
  const clamped = Math.max(0, ms);
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const millis = Math.floor(clamped % 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function inferInitialAiDifficulty(chart: ChartData): AiDifficulty {
  const d = chart.difficulty.trim().toLowerCase();
  if (d === 'easy') return 'easy';
  if (d === 'hard') return 'hard';
  if (d === 'expert') return 'expert';
  if (d === 'master') return 'master';
  if (chart.level >= 13) return 'master';
  if (chart.level >= 10) return 'expert';
  if (chart.level >= 7) return 'hard';
  if (chart.level <= 3) return 'easy';
  return 'normal';
}

export class TrackEditorController {
  private container: HTMLElement;
  private audio: AudioEngine;
  private cb: TrackEditorHostCallbacks;

  private store: EditorStateStore;
  private timeline: TimelineCanvas | null = null;
  private recorder: LiveRecorder;
  private deepFeatures: DeepAudioFeatures | null = null;
  private aiConfig: AiChartConfig;
  private lastAiResult: AiChartGenerationResult | null = null;
  private aiGenerating = false;

  private tool: EditorTool = 'tap';
  private snap: SnapDivision = 4;
  private activeTab: EditorTab = 'timing';
  private playbackRate = 1.0;
  private metronomeEnabled = true;
  private hitsoundPreview = true;
  private liveRecordMode = false;

  // Tap tempo state
  private tapTimestamps: number[] = [];

  // Transport loop & cleanup refs
  private rafId = 0;
  private lastBeatIndex = -999;
  private lastPreviewNoteMs = -1;
  private unsubscribeStore: (() => void) | null = null;
  private endPadListener: ((e: PointerEvent) => void) | null = null;

  // Cached DOM refs for fast 60fps HUD updates
  private timecodeEl: HTMLElement | null = null;
  private barBeatEl: HTMLElement | null = null;
  private playBtnEl: HTMLButtonElement | null = null;
  private statsEl: HTMLElement | null = null;
  private statusHintEl: HTMLElement | null = null;

  constructor(
    container: HTMLElement,
    audio: AudioEngine,
    chart: ChartData,
    cb: TrackEditorHostCallbacks,
    initialPlayheadMs = 0
  ) {
    this.container = container;
    this.audio = audio;
    this.cb = cb;
    this.store = new EditorStateStore(chart);
    this.recorder = new LiveRecorder(this.store);
    this.aiConfig = createAiConfigForDifficulty(inferInitialAiDifficulty(chart));

    this.renderShell();
    this.initTimeline(initialPlayheadMs);
    this.bindEvents();
    this.refreshInspectorUI();

    this.unsubscribeStore = this.store.subscribe(() => {
      this.timeline?.render();
      this.refreshToolbarState();
      this.refreshInspectorValues();
    });

    // Extract fast waveform immediately for timeline rendering; defer deep STFT slightly for instant UI paint
    const buf = this.audio.getCurrentBuffer();
    if (buf) {
      const wf = extractWaveform(buf, 80);
      this.timeline?.setWaveform(wf);
      window.setTimeout(() => {
        if (!this.deepFeatures && this.audio.getCurrentBuffer() === buf) {
          this.deepFeatures = extractDeepAudioFeatures(buf, wf);
          if (this.activeTab === 'ai') {
            this.refreshInspectorUI();
          }
        }
      }, 60);
    }
  }

  destroy(): void {
    this.stopLoop();
    this.audio.stop();
    this.unsubscribeStore?.();
    this.timeline?.destroy();
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    if (this.endPadListener) {
      window.removeEventListener('pointerup', this.endPadListener);
      window.removeEventListener('pointercancel', this.endPadListener);
      this.endPadListener = null;
    }
  }

  getChartSnapshot(): ChartData {
    return this.store.getSnapshot();
  }

  getPlayheadMs(): number {
    return this.timeline?.getPlayheadMs() ?? 0;
  }

  private ensureDeepFeatures(): DeepAudioFeatures | null {
    if (this.deepFeatures) return this.deepFeatures;
    const buf = this.audio.getCurrentBuffer();
    if (!buf) return null;
    this.deepFeatures = extractDeepAudioFeatures(buf);
    this.timeline?.setWaveform(this.deepFeatures.waveform);
    return this.deepFeatures;
  }

  private renderShell(): void {
    const chart = this.store.getChart();
    this.container.innerHTML = `
      <div class="editor-shell">
        <header class="editor-topbar">
          <div class="editor-top-left">
            <button id="ed-btn-back" class="btn-icon" title="Kembali" aria-label="Kembali">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg>
            </button>
            <div class="editor-title-group">
              <span class="editor-song-title" id="ed-header-title">${this.escapeHtml(chart.title)}</span>
              <span class="editor-song-sub" id="ed-header-sub">${chart.bpm} BPM • Offset ${chart.offsetMs}ms</span>
            </div>
          </div>

          <div class="editor-transport">
            <div class="editor-clock">
              <span id="ed-timecode" class="mono">00:00.000</span>
              <span id="ed-barbeat" class="mono muted">Bar 1.1</span>
            </div>
            <button id="ed-btn-undo" class="btn-icon" title="Undo" aria-label="Undo">↶</button>
            <button id="ed-btn-redo" class="btn-icon" title="Redo" aria-label="Redo">↷</button>
            <button id="ed-btn-play" class="btn-primary btn-compact" aria-label="Putar / Jeda">▶ Putar</button>
            <button id="ed-btn-test" class="btn-accent-warm btn-compact" aria-label="Test 3D">✦ Test 3D</button>
            <button id="ed-btn-save" class="btn-glass btn-compact" aria-label="Simpan">Simpan</button>
          </div>
        </header>

        <div class="editor-body">
          <!-- Left Thumb Dock: Note Tools, Live Record, Snap & Zoom -->
          <aside class="editor-dock-left">
            <div class="dock-section">
              <div class="dock-label">ALAT NOTE</div>
              <div class="tool-grid">
                <button class="tool-btn active" data-tool="tap" id="ed-tool-tap">
                  <span class="tool-dot tap"></span><span>Tap</span>
                </button>
                <button class="tool-btn" data-tool="hold" id="ed-tool-hold">
                  <span class="tool-dot hold"></span><span>Hold</span>
                </button>
                <button class="tool-btn" data-tool="slide" id="ed-tool-slide">
                  <span class="tool-dot slide"></span><span>Slide</span>
                </button>
                <button class="tool-btn" data-tool="select" id="ed-tool-select">
                  <span class="tool-glyph">✥</span><span>Pilih</span>
                </button>
                <button class="tool-btn" data-tool="erase" id="ed-tool-erase">
                  <span class="tool-glyph">✕</span><span>Hapus</span>
                </button>
                <button class="tool-btn tool-record" id="ed-btn-record">
                  <span class="rec-dot"></span><span>Rekam</span>
                </button>
              </div>
            </div>

            <div class="dock-section">
              <div class="dock-label">GRID SNAP</div>
              <div class="snap-pills" id="ed-snap-pills">
                ${SNAP_OPTIONS.map(
                  (s) =>
                    `<button class="snap-pill ${s.value === this.snap ? 'active' : ''}" data-snap="${s.value}">${s.label}</button>`
                ).join('')}
              </div>
            </div>

            <div class="dock-section">
              <div class="dock-label">ZOOM TIMELINE</div>
              <div class="zoom-row">
                <button id="ed-zoom-out" class="btn-mini">−</button>
                <span id="ed-zoom-val" class="mono">100%</span>
                <button id="ed-zoom-in" class="btn-mini">+</button>
              </div>
            </div>
          </aside>

          <!-- Center 4-Lane High-DPI Timeline Canvas + Optional Live Record Pads -->
          <main class="editor-stage">
            <div class="editor-hint-bar" id="ed-status-hint">
              Ketuk lajur untuk menambah Tap • Geser sisi kiri/kanan untuk scroll cepat
            </div>
            <canvas id="ed-timeline-canvas"></canvas>
            <div id="ed-live-pads" class="live-pads hidden">
              <div class="live-pad" data-lane="0"><span>L1</span></div>
              <div class="live-pad" data-lane="1"><span>L2</span></div>
              <div class="live-pad" data-lane="2"><span>L3</span></div>
              <div class="live-pad" data-lane="3"><span>L4</span></div>
            </div>
          </main>

          <!-- Right Inspector: Timing, AI Chart Architect, Actions, Info -->
          <aside class="editor-inspector">
            <div class="inspector-tabs">
              <button class="insp-tab active" data-tab="timing" id="ed-tab-timing">Timing</button>
              <button class="insp-tab insp-tab-ai" data-tab="ai" id="ed-tab-ai">✦ AI</button>
              <button class="insp-tab" data-tab="actions" id="ed-tab-actions">Aksi</button>
              <button class="insp-tab" data-tab="info" id="ed-tab-info">Info</button>
            </div>
            <div class="inspector-content" id="ed-inspector-body"></div>
          </aside>
        </div>
      </div>
    `;

    this.timecodeEl = this.container.querySelector('#ed-timecode');
    this.barBeatEl = this.container.querySelector('#ed-barbeat');
    this.playBtnEl = this.container.querySelector('#ed-btn-play');
    this.statusHintEl = this.container.querySelector('#ed-status-hint');
  }

  private initTimeline(initialPlayheadMs: number): void {
    const canvas = this.container.querySelector('#ed-timeline-canvas') as HTMLCanvasElement;
    this.timeline = new TimelineCanvas(canvas, this.store, {
      onPlayheadScrub: (ms) => {
        if (this.audio.isPlaying()) {
          this.audio.play(ms, this.playbackRate);
        }
        this.updateClockDisplay(ms);
      },
      onStatusHint: (txt) => {
        if (this.statusHintEl) this.statusHintEl.textContent = txt;
      },
    });
    this.timeline.setPlayheadMs(initialPlayheadMs);
    this.timeline.setSnap(this.snap);
    this.timeline.resize();
    this.updateClockDisplay(initialPlayheadMs);
    window.addEventListener('resize', this.handleResize);
  }

  private handleResize = (): void => {
    this.timeline?.resize();
  };

  private bindEvents(): void {
    // Topbar buttons
    this.container.querySelector('#ed-btn-back')?.addEventListener('click', () => {
      if (this.store.isDirty()) {
        // Auto-save smoothly before exiting so mobile users never lose edits!
        void this.saveNow(true);
      } else {
        this.cb.onExit();
      }
    });

    this.container.querySelector('#ed-btn-undo')?.addEventListener('click', () => this.store.undo());
    this.container.querySelector('#ed-btn-redo')?.addEventListener('click', () => this.store.redo());
    this.container.querySelector('#ed-btn-play')?.addEventListener('click', () => this.togglePlay());
    this.container.querySelector('#ed-btn-save')?.addEventListener('click', () => void this.saveNow(false));

    this.container.querySelector('#ed-btn-test')?.addEventListener('click', () => {
      this.audio.stop();
      this.cb.onPlaytest(this.store.getSnapshot(), this.getPlayheadMs());
    });

    // Tool buttons
    this.container.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.tool as EditorTool;
        this.selectTool(t);
      });
    });

    // Live Record Toggle
    this.container.querySelector('#ed-btn-record')?.addEventListener('click', () => {
      this.liveRecordMode = !this.liveRecordMode;
      this.container.querySelector('#ed-btn-record')?.classList.toggle('active', this.liveRecordMode);
      this.container.querySelector('#ed-live-pads')?.classList.toggle('hidden', !this.liveRecordMode);
      if (this.liveRecordMode) {
        if (this.statusHintEl) {
          this.statusHintEl.textContent =
            'MODE REKAM AKTIF — Ketuk / tahan / geser 4 pad bawah saat lagu berjalan!';
        }
        if (!this.audio.isPlaying()) this.togglePlay();
      } else {
        this.recorder.clear();
        this.updateToolHint();
      }
      this.timeline?.resize();
    });

    // Live Record 4-lane touch pads
    const padsEl = this.container.querySelector('#ed-live-pads') as HTMLElement;
    const padPointerLane = new Map<number, LaneIndex>();
    const mapPadLane = (clientX: number): LaneIndex => {
      const rect = padsEl.getBoundingClientRect();
      const idx = Math.floor(((clientX - rect.left) / Math.max(1, rect.width)) * 4);
      return Math.max(0, Math.min(3, idx)) as LaneIndex;
    };

    padsEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const lane = mapPadLane(e.clientX);
      padPointerLane.set(e.pointerId, lane);
      padsEl.querySelector(`[data-lane="${lane}"]`)?.classList.add('pressed');
      const nowMs = this.audio.isPlaying() ? this.audio.getCurrentTimeMs() : this.getPlayheadMs();
      this.recorder.pointerDown(e.pointerId, lane, nowMs);
      this.audio.getHitsound().playHit('PERFECT', 'tap');
    });

    padsEl.addEventListener('pointermove', (e) => {
      const prev = padPointerLane.get(e.pointerId);
      if (prev === undefined) return;
      e.preventDefault();
      const lane = mapPadLane(e.clientX);
      if (lane !== prev) {
        padsEl.querySelector(`[data-lane="${prev}"]`)?.classList.remove('pressed');
        padsEl.querySelector(`[data-lane="${lane}"]`)?.classList.add('pressed');
        padPointerLane.set(e.pointerId, lane);
      }
      const nowMs = this.audio.isPlaying() ? this.audio.getCurrentTimeMs() : this.getPlayheadMs();
      this.recorder.pointerMove(e.pointerId, lane, nowMs);
    });

    const endPad = (e: PointerEvent) => {
      const prev = padPointerLane.get(e.pointerId);
      if (prev === undefined) return;
      padPointerLane.delete(e.pointerId);
      padsEl.querySelector(`[data-lane="${prev}"]`)?.classList.remove('pressed');
      const nowMs = this.audio.isPlaying() ? this.audio.getCurrentTimeMs() : this.getPlayheadMs();
      const created = this.recorder.pointerUp(e.pointerId, nowMs);
      if (created === 'hold') this.audio.getHitsound().playHit('PERFECT', 'release');
    };
    this.endPadListener = endPad;
    window.addEventListener('pointerup', endPad);
    window.addEventListener('pointercancel', endPad);

    // Snap pills
    this.container.querySelectorAll<HTMLButtonElement>('[data-snap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.snap) as SnapDivision;
        this.snap = val;
        this.timeline?.setSnap(val);
        this.recorder.setSnap(val);
        this.container.querySelectorAll('.snap-pill').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    // Zoom
    const updateZoom = (delta: number) => {
      if (!this.timeline) return;
      const next = Math.max(75, Math.min(400, this.timeline.getZoom() + delta));
      this.timeline.setZoom(next);
      const pct = Math.round((next / 175) * 100);
      const el = this.container.querySelector('#ed-zoom-val');
      if (el) el.textContent = `${pct}%`;
    };
    this.container.querySelector('#ed-zoom-in')?.addEventListener('click', () => updateZoom(35));
    this.container.querySelector('#ed-zoom-out')?.addEventListener('click', () => updateZoom(-35));

    // Inspector Tabs
    this.container.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectTab(btn.dataset.tab as EditorTab);
      });
    });

    window.addEventListener('keydown', this.handleKeyDown);
  }

  private selectTab(tab: EditorTab): void {
    this.activeTab = tab;
    this.container.querySelectorAll<HTMLButtonElement>('.insp-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === tab);
    });
    this.refreshInspectorUI();
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') {
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      this.togglePlay();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.store.redo();
      else this.store.undo();
    } else if (e.key === '1') this.selectTool('tap');
    else if (e.key === '2') this.selectTool('hold');
    else if (e.key === '3') this.selectTool('slide');
    else if (e.key === '4') this.selectTool('select');
    else if (e.key === '5') this.selectTool('erase');
    else if (e.key === 'Delete' || e.key === 'Backspace') this.store.removeSelected();
  };

  private selectTool(t: EditorTool): void {
    this.tool = t;
    this.timeline?.setTool(t);
    this.container.querySelectorAll('[data-tool]').forEach((b) => {
      b.classList.toggle('active', (b as HTMLElement).dataset.tool === t);
    });
    this.updateToolHint();
  }

  private updateToolHint(): void {
    if (!this.statusHintEl) return;
    const hints: Record<EditorTool, string> = {
      tap: 'Tap: Ketuk lajur untuk pasang/lepas note Tap (2 note sejajar otomatis bergaris melintang)',
      hold: 'Hold: Sentuh & tarik ke atas untuk panjang Hold, atau seret ujung kuningnya',
      slide: 'Slide: Sentuh & geser ke atas sambil pindah lajur untuk membentuk kurva Slide',
      select: 'Pilih: Ketuk note untuk geser / pilih, atau tarik area kosong untuk scroll',
      erase: 'Hapus: Ketuk atau usap note pada timeline untuk menghapus cepat',
    };
    this.statusHintEl.textContent = hints[this.tool];
  }

  private togglePlay(): void {
    if (this.audio.isPlaying()) {
      const pausedAt = this.audio.pause();
      this.stopLoop();
      this.timeline?.setPlayheadMs(pausedAt);
      if (this.playBtnEl) this.playBtnEl.textContent = '▶ Putar';
    } else {
      const startMs = this.getPlayheadMs();
      this.lastBeatIndex = Math.floor(this.store.msToBeat(startMs));
      this.lastPreviewNoteMs = startMs;
      this.audio.play(startMs, this.playbackRate);
      if (this.playBtnEl) this.playBtnEl.textContent = '❚❚ Jeda';
      this.startLoop();
    }
  }

  private async saveNow(exitAfter: boolean): Promise<void> {
    await this.cb.onSave(this.store.getSnapshot());
    this.store.markSaved();
    this.cb.onToast('Chart berhasil disimpan!');
    if (exitAfter) this.cb.onExit();
  }

  private refreshToolbarState(): void {
    const undoBtn = this.container.querySelector('#ed-btn-undo') as HTMLButtonElement | null;
    const redoBtn = this.container.querySelector('#ed-btn-redo') as HTMLButtonElement | null;
    if (undoBtn) undoBtn.disabled = !this.store.canUndo();
    if (redoBtn) redoBtn.disabled = !this.store.canRedo();

    const chart = this.store.getChart();
    const titleEl = this.container.querySelector('#ed-header-title');
    const subEl = this.container.querySelector('#ed-header-sub');
    if (titleEl) titleEl.textContent = chart.title;
    if (subEl) subEl.textContent = `${chart.bpm} BPM • Offset ${chart.offsetMs}ms • ${chart.totalJudgments} Note`;
  }

  private runAiGeneration(incrementSeed = false): void {
    if (this.aiGenerating) return;
    if (incrementSeed) {
      this.aiConfig.seed = ((this.aiConfig.seed + 1) % 999) + 1;
    }
    this.aiGenerating = true;
    const genBtn = this.container.querySelector('#ed-ai-generate') as HTMLButtonElement | null;
    const varBtn = this.container.querySelector('#ed-ai-variation') as HTMLButtonElement | null;
    if (genBtn) {
      genBtn.disabled = true;
      genBtn.textContent = '⏳ Menganalisis & Menyusun...';
    }
    if (varBtn) varBtn.disabled = true;

    window.setTimeout(() => {
      try {
        const features = this.ensureDeepFeatures();
        if (!features) {
          this.cb.onToast('Audio belum siap untuk dianalisis AI');
          return;
        }
        const chart = this.store.getChart();
        const result = composeAiChartFromFeatures(features, {
          bpm: chart.bpm,
          offsetMs: chart.offsetMs,
          config: { ...this.aiConfig },
          existingNotes: chart.notes,
          playheadMs: this.getPlayheadMs(),
        });

        this.store.applyAiGeneration({
          notes: result.notes,
          bpm: this.aiConfig.autoSyncTiming ? result.suggestedBpm : undefined,
          offsetMs: this.aiConfig.autoSyncTiming ? result.suggestedOffsetMs : undefined,
          difficulty: this.aiConfig.applyMetadata ? result.suggestedDifficulty : undefined,
          level: this.aiConfig.applyMetadata ? result.suggestedLevel : undefined,
        });

        this.lastAiResult = result;
        this.audio.getHitsound().playUiTap();
        const scopeLabel = this.aiConfig.scope === 'from-playhead' ? 'dari playhead' : 'awal→akhir';
        this.cb.onToast(
          `✦ AI Chart (${result.suggestedDifficulty} LV.${result.suggestedLevel}) ${scopeLabel}: ${result.stats.totalNotes} note (Undo untuk batal)`
        );
      } finally {
        this.aiGenerating = false;
        if (this.activeTab === 'ai') {
          this.refreshInspectorUI();
        }
      }
    }, 16);
  }

  private renderIntensityOptions(selected: AiIntensityLevel): string {
    const opts: Array<{ val: AiIntensityLevel; label: string }> = [
      { val: 'off', label: 'Mati' },
      { val: 'low', label: 'Rendah' },
      { val: 'medium', label: 'Sedang' },
      { val: 'high', label: 'Tinggi' },
    ];
    return opts
      .map((o) => `<option value="${o.val}" ${o.val === selected ? 'selected' : ''}>${o.label}</option>`)
      .join('');
  }

  private refreshInspectorUI(): void {
    const body = this.container.querySelector('#ed-inspector-body');
    if (!body) return;
    const chart = this.store.getChart();

    if (this.activeTab === 'timing') {
      body.innerHTML = `
        <div class="insp-card">
          <div class="insp-row-head">
            <span>BPM (Tempo)</span>
            <strong class="mono" id="ed-bpm-display">${chart.bpm}</strong>
          </div>
          <div class="stepper-grid">
            <button class="btn-mini" data-bpm-delta="-1">-1</button>
            <button class="btn-mini" data-bpm-delta="-0.1">-0.1</button>
            <input type="number" id="ed-bpm-input" class="input-compact mono" step="0.1" min="40" max="300" value="${chart.bpm}" />
            <button class="btn-mini" data-bpm-delta="0.1">+0.1</button>
            <button class="btn-mini" data-bpm-delta="1">+1</button>
          </div>
          <div class="btn-row-2">
            <button id="ed-btn-tap-tempo" class="btn-glass btn-sm">Tap Tempo</button>
            <button id="ed-btn-auto-bpm" class="btn-glass btn-sm">Deteksi Auto</button>
          </div>
        </div>

        <div class="insp-card">
          <div class="insp-row-head">
            <span>Offset (Sinkron Beat 1)</span>
            <strong class="mono" id="ed-offset-display">${chart.offsetMs} ms</strong>
          </div>
          <input type="range" id="ed-offset-slider" class="range-slider" min="-500" max="3000" step="1" value="${Math.max(-500, Math.min(3000, chart.offsetMs))}" />
          <div class="stepper-grid-4">
            <button class="btn-mini" data-off-delta="-10">-10</button>
            <button class="btn-mini" data-off-delta="-1">-1</button>
            <button class="btn-mini" data-off-delta="1">+1</button>
            <button class="btn-mini" data-off-delta="10">+10</button>
          </div>
        </div>

        <div class="insp-card">
          <div class="insp-row-head"><span>Kecepatan Putar</span></div>
          <div class="speed-pills">
            ${SPEED_OPTIONS.map(
              (s) => `<button class="speed-pill ${s === this.playbackRate ? 'active' : ''}" data-speed="${s}">${s}×</button>`
            ).join('')}
          </div>
          <div class="toggle-stack">
            <label class="toggle-row">
              <span>Metronome Ketukan</span>
              <input type="checkbox" id="ed-chk-metro" ${this.metronomeEnabled ? 'checked' : ''} />
            </label>
            <label class="toggle-row">
              <span>Bunyi Hitsound Note</span>
              <input type="checkbox" id="ed-chk-hit" ${this.hitsoundPreview ? 'checked' : ''} />
            </label>
          </div>
        </div>
      `;

      // Bind Timing tab controls
      body.querySelectorAll<HTMLButtonElement>('[data-bpm-delta]').forEach((b) => {
        b.addEventListener('click', () => {
          this.store.setBpm(this.store.getChart().bpm + Number(b.dataset.bpmDelta));
        });
      });
      body.querySelector('#ed-bpm-input')?.addEventListener('change', (e) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        if (!Number.isNaN(val)) this.store.setBpm(val);
      });

      body.querySelector('#ed-btn-tap-tempo')?.addEventListener('click', () => {
        const now = performance.now();
        this.tapTimestamps = this.tapTimestamps.filter((t) => now - t < 2600);
        this.tapTimestamps.push(now);
        this.audio.getHitsound().playUiTap();
        if (this.tapTimestamps.length >= 3) {
          let sum = 0;
          for (let i = 1; i < this.tapTimestamps.length; i++) {
            sum += this.tapTimestamps[i] - this.tapTimestamps[i - 1];
          }
          const avgMs = sum / (this.tapTimestamps.length - 1);
          const bpm = Math.round((60_000 / avgMs) * 2) / 2;
          this.store.setBpm(bpm);
          this.cb.onToast(`Tap Tempo: ${bpm} BPM`);
        }
      });

      body.querySelector('#ed-btn-auto-bpm')?.addEventListener('click', () => {
        const feat = this.ensureDeepFeatures();
        if (!feat) return;
        this.store.setBpm(feat.estimatedBpm);
        this.store.setOffsetMs(feat.estimatedOffsetMs);
        this.cb.onToast(
          `Terdeteksi ~${feat.estimatedBpm} BPM • Offset ${feat.estimatedOffsetMs}ms`
        );
      });

      body.querySelector('#ed-offset-slider')?.addEventListener('input', (e) => {
        this.store.setOffsetMs(Number((e.target as HTMLInputElement).value));
      });
      body.querySelectorAll<HTMLButtonElement>('[data-off-delta]').forEach((b) => {
        b.addEventListener('click', () => {
          this.store.setOffsetMs(this.store.getChart().offsetMs + Number(b.dataset.offDelta));
        });
      });

      body.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => {
        b.addEventListener('click', () => {
          this.playbackRate = Number(b.dataset.speed);
          body.querySelectorAll('.speed-pill').forEach((p) => p.classList.remove('active'));
          b.classList.add('active');
          if (this.audio.isPlaying()) {
            this.audio.play(this.audio.getCurrentTimeMs(), this.playbackRate);
          }
        });
      });

      body.querySelector('#ed-chk-metro')?.addEventListener('change', (e) => {
        this.metronomeEnabled = (e.target as HTMLInputElement).checked;
      });
      body.querySelector('#ed-chk-hit')?.addEventListener('change', (e) => {
        this.hitsoundPreview = (e.target as HTMLInputElement).checked;
      });
    } else if (this.activeTab === 'ai') {
      const cfg = this.aiConfig;
      const sections = this.lastAiResult?.sections ?? this.deepFeatures?.sections ?? [];
      const dur = Math.max(1000, this.deepFeatures?.durationMs ?? chart.durationMs);
      const sectionBarHtml =
        sections.length > 0
          ? `<div class="ai-section-bar" title="Peta segmen musik yang terdeteksi AI">${sections
              .map((s) => {
                const wPct = Math.max(2, ((s.endMs - s.startMs) / dur) * 100);
                const lbl = `${SECTION_LABELS[s.kind]}${s.isRepeatClimax ? ' (Mirror)' : ''}`;
                return `<span class="ai-sec-seg sec-${s.kind}" style="width:${wPct.toFixed(2)}%" title="${lbl} (${formatTimecode(s.startMs)})"></span>`;
              })
              .join('')}</div>
             <div class="ai-sec-legend">
               <span><i class="ai-sec-dot" style="background:#64748b"></i>Intro/Outro</span>
               <span><i class="ai-sec-dot" style="background:#38bdf8"></i>Verse</span>
               <span><i class="ai-sec-dot" style="background:#f59e0b"></i>Build</span>
               <span><i class="ai-sec-dot" style="background:#f43f5e"></i>Chorus</span>
               <span><i class="ai-sec-dot" style="background:#a855f7"></i>Bridge</span>
             </div>`
          : `<p class="insp-help">Tekan Generate untuk memindai spektrum melodi & struktur lagu penuh.</p>`;

      const res = this.lastAiResult;
      const resultHtml = res
        ? `
          <div class="stats-mini mono">
            <span>Estimasi: <b>LV.${res.suggestedLevel} (${res.suggestedDifficulty})</b></span>
            <span>Peak NPS: <b>${res.stats.peakNps}/dtk</b></span>
            <span>Tap/Spec: <b>${res.stats.tapCount} (${res.stats.specialCount}✦)</b></span>
            <span>Hold/Slide: <b>${res.stats.holdCount}H / ${res.stats.slideCount}S</b></span>
            <span>Double: <b>${res.stats.doubleCount}×</b></span>
            <span>Total Combo: <b>${res.stats.totalJudgments}</b></span>
          </div>
        `
        : '';

      body.innerHTML = `
        <div class="insp-card insp-card-ai">
          <div class="insp-row-head">
            <span>✦ AI Chart Architect</span>
            <span class="mono" style="font-size:10px;color:#7dd3fc">Seed #${cfg.seed}</span>
          </div>
          <p class="insp-help">Analisis spektral 4-band & kontur melodi untuk mengisi chart penuh awal hingga akhir secara artistik.</p>

          <label class="field-label">Tingkat Kesulitan
            <div class="ai-diff-pills" id="ed-ai-diff-pills">
              ${AI_DIFF_OPTIONS.map(
                (d) =>
                  `<button class="ai-diff-pill diff-${d.id} ${cfg.difficulty === d.id ? 'active' : ''}" data-ai-diff="${d.id}">${d.label}</button>`
              ).join('')}
            </div>
          </label>

          <label class="field-label">Gaya Seni & Koreografi Lajur
            <select id="ed-ai-style" class="input-compact">
              <option value="balanced" ${cfg.style === 'balanced' ? 'selected' : ''}>Seimbang (Artistik & Musikal)</option>
              <option value="melodic" ${cfg.style === 'melodic' ? 'selected' : ''}>Melodi & Flow (Kontur & Slide)</option>
              <option value="technical" ${cfg.style === 'technical' ? 'selected' : ''}>Teknis & Stream (Anti-Jack & Trill)</option>
              <option value="dynamic" ${cfg.style === 'dynamic' ? 'selected' : ''}>Groove & Chord (Aksen & Double)</option>
            </select>
          </label>

          <div>
            <div class="insp-row-head" style="margin-bottom:3px">
              <span>Kepadatan Note</span>
              <strong class="mono" id="ed-ai-density-val">${Math.round(cfg.densityScale * 100)}%</strong>
            </div>
            <input type="range" id="ed-ai-density" class="range-slider" min="0.7" max="1.3" step="0.05" value="${cfg.densityScale}" />
          </div>

          <div class="ai-mix-grid">
            <label class="field-label">Hold Emas
              <select id="ed-ai-hold" class="input-compact">${this.renderIntensityOptions(cfg.holdIntensity)}</select>
            </label>
            <label class="field-label">Slide Pink
              <select id="ed-ai-slide" class="input-compact">${this.renderIntensityOptions(cfg.slideIntensity)}</select>
            </label>
            <label class="field-label">Double Chord
              <select id="ed-ai-chord" class="input-compact">${this.renderIntensityOptions(cfg.chordIntensity)}</select>
            </label>
            <label class="field-label">Special Cyan
              <select id="ed-ai-special" class="input-compact">${this.renderIntensityOptions(cfg.specialIntensity)}</select>
            </label>
          </div>
        </div>

        <div class="insp-card">
          <div class="insp-row-head"><span>Cakupan & Kecerdasan Pola</span></div>
          <div class="ai-scope-pills">
            <button class="ai-scope-pill ${cfg.scope === 'full' ? 'active' : ''}" data-ai-scope="full">Seluruh Lagu</button>
            <button class="ai-scope-pill ${cfg.scope === 'from-playhead' ? 'active' : ''}" data-ai-scope="from-playhead">Playhead → Akhir</button>
          </div>
          <div class="toggle-stack">
            <label class="toggle-row">
              <span>Cerminkan Motif Chorus</span>
              <input type="checkbox" id="ed-ai-mirror" ${cfg.motifMirroring ? 'checked' : ''} />
            </label>
            <label class="toggle-row">
              <span>Independensi Tangan (Hold+Tap)</span>
              <input type="checkbox" id="ed-ai-indep" ${cfg.handIndependence ? 'checked' : ''} />
            </label>
            <label class="toggle-row">
              <span>Auto-Sinkron BPM & Offset</span>
              <input type="checkbox" id="ed-ai-autosync" ${cfg.autoSyncTiming ? 'checked' : ''} />
            </label>
            <label class="toggle-row">
              <span>Perbarui Level & Kesulitan</span>
              <input type="checkbox" id="ed-ai-meta" ${cfg.applyMetadata ? 'checked' : ''} />
            </label>
          </div>

          <div class="ai-cta-row" style="margin-top:4px">
            <button id="ed-ai-generate" class="ai-btn-generate" ${this.aiGenerating ? 'disabled' : ''}>
              ${this.aiGenerating ? '⏳ Menyusun...' : '✦ Generate Chart AI'}
            </button>
            <button id="ed-ai-variation" class="btn-glass btn-sm" title="Buat variasi seni baru" ${this.aiGenerating ? 'disabled' : ''}>🎲 Variasi</button>
          </div>
        </div>

        <div class="insp-card">
          <div class="insp-row-head">
            <span>Struktur & Ringkasan AI</span>
            <span class="mono" style="font-size:10px">${sections.length > 0 ? `${sections.length} Segmen` : ''}</span>
          </div>
          ${sectionBarHtml}
          ${resultHtml}
        </div>
      `;

      // Bind AI tab events
      body.querySelectorAll<HTMLButtonElement>('[data-ai-diff]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const diff = btn.dataset.aiDiff as AiDifficulty;
          const preset = createAiConfigForDifficulty(diff, {
            style: this.aiConfig.style,
            densityScale: this.aiConfig.densityScale,
            scope: this.aiConfig.scope,
            autoSyncTiming: this.aiConfig.autoSyncTiming,
            motifMirroring: this.aiConfig.motifMirroring,
            applyMetadata: this.aiConfig.applyMetadata,
            seed: this.aiConfig.seed,
          });
          this.aiConfig = preset;
          this.refreshInspectorUI();
        });
      });

      body.querySelector('#ed-ai-style')?.addEventListener('change', (e) => {
        this.aiConfig.style = (e.target as HTMLSelectElement).value as AiChoreographyStyle;
      });

      const densVal = body.querySelector('#ed-ai-density-val');
      body.querySelector('#ed-ai-density')?.addEventListener('input', (e) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        this.aiConfig.densityScale = val;
        if (densVal) densVal.textContent = `${Math.round(val * 100)}%`;
      });

      body.querySelector('#ed-ai-hold')?.addEventListener('change', (e) => {
        this.aiConfig.holdIntensity = (e.target as HTMLSelectElement).value as AiIntensityLevel;
      });
      body.querySelector('#ed-ai-slide')?.addEventListener('change', (e) => {
        this.aiConfig.slideIntensity = (e.target as HTMLSelectElement).value as AiIntensityLevel;
      });
      body.querySelector('#ed-ai-chord')?.addEventListener('change', (e) => {
        this.aiConfig.chordIntensity = (e.target as HTMLSelectElement).value as AiIntensityLevel;
      });
      body.querySelector('#ed-ai-special')?.addEventListener('change', (e) => {
        this.aiConfig.specialIntensity = (e.target as HTMLSelectElement).value as AiIntensityLevel;
      });

      body.querySelectorAll<HTMLButtonElement>('[data-ai-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.aiConfig.scope = btn.dataset.aiScope as AiFillScope;
          body.querySelectorAll('.ai-scope-pill').forEach((p) => p.classList.remove('active'));
          btn.classList.add('active');
        });
      });

      body.querySelector('#ed-ai-mirror')?.addEventListener('change', (e) => {
        this.aiConfig.motifMirroring = (e.target as HTMLInputElement).checked;
      });
      body.querySelector('#ed-ai-indep')?.addEventListener('change', (e) => {
        this.aiConfig.handIndependence = (e.target as HTMLInputElement).checked;
      });
      body.querySelector('#ed-ai-autosync')?.addEventListener('change', (e) => {
        this.aiConfig.autoSyncTiming = (e.target as HTMLInputElement).checked;
      });
      body.querySelector('#ed-ai-meta')?.addEventListener('change', (e) => {
        this.aiConfig.applyMetadata = (e.target as HTMLInputElement).checked;
      });

      body.querySelector('#ed-ai-generate')?.addEventListener('click', () => {
        this.runAiGeneration(false);
      });
      body.querySelector('#ed-ai-variation')?.addEventListener('click', () => {
        this.runAiGeneration(true);
      });
    } else if (this.activeTab === 'actions') {
      body.innerHTML = `
        <div class="insp-card">
          <div class="insp-row-head"><span>Sunting Pola Note</span></div>
          <div class="action-grid">
            <button id="ed-act-mirror" class="btn-glass btn-sm">⇄ Mirror Lajur</button>
            <button id="ed-act-quantize" class="btn-glass btn-sm">⊞ Quantize Grid</button>
            <button id="ed-act-copy" class="btn-glass btn-sm">⧉ Salin Pilihan</button>
            <button id="ed-act-paste" class="btn-glass btn-sm">⎀ Tempel Di Sini</button>
            <button id="ed-act-shift-back" class="btn-glass btn-sm">↑ Geser -1 Grid</button>
            <button id="ed-act-shift-fwd" class="btn-glass btn-sm">↓ Geser +1 Grid</button>
            <button id="ed-act-selall" class="btn-glass btn-sm">☑ Pilih Semua</button>
            <button id="ed-act-del" class="btn-danger btn-sm">✕ Hapus Pilihan</button>
          </div>
        </div>

        <div class="insp-card insp-card-ai">
          <div class="insp-row-head"><span>✦ AI Chart Architect</span></div>
          <p class="insp-help">Isi penuh seluruh chart dari awal hingga akhir secara cerdas & artistik dengan 5 tingkat kesulitan dan kustomisasi pola.</p>
          <button id="ed-act-open-ai" class="ai-btn-generate full-w">Buka Panel Konfigurasi ✦ AI →</button>
          <button id="ed-act-clear" class="btn-danger btn-sm full-w" style="margin-top:4px">Kosongkan Semua Note</button>
        </div>
      `;

      body.querySelector('#ed-act-mirror')?.addEventListener('click', () => {
        this.store.mirrorLanes();
        this.cb.onToast('Lajur di-mirror (L1↔L4, L2↔L3)');
      });
      body.querySelector('#ed-act-quantize')?.addEventListener('click', () => {
        this.store.quantize(this.snap === 0 ? 4 : this.snap);
        this.cb.onToast('Note dirapikan ke grid ketukan');
      });
      body.querySelector('#ed-act-copy')?.addEventListener('click', () => {
        const count = this.store.copySelected();
        this.cb.onToast(count > 0 ? `${count} note disalin` : 'Pilih note terlebih dahulu');
      });
      body.querySelector('#ed-act-paste')?.addEventListener('click', () => {
        const count = this.store.pasteAt(this.getPlayheadMs());
        this.cb.onToast(count > 0 ? `${count} note ditempel di playhead` : 'Clipboard kosong');
      });
      const stepMs = () => this.store.getBeatMs() / (this.snap === 0 ? 4 : this.snap);
      body.querySelector('#ed-act-shift-back')?.addEventListener('click', () => this.store.shiftTime(-stepMs()));
      body.querySelector('#ed-act-shift-fwd')?.addEventListener('click', () => this.store.shiftTime(stepMs()));
      body.querySelector('#ed-act-selall')?.addEventListener('click', () => this.store.selectAll());
      body.querySelector('#ed-act-del')?.addEventListener('click', () => this.store.removeSelected());

      body.querySelector('#ed-act-open-ai')?.addEventListener('click', () => {
        this.selectTab('ai');
      });

      body.querySelector('#ed-act-clear')?.addEventListener('click', () => {
        this.store.replaceAllNotes([]);
        this.cb.onToast('Semua note dikosongkan (tekan Undo untuk batal)');
      });
    } else {
      // Info & Export/Import Tab
      body.innerHTML = `
        <div class="insp-card">
          <label class="field-label">Judul Lagu
            <input type="text" id="ed-info-title" class="input-compact" value="${this.escapeHtml(chart.title)}" />
          </label>
          <label class="field-label">Artis
            <input type="text" id="ed-info-artist" class="input-compact" value="${this.escapeHtml(chart.artist)}" />
          </label>
          <div class="field-row-2">
            <label class="field-label">Kesulitan
              <input type="text" id="ed-info-diff" class="input-compact" value="${this.escapeHtml(chart.difficulty)}" />
            </label>
            <label class="field-label">Level (1–15)
              <input type="number" id="ed-info-lvl" class="input-compact mono" min="1" max="15" value="${chart.level}" />
            </label>
          </div>
          <label class="field-label">Tema Dunia 3D
            <select id="ed-info-biome" class="input-compact">
              ${BIOME_LIST.map(
                (b) => `<option value="${b.id}" ${b.id === chart.biome ? 'selected' : ''}>${b.name}</option>`
              ).join('')}
            </select>
          </label>
        </div>

        <div class="insp-card">
          <div class="insp-row-head"><span>Statistik Chart</span></div>
          <div id="ed-stats-box" class="stats-mini mono"></div>
          <div class="btn-row-2" style="margin-top:8px">
            <button id="ed-btn-export" class="btn-glass btn-sm">Ekspor JSON</button>
            <button id="ed-btn-import" class="btn-glass btn-sm">Impor JSON</button>
            <input type="file" id="ed-file-import" accept=".json,.hpchart.json" hidden />
          </div>
        </div>
      `;

      this.statsEl = body.querySelector('#ed-stats-box');
      this.refreshInspectorValues();

      body.querySelector('#ed-info-title')?.addEventListener('change', (e) => {
        this.store.setMetadata({ title: (e.target as HTMLInputElement).value.trim() || 'Untitled' });
      });
      body.querySelector('#ed-info-artist')?.addEventListener('change', (e) => {
        this.store.setMetadata({ artist: (e.target as HTMLInputElement).value.trim() || 'Custom Artist' });
      });
      body.querySelector('#ed-info-diff')?.addEventListener('change', (e) => {
        this.store.setMetadata({ difficulty: (e.target as HTMLInputElement).value.trim() || 'Custom' });
      });
      body.querySelector('#ed-info-lvl')?.addEventListener('change', (e) => {
        this.store.setMetadata({ level: Number((e.target as HTMLInputElement).value) || 5 });
      });
      body.querySelector('#ed-info-biome')?.addEventListener('change', (e) => {
        this.store.setMetadata({ biome: (e.target as HTMLSelectElement).value as BiomeId });
      });

      body.querySelector('#ed-btn-export')?.addEventListener('click', () => {
        const json = this.store.exportJson();
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${chart.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.hpchart.json`;
        a.click();
        URL.revokeObjectURL(url);
        this.cb.onToast('File .hpchart.json diunduh');
      });

      const fileIn = body.querySelector('#ed-file-import') as HTMLInputElement;
      body.querySelector('#ed-btn-import')?.addEventListener('click', () => fileIn.click());
      fileIn.addEventListener('change', async () => {
        const f = fileIn.files?.[0];
        if (!f) return;
        const text = await f.text();
        const res = this.store.importJson(text);
        this.cb.onToast(res.ok ? 'Chart JSON berhasil diimpor!' : res.error ?? 'Impor gagal');
        fileIn.value = '';
      });
    }

    this.refreshToolbarState();
  }

  private refreshInspectorValues(): void {
    const chart = this.store.getChart();
    const bpmDisp = this.container.querySelector('#ed-bpm-display');
    const bpmIn = this.container.querySelector('#ed-bpm-input') as HTMLInputElement | null;
    if (bpmDisp) bpmDisp.textContent = String(chart.bpm);
    if (bpmIn && document.activeElement !== bpmIn) bpmIn.value = String(chart.bpm);

    const offDisp = this.container.querySelector('#ed-offset-display');
    const offSlider = this.container.querySelector('#ed-offset-slider') as HTMLInputElement | null;
    if (offDisp) offDisp.textContent = `${chart.offsetMs} ms`;
    if (offSlider && document.activeElement !== offSlider) {
      offSlider.value = String(Math.max(-500, Math.min(3000, chart.offsetMs)));
    }

    if (this.statsEl) {
      const tap = chart.notes.filter((n) => n.type === 'tap').length;
      const hold = chart.notes.filter((n) => n.type === 'hold').length;
      const slide = chart.notes.filter((n) => n.type === 'slide').length;
      this.statsEl.innerHTML = `
        <span>Tap: <b>${tap}</b></span>
        <span>Hold: <b>${hold}</b></span>
        <span>Slide: <b>${slide}</b></span>
        <span>Total Combo: <b>${chart.totalJudgments}</b></span>
      `;
    }
  }

  private updateClockDisplay(ms: number): void {
    if (this.timecodeEl) this.timecodeEl.textContent = formatTimecode(ms);
    if (this.barBeatEl) {
      const beatFloat = Math.max(0, this.store.msToBeat(ms));
      const bar = Math.floor(beatFloat / 4) + 1;
      const beat = Math.floor(beatFloat % 4) + 1;
      this.barBeatEl.textContent = `Bar ${bar}.${beat}`;
    }
  }

  private stopLoop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private startLoop(): void {
    if (this.rafId) return;
    const tick = () => {
      if (!this.audio.isPlaying()) {
        this.rafId = 0;
        return;
      }
      this.rafId = requestAnimationFrame(tick);

      const curMs = this.audio.getCurrentTimeMs();
      const dur = Math.max(1000, this.store.getChart().durationMs);
      if (curMs >= dur) {
        this.audio.stop();
        this.stopLoop();
        if (this.playBtnEl) this.playBtnEl.textContent = '▶ Putar';
        this.timeline?.setPlayheadMs(dur);
        this.timeline?.render();
        return;
      }

      // Trigger Metronome click on beat crossings
      if (this.metronomeEnabled) {
        const beatIdx = Math.floor(this.store.msToBeat(curMs));
        if (beatIdx > this.lastBeatIndex && beatIdx >= 0) {
          this.audio.getHitsound().playMetronome(beatIdx % 4 === 0);
        }
        this.lastBeatIndex = beatIdx;
      }

      // Trigger Hitsound preview when playhead crosses placed notes!
      if (this.hitsoundPreview && !this.liveRecordMode) {
        const notes = this.store.getChart().notes;
        for (const n of notes) {
          if (n.timeMs > this.lastPreviewNoteMs && n.timeMs <= curMs) {
            this.audio.getHitsound().playHit('PERFECT', n.type);
            break;
          }
          if (
            n.type === 'hold' &&
            n.endTimeMs !== undefined &&
            n.endTimeMs > this.lastPreviewNoteMs &&
            n.endTimeMs <= curMs
          ) {
            this.audio.getHitsound().playHit('PERFECT', 'release');
            break;
          }
        }
      }
      this.lastPreviewNoteMs = curMs;

      this.timeline?.setPlayheadMs(curMs);
      this.timeline?.render();
      this.updateClockDisplay(curMs);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  }
}
