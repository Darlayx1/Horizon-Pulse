import { BIOME_LIST } from '../data/biomes';
import {
  extractDeepAudioFeatures,
  extractWaveform,
} from '../audio/AudioAnalyzer';
import type { AudioEngine } from '../audio/AudioEngine';
import type { BiomeId, ChartData, LaneIndex } from '../types/chart';
import type {
  DeepAudioFeatures,
  EditorTab,
  EditorTool,
  SnapDivision,
} from '../types/editor';
import {
  createAiConfigForDifficulty,
} from './AiChartComposer';
import {
  createDefaultGeminiChartConfig,
  openAiChartModal,
  type AiChartModalState,
} from '../ui/AiChartModal';
import { loadAiPrefs } from '../storage/geminiConfig';
import { resolveEventPerfTimeMs } from '../gameplay/TouchInputController';
import { EditorAudioScheduler } from './EditorAudioScheduler';
import { EditorStateStore } from './EditorStateStore';
import { TimelineCanvas, stepZoomPct } from './TimelineCanvas';
import { LiveRecorder } from './LiveRecorder';

export interface TrackEditorHostCallbacks {
  onSave: (chart: ChartData) => Promise<void>;
  onPlaytest: (chart: ChartData, fromMs: number) => void;
  onExit: () => void;
  onToast: (message: string) => void;
  getAudioOffsetMs?: () => number;
  getAudioBlob?: () => Promise<Blob | null>;
}

const SNAP_OPTIONS: Array<{ value: SnapDivision; label: string; triplet?: boolean }> = [
  { value: 1, label: '1/1' },
  { value: 2, label: '1/2' },
  { value: 3, label: '1/3', triplet: true },
  { value: 4, label: '1/4' },
  { value: 6, label: '1/6', triplet: true },
  { value: 8, label: '1/8' },
  { value: 12, label: '1/12', triplet: true },
  { value: 16, label: '1/16' },
  { value: 0, label: 'Bebas' },
];

const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25];

function formatMinutesSeconds(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatMillisPart(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  return `.${String(clamped % 1000).padStart(3, '0')}`;
}

export class TrackEditorController {
  private container: HTMLElement;
  private audio: AudioEngine;
  private cb: TrackEditorHostCallbacks;

  private store: EditorStateStore;
  private timeline: TimelineCanvas | null = null;
  private recorder: LiveRecorder;
  private scheduler: EditorAudioScheduler;
  private deepFeatures: DeepAudioFeatures | null = null;
  private aiModalState: AiChartModalState;
  private closeAiModal: (() => void) | null = null;

  private tool: EditorTool = 'tap';
  private snap: SnapDivision = 4;
  private activeTab: EditorTab = 'timing';
  private playbackRate = 1.0;
  private metronomeEnabled = true;
  private hitsoundPreview = true;
  private liveRecordMode = false;
  private shiftNotesWithOffset = false;

  // Safe 2-step confirmation for clearing all notes
  private clearConfirmArmed = false;
  private clearConfirmTimer = 0;

  // Smooth scrub state (pause while scrubbing, resume on release if playing)
  private wasPlayingBeforeScrub = false;

  // Tap tempo state
  private tapTimestamps: number[] = [];

  // Transport loop, pre-roll anchor & cleanup refs
  private rafId = 0;
  private playStartMs = 0;
  private waitingPreRoll = false;
  private unsubscribeStore: (() => void) | null = null;
  private endPadListener: ((e: PointerEvent) => void) | null = null;
  private saveFlashTimer = 0;

  // Cached DOM refs for fast 60fps HUD updates
  private timeMainEl: HTMLElement | null = null;
  private timeMsEl: HTMLElement | null = null;
  private timeDurEl: HTMLElement | null = null;
  private barNumEl: HTMLElement | null = null;
  private beatNumEl: HTMLElement | null = null;
  private statusLedEl: HTMLElement | null = null;
  private playBtnEl: HTMLButtonElement | null = null;
  private statsEl: HTMLElement | null = null;
  private statusHintEl: HTMLElement | null = null;
  private quickBarEl: HTMLElement | null = null;
  private zoomValEl: HTMLElement | null = null;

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
    this.scheduler = new EditorAudioScheduler(
      this.audio,
      () => this.store.getChart(),
      () => ({
        metronomeEnabled: this.metronomeEnabled,
        hitsoundPreview: this.hitsoundPreview,
        liveRecordMode: this.liveRecordMode,
      })
    );
    const prefs = loadAiPrefs();
    this.aiModalState = {
      engine: prefs.lastEngine,
      geminiConfig: createDefaultGeminiChartConfig(),
      localConfig: createAiConfigForDifficulty('normal'),
      localDifficultyMode: 'auto',
      lastResult: null,
    };

    const decodedDurMs = this.audio.getDurationMs();
    if (decodedDurMs > 0) {
      this.store.syncDurationMs(decodedDurMs);
    }

    this.renderShell();
    this.initTimeline(initialPlayheadMs);
    this.bindEvents();
    this.refreshInspectorUI();
    this.refreshQuickSelectionBar();

    this.unsubscribeStore = this.store.subscribe(() => {
      this.timeline?.render();
      this.refreshToolbarState();
      this.refreshQuickSelectionBar();
      this.refreshInspectorValues();
      if (this.audio.isPlaying()) {
        this.scheduler.reset(this.audio.getAudioRenderTimeMs());
      }
    });

    // Extract fast waveform immediately for timeline rendering; defer deep STFT slightly for instant UI paint
    const buf = this.audio.getCurrentBuffer();
    if (buf) {
      const wf = extractWaveform(buf, 80);
      this.timeline?.setWaveform(wf);
      window.setTimeout(() => {
        if (!this.deepFeatures && this.audio.getCurrentBuffer() === buf) {
          this.deepFeatures = extractDeepAudioFeatures(buf, wf);
        }
      }, 60);
    }
  }

  destroy(): void {
    this.closeAiModal?.();
    this.closeAiModal = null;
    if (this.clearConfirmTimer) {
      window.clearTimeout(this.clearConfirmTimer);
      this.clearConfirmTimer = 0;
    }
    if (this.saveFlashTimer) {
      window.clearTimeout(this.saveFlashTimer);
      this.saveFlashTimer = 0;
    }
    this.scheduler.stop();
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

  private getAudioOffsetMs(): number {
    return this.cb.getAudioOffsetMs?.() ?? 0;
  }

  private getEffectiveEditorTimeMs(atPerfMs?: number): number {
    return this.audio.getCurrentTimeMs(atPerfMs) - this.getAudioOffsetMs() * this.playbackRate;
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
    const totalDurStr = formatMinutesSeconds(chart.durationMs);

    this.container.innerHTML = `
      <div class="editor-shell">
        <header class="editor-topbar">
          <div class="editor-top-left">
            <button id="ed-btn-back" class="ed-icon-btn" title="Kembali ke Daftar Lagu" aria-label="Kembali">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
            </button>
            <div class="editor-title-group">
              <div class="editor-title-row">
                <span class="editor-song-title" id="ed-header-title">${this.escapeHtml(chart.title)}</span>
                <span class="ed-dirty-dot hidden" id="ed-dirty-dot" title="Ada perubahan belum disimpan"></span>
              </div>
              <span class="editor-song-sub mono" id="ed-header-sub">${chart.bpm} BPM · ${chart.offsetMs}ms · ${chart.totalJudgments} Note</span>
            </div>
          </div>

          <!-- Center Precision Studio Timecode Module -->
          <div class="ed-time-module" aria-label="Posisi Waktu Timeline">
            <button id="ed-btn-home" class="ed-time-home" title="Lompat ke Awal (00:00)" aria-label="Ke Awal">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><rect x="4.5" y="5" width="2.4" height="14" rx="1"/><path d="M18.5 5.6L9.2 12l9.3 6.4V5.6z"/></svg>
            </button>
            <span class="ed-status-led" id="ed-status-led" aria-hidden="true"></span>
            <div class="ed-timecode-readout mono">
              <span id="ed-time-main" class="ed-time-main">00:00</span><span id="ed-time-ms" class="ed-time-ms">.000</span>
              <span class="ed-time-dur" id="ed-time-dur">/ ${totalDurStr}</span>
            </div>
            <span class="ed-time-sep" aria-hidden="true"></span>
            <div class="ed-bar-readout mono">
              <span class="ed-bar-kicker">BAR</span>
              <span id="ed-bar-num" class="ed-bar-num">01</span><span id="ed-beat-num" class="ed-beat-num">.1</span>
            </div>
          </div>

          <!-- Right Grouped Transport & Primary Actions -->
          <div class="editor-transport">
            <div class="ed-seg-group" role="group" aria-label="Riwayat Edit">
              <button id="ed-btn-undo" class="ed-seg-btn" title="Undo (Ctrl+Z)" aria-label="Undo">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>
              </button>
              <button id="ed-btn-redo" class="ed-seg-btn" title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14l5-5-5-5"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg>
              </button>
            </div>

            <button id="ed-btn-play" class="ed-btn-play" aria-label="Putar atau Jeda">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" class="ed-play-ico"><path d="M7 5.2v13.6L18.5 12z"/></svg>
              <span>Putar</span>
            </button>

            <button id="ed-btn-test" class="ed-btn-test" aria-label="Test 3D">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 22 8.5 22 15.5 12 22 2 15.5 2 8.5 12 2"/><line x1="12" y1="22" x2="12" y2="12"/><polyline points="22 8.5 12 12 2 8.5"/></svg>
              <span>Test 3D</span>
            </button>

            <button id="ed-btn-save" class="ed-btn-save" aria-label="Simpan Chart">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
              <span>Simpan</span>
            </button>
          </div>
        </header>

        <div class="editor-body">
          <!-- Left Studio Dock: Note Tools, Grid Snap & Clean Zoom -->
          <aside class="editor-dock-left">
            <div class="dock-section">
              <div class="dock-label">ALAT NOTE</div>
              <div class="tool-grid">
                <button class="tool-btn active" data-tool="tap" id="ed-tool-tap" title="Tap Note (1)">
                  <span class="tool-ico-tap" aria-hidden="true"></span>
                  <span>Tap</span>
                </button>
                <button class="tool-btn" data-tool="hold" id="ed-tool-hold" title="Hold Note (2)">
                  <span class="tool-ico-hold" aria-hidden="true">
                    <i></i><b></b>
                  </span>
                  <span>Hold</span>
                </button>
                <button class="tool-btn" data-tool="slide" id="ed-tool-slide" title="Slide Ribbon (3)">
                  <svg class="tool-svg" viewBox="0 0 24 16" width="22" height="14" fill="none" aria-hidden="true">
                    <path d="M4 13 C 8 13, 10 3, 20 3" stroke="#fb7185" stroke-width="4" stroke-linecap="round"/>
                    <circle cx="4" cy="13" r="2.2" fill="#fda4af"/>
                    <circle cx="20" cy="3" r="2.2" fill="#fde047"/>
                  </svg>
                  <span>Slide</span>
                </button>
                <button class="tool-btn" data-tool="select" id="ed-tool-select" title="Pilih & Geser (4)">
                  <svg class="tool-svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5 3l14 9-6.2 1.8L10 20 5 3z"/>
                  </svg>
                  <span>Pilih</span>
                </button>
                <button class="tool-btn" data-tool="erase" id="ed-tool-erase" title="Hapus Note (5)">
                  <svg class="tool-svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M20 20H7L3 16c-.8-.8-.8-2 0-2.8l9.6-9.6c.8-.8 2-.8 2.8 0l5.6 5.6c.8.8.8 2 0 2.8L13 20"/>
                    <path d="M8.5 10.5l5 5"/>
                  </svg>
                  <span>Hapus</span>
                </button>
                <button class="tool-btn tool-record" id="ed-btn-record" title="Rekam Langsung">
                  <span class="rec-dot" aria-hidden="true"></span>
                  <span>Rekam</span>
                </button>
              </div>
            </div>

            <div class="dock-section">
              <div class="dock-label-row">
                <span class="dock-label">GRID SNAP</span>
                <span class="dock-snap-badge mono" id="ed-snap-current">1/${this.snap}</span>
              </div>
              <div class="snap-pills" id="ed-snap-pills">
                ${SNAP_OPTIONS.map(
                  (s) =>
                    `<button class="snap-pill ${s.triplet ? 'is-triplet' : ''} ${s.value === this.snap ? 'active' : ''}" data-snap="${s.value}">${s.label}</button>`
                ).join('')}
              </div>
            </div>

            <div class="dock-section dock-zoom-section">
              <div class="dock-label">ZOOM TIMELINE</div>
              <div class="ed-zoom-control">
                <button id="ed-zoom-out" class="ed-zoom-btn" title="Perkecil Zoom" aria-label="Perkecil Zoom">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>
                </button>
                <button id="ed-zoom-val" class="ed-zoom-reset mono" title="Ketuk untuk reset ke 100%">100%</button>
                <button id="ed-zoom-in" class="ed-zoom-btn" title="Perbesar Zoom" aria-label="Perbesar Zoom">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                </button>
              </div>
            </div>
          </aside>

          <!-- Center 4-Lane High-DPI Timeline Stage (Locked Absolute Canvas Wrapper -> Zero Squish!) -->
          <main class="editor-stage">
            <div class="editor-context-bar" id="ed-context-bar">
              <div class="editor-hint-bar" id="ed-status-hint">
                Tap: Ketuk lajur untuk pasang/lepas note • Cubit 2 jari untuk zoom & scroll bebas
              </div>
              <div class="ed-quick-bar hidden" id="ed-quick-bar"></div>
            </div>
            <div class="editor-canvas-wrap" id="ed-canvas-wrap">
              <canvas id="ed-timeline-canvas"></canvas>
            </div>
            <div id="ed-live-pads" class="live-pads hidden">
              <div class="live-pad" data-lane="0"><span>L1</span></div>
              <div class="live-pad" data-lane="1"><span>L2</span></div>
              <div class="live-pad" data-lane="2"><span>L3</span></div>
              <div class="live-pad" data-lane="3"><span>L4</span></div>
            </div>
          </main>

          <!-- Right Inspector: Studio Tabs (Timing, Aksi, Info) -->
          <aside class="editor-inspector">
            <div class="inspector-tabs">
              <button class="insp-tab active" data-tab="timing" id="ed-tab-timing">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
                <span>Timing</span>
              </button>
              <button class="insp-tab" data-tab="actions" id="ed-tab-actions">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                <span>Aksi</span>
              </button>
              <button class="insp-tab" data-tab="info" id="ed-tab-info">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
                <span>Info</span>
              </button>
            </div>
            <div class="inspector-content" id="ed-inspector-body"></div>
          </aside>
        </div>
      </div>
    `;

    this.timeMainEl = this.container.querySelector('#ed-time-main');
    this.timeMsEl = this.container.querySelector('#ed-time-ms');
    this.timeDurEl = this.container.querySelector('#ed-time-dur');
    this.barNumEl = this.container.querySelector('#ed-bar-num');
    this.beatNumEl = this.container.querySelector('#ed-beat-num');
    this.statusLedEl = this.container.querySelector('#ed-status-led');
    this.playBtnEl = this.container.querySelector('#ed-btn-play');
    this.statusHintEl = this.container.querySelector('#ed-status-hint');
    this.quickBarEl = this.container.querySelector('#ed-quick-bar');
    this.zoomValEl = this.container.querySelector('#ed-zoom-val');
  }

  private initTimeline(initialPlayheadMs: number): void {
    const canvas = this.container.querySelector('#ed-timeline-canvas') as HTMLCanvasElement;
    this.timeline = new TimelineCanvas(canvas, this.store, {
      onScrubStart: () => {
        if (this.audio.isPlaying()) {
          this.wasPlayingBeforeScrub = true;
          this.pauseTransport();
        } else {
          this.wasPlayingBeforeScrub = false;
        }
      },
      onPlayheadScrub: (ms) => {
        this.updateClockDisplay(ms);
      },
      onScrubEnd: (ms) => {
        this.updateClockDisplay(ms);
        if (this.wasPlayingBeforeScrub) {
          this.wasPlayingBeforeScrub = false;
          this.startTransportFrom(ms);
        }
      },
      onZoomChange: (pct) => {
        if (this.zoomValEl) this.zoomValEl.textContent = `${pct}%`;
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
        void this.saveNow(true);
      } else {
        this.cb.onExit();
      }
    });

    this.container.querySelector('#ed-btn-home')?.addEventListener('click', () => {
      const wasPlaying = this.audio.isPlaying();
      this.timeline?.setPlayheadMs(0);
      this.timeline?.render();
      this.updateClockDisplay(0);
      if (wasPlaying) this.startTransportFrom(0);
    });

    this.container.querySelector('#ed-btn-undo')?.addEventListener('click', () => this.store.undo());
    this.container.querySelector('#ed-btn-redo')?.addEventListener('click', () => this.store.redo());
    this.container.querySelector('#ed-btn-play')?.addEventListener('click', () => this.togglePlay());
    this.container.querySelector('#ed-btn-save')?.addEventListener('click', () => void this.saveNow(false));

    this.container.querySelector('#ed-btn-test')?.addEventListener('click', () => {
      this.scheduler.stop();
      this.stopLoop();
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
      this.syncStatusLed();
      if (this.liveRecordMode) {
        if (this.statusHintEl) {
          this.statusHintEl.textContent =
            'MODE REKAM AKTIF — Ketuk / tahan / geser 4 pad bawah saat lagu berjalan!';
        }
        if (!this.audio.isPlaying()) this.togglePlay();
        else this.scheduler.reset(this.audio.getAudioRenderTimeMs());
      } else {
        this.recorder.clear();
        this.updateToolHint();
        if (this.audio.isPlaying()) this.scheduler.reset(this.audio.getAudioRenderTimeMs());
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
      const evPerfMs = resolveEventPerfTimeMs(e.timeStamp);
      const lane = mapPadLane(e.clientX);
      padPointerLane.set(e.pointerId, lane);
      padsEl.querySelector(`[data-lane="${lane}"]`)?.classList.add('pressed');
      const nowMs = this.audio.isPlaying()
        ? Math.max(0, this.getEffectiveEditorTimeMs(evPerfMs))
        : this.getPlayheadMs();
      this.recorder.pointerDown(e.pointerId, lane, nowMs);
      this.audio.getHitsound().playHit('PERFECT', 'tap');
    });

    padsEl.addEventListener('pointermove', (e) => {
      const prev = padPointerLane.get(e.pointerId);
      if (prev === undefined) return;
      e.preventDefault();
      const evPerfMs = resolveEventPerfTimeMs(e.timeStamp);
      const lane = mapPadLane(e.clientX);
      if (lane !== prev) {
        padsEl.querySelector(`[data-lane="${prev}"]`)?.classList.remove('pressed');
        padsEl.querySelector(`[data-lane="${lane}"]`)?.classList.add('pressed');
        padPointerLane.set(e.pointerId, lane);
      }
      const nowMs = this.audio.isPlaying()
        ? Math.max(0, this.getEffectiveEditorTimeMs(evPerfMs))
        : this.getPlayheadMs();
      this.recorder.pointerMove(e.pointerId, lane, nowMs);
    });

    const endPad = (e: PointerEvent) => {
      const prev = padPointerLane.get(e.pointerId);
      if (prev === undefined) return;
      const evPerfMs = resolveEventPerfTimeMs(e.timeStamp);
      padPointerLane.delete(e.pointerId);
      padsEl.querySelector(`[data-lane="${prev}"]`)?.classList.remove('pressed');
      const nowMs = this.audio.isPlaying()
        ? Math.max(0, this.getEffectiveEditorTimeMs(evPerfMs))
        : this.getPlayheadMs();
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
        const snapBadge = this.container.querySelector('#ed-snap-current');
        if (snapBadge) snapBadge.textContent = val === 0 ? 'Bebas' : `1/${val}`;
        if (this.activeTab === 'actions') this.refreshInspectorValues();
      });
    });

    // Clean percentage Zoom controls (- / 100% reset / +)
    this.container.querySelector('#ed-zoom-in')?.addEventListener('click', () => {
      if (!this.timeline) return;
      this.timeline.setZoomPct(stepZoomPct(this.timeline.getZoomPct(), 1));
    });
    this.container.querySelector('#ed-zoom-out')?.addEventListener('click', () => {
      if (!this.timeline) return;
      this.timeline.setZoomPct(stepZoomPct(this.timeline.getZoomPct(), -1));
    });
    this.container.querySelector('#ed-zoom-val')?.addEventListener('click', () => {
      this.timeline?.setZoomPct(100);
    });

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
    this.disarmClearConfirm();
    this.container.querySelectorAll<HTMLButtonElement>('.insp-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === tab);
    });
    this.refreshInspectorUI();
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (this.closeAiModal) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.tagName === 'INPUT' ||
      target?.tagName === 'SELECT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.isContentEditable
    ) {
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      this.togglePlay();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.store.redo();
      else this.store.undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      const count = this.store.copySelected();
      if (count > 0) this.cb.onToast(`${count} note disalin`);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      const count = this.store.pasteAt(this.getPlayheadMs());
      if (count > 0) this.cb.onToast(`${count} note ditempel`);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      const step = this.store.getBeatMs() / (this.snap === 0 ? 4 : this.snap);
      const count = this.store.duplicateSelected(step);
      if (count > 0) this.cb.onToast(`${count} note diduplikasi`);
    } else if (e.key === '1') this.selectTool('tap');
    else if (e.key === '2') this.selectTool('hold');
    else if (e.key === '3') this.selectTool('slide');
    else if (e.key === '4') this.selectTool('select');
    else if (e.key === '5') this.selectTool('erase');
    else if (e.key === 'Escape') this.store.clearSelection();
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
      tap: 'Tap: Ketuk lajur untuk pasang/lepas • Seret handle Hold/Slide kapan saja',
      hold: 'Hold: Ketuk = 1 beat rapi, atau tarik ke atas/bawah untuk panjang bebas',
      slide: 'Slide: Sentuh & geser lintas lajur untuk membentuk pita kurva Slide',
      select: 'Pilih: Ketuk/seret note (Ctrl/Shift multi-pilih) • Seret kosong untuk scroll',
      erase: 'Hapus: Ketuk atau usap note pada timeline untuk menghapus cepat',
    };
    this.statusHintEl.textContent = hints[this.tool];
  }

  private refreshQuickSelectionBar(): void {
    if (!this.quickBarEl || !this.statusHintEl) return;
    const selected = this.store.getSelectedNotes();
    if (selected.length === 0 || this.liveRecordMode) {
      this.quickBarEl.classList.add('hidden');
      this.statusHintEl.classList.remove('hidden');
      return;
    }

    const hasTap = selected.some((n) => n.type === 'tap');
    const allTapSpecial = hasTap && selected.filter((n) => n.type === 'tap').every((n) => n.special === true);
    const label =
      selected.length === 1
        ? `${selected[0].type === 'hold' ? 'Hold' : selected[0].type === 'slide' ? 'Slide' : 'Tap'} · L${selected[0].lane + 1}`
        : `${selected.length} Note Terpilih`;

    this.statusHintEl.classList.add('hidden');
    this.quickBarEl.classList.remove('hidden');
    this.quickBarEl.innerHTML = `
      <span class="ed-qb-count mono">${label}</span>
      <div class="ed-qb-actions">
        ${
          hasTap
            ? `<button id="ed-qb-special" class="ed-qb-btn ${allTapSpecial ? 'is-cyan' : ''}" title="Ubah Note Tap menjadi Special Cyan">✦ Special</button>`
            : ''
        }
        <button id="ed-qb-dup" class="ed-qb-btn" title="Duplikat Pilihan">Duplikat</button>
        <button id="ed-qb-mirror" class="ed-qb-btn" title="Mirror Lajur Pilihan">Mirror</button>
        <button id="ed-qb-del" class="ed-qb-btn is-danger" title="Hapus Pilihan">Hapus</button>
        <button id="ed-qb-clear" class="ed-qb-close" title="Batal Pilih" aria-label="Batal Pilih">✕</button>
      </div>
    `;

    this.quickBarEl.querySelector('#ed-qb-special')?.addEventListener('click', () => {
      const n = this.store.toggleSpecialSelected();
      if (n > 0) this.cb.onToast(`Status Special diperbarui (${n} Tap)`);
    });
    this.quickBarEl.querySelector('#ed-qb-dup')?.addEventListener('click', () => {
      const step = this.store.getBeatMs() / (this.snap === 0 ? 4 : this.snap);
      const count = this.store.duplicateSelected(step);
      if (count > 0) this.cb.onToast(`${count} note diduplikasi`);
    });
    this.quickBarEl.querySelector('#ed-qb-mirror')?.addEventListener('click', () => {
      this.store.mirrorLanes();
    });
    this.quickBarEl.querySelector('#ed-qb-del')?.addEventListener('click', () => {
      this.store.removeSelected();
    });
    this.quickBarEl.querySelector('#ed-qb-clear')?.addEventListener('click', () => {
      this.store.clearSelection();
    });
  }

  private setPlayButtonState(playing: boolean): void {
    if (!this.playBtnEl) return;
    this.playBtnEl.classList.toggle('is-playing', playing);
    this.playBtnEl.innerHTML = playing
      ? `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" class="ed-play-ico"><rect x="6" y="5" width="4.2" height="14" rx="1"/><rect x="13.8" y="5" width="4.2" height="14" rx="1"/></svg><span>Jeda</span>`
      : `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" class="ed-play-ico"><path d="M7 5.2v13.6L18.5 12z"/></svg><span>Putar</span>`;
    this.syncStatusLed();
  }

  private syncStatusLed(): void {
    if (!this.statusLedEl) return;
    this.statusLedEl.classList.toggle('is-recording', this.liveRecordMode);
    this.statusLedEl.classList.toggle('is-playing', !this.liveRecordMode && this.audio.isPlaying());
  }

  private startTransportFrom(startMs: number): void {
    const clampedStart = Math.max(0, startMs);
    this.playStartMs = clampedStart;
    this.waitingPreRoll = true;
    this.audio.play(clampedStart, this.playbackRate);
    this.scheduler.start(clampedStart);
    this.setPlayButtonState(true);
    this.startLoop();
  }

  private pauseTransport(): void {
    const effNow = this.waitingPreRoll
      ? this.playStartMs
      : Math.max(0, this.getEffectiveEditorTimeMs());
    this.audio.pause();
    this.scheduler.stop();
    this.stopLoop();
    this.waitingPreRoll = false;
    this.timeline?.setPlayheadMs(effNow);
    this.timeline?.render();
    this.updateClockDisplay(effNow);
    this.setPlayButtonState(false);
  }

  private togglePlay(): void {
    if (this.audio.isPlaying()) {
      this.pauseTransport();
    } else {
      this.startTransportFrom(this.getPlayheadMs());
    }
  }

  private async saveNow(exitAfter: boolean): Promise<void> {
    await this.cb.onSave(this.store.getSnapshot());
    this.store.markSaved();
    const saveBtn = this.container.querySelector('#ed-btn-save');
    if (saveBtn) {
      saveBtn.classList.add('is-saved');
      if (this.saveFlashTimer) window.clearTimeout(this.saveFlashTimer);
      this.saveFlashTimer = window.setTimeout(() => {
        saveBtn.classList.remove('is-saved');
        this.saveFlashTimer = 0;
      }, 1400);
    }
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
    const dirtyDot = this.container.querySelector('#ed-dirty-dot');
    const saveBtn = this.container.querySelector('#ed-btn-save');
    if (titleEl) titleEl.textContent = chart.title;
    if (subEl) subEl.textContent = `${chart.bpm} BPM · ${chart.offsetMs}ms · ${chart.totalJudgments} Note`;
    if (dirtyDot) dirtyDot.classList.toggle('hidden', !this.store.isDirty());
    if (saveBtn) saveBtn.classList.toggle('has-changes', this.store.isDirty());
    if (this.timeDurEl) this.timeDurEl.textContent = `/ ${formatMinutesSeconds(chart.durationMs)}`;
  }

  private disarmClearConfirm(): void {
    this.clearConfirmArmed = false;
    if (this.clearConfirmTimer) {
      window.clearTimeout(this.clearConfirmTimer);
      this.clearConfirmTimer = 0;
    }
  }

  private openAiAssistant(): void {
    if (this.closeAiModal) return;
    if (this.audio.isPlaying()) {
      this.pauseTransport();
    }
    this.closeAiModal = openAiChartModal(document.body, this.aiModalState, {
      getChart: () => this.store.getChart(),
      getPlayheadMs: () => this.getPlayheadMs(),
      ensureDeepFeatures: () => this.ensureDeepFeatures(),
      getAudioBuffer: () => this.audio.getCurrentBuffer(),
      getAudioBlob: async () => (this.cb.getAudioBlob ? await this.cb.getAudioBlob() : null),
      onApplyResult: (result, opts) => {
        this.store.applyAiGeneration({
          notes: result.notes,
          bpm: opts.autoSyncTiming ? result.suggestedBpm : undefined,
          offsetMs: opts.autoSyncTiming ? result.suggestedOffsetMs : undefined,
          difficulty: opts.applyMetadata ? result.suggestedDifficulty : undefined,
          level: opts.applyMetadata ? result.suggestedLevel : undefined,
        });
        this.audio.getHitsound().playUiTap();
      },
      onToast: (msg) => this.cb.onToast(msg),
      onStateChange: (next) => {
        this.aiModalState = next;
      },
      onClose: () => {
        this.closeAiModal = null;
      },
    });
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
            <strong class="mono insp-val-accent" id="ed-bpm-display">${chart.bpm}</strong>
          </div>
          <div class="stepper-grid">
            <button class="btn-mini" data-bpm-delta="-1">−1</button>
            <button class="btn-mini" data-bpm-delta="-0.1">−0.1</button>
            <input type="number" id="ed-bpm-input" class="input-compact mono" step="0.1" min="40" max="300" value="${chart.bpm}" />
            <button class="btn-mini" data-bpm-delta="0.1">+0.1</button>
            <button class="btn-mini" data-bpm-delta="1">+1</button>
          </div>
          <div class="btn-row-2">
            <button id="ed-btn-tap-tempo" class="ed-sub-btn">Tap Tempo</button>
            <button id="ed-btn-auto-bpm" class="ed-sub-btn">Deteksi Auto</button>
          </div>
        </div>

        <div class="insp-card">
          <div class="insp-row-head">
            <span>Offset (Beat 1)</span>
            <strong class="mono insp-val-accent" id="ed-offset-display">${chart.offsetMs} ms</strong>
          </div>
          <input type="range" id="ed-offset-slider" class="range-slider" min="-500" max="3000" step="1" value="${Math.max(-500, Math.min(3000, chart.offsetMs))}" />
          <div class="stepper-grid-4">
            <button class="btn-mini" data-off-delta="-10">−10</button>
            <button class="btn-mini" data-off-delta="-1">−1</button>
            <button class="btn-mini" data-off-delta="1">+1</button>
            <button class="btn-mini" data-off-delta="10">+10</button>
          </div>
          <label class="ed-switch-row">
            <span>Geser semua note ikut Offset</span>
            <input type="checkbox" class="ed-switch" id="ed-chk-shift-notes" ${this.shiftNotesWithOffset ? 'checked' : ''} />
          </label>
        </div>

        <div class="insp-card">
          <div class="insp-row-head"><span>Kecepatan Putar</span></div>
          <div class="speed-pills">
            ${SPEED_OPTIONS.map(
              (s) => `<button class="speed-pill ${s === this.playbackRate ? 'active' : ''}" data-speed="${s}">${s}×</button>`
            ).join('')}
          </div>
          <div class="toggle-stack">
            <label class="ed-switch-row">
              <span>Metronome Ketukan</span>
              <input type="checkbox" class="ed-switch" id="ed-chk-metro" ${this.metronomeEnabled ? 'checked' : ''} />
            </label>
            <label class="ed-switch-row">
              <span>Bunyi Hitsound Note</span>
              <input type="checkbox" class="ed-switch" id="ed-chk-hit" ${this.hitsoundPreview ? 'checked' : ''} />
            </label>
          </div>
        </div>
      `;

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
        this.store.setOffsetMs(feat.estimatedOffsetMs, this.shiftNotesWithOffset);
        this.cb.onToast(
          `Terdeteksi ~${feat.estimatedBpm} BPM · Offset ${feat.estimatedOffsetMs}ms`
        );
      });

      body.querySelector('#ed-offset-slider')?.addEventListener('input', (e) => {
        this.store.setOffsetMs(Number((e.target as HTMLInputElement).value), this.shiftNotesWithOffset);
      });
      body.querySelectorAll<HTMLButtonElement>('[data-off-delta]').forEach((b) => {
        b.addEventListener('click', () => {
          this.store.setOffsetMs(
            this.store.getChart().offsetMs + Number(b.dataset.offDelta),
            this.shiftNotesWithOffset
          );
        });
      });
      body.querySelector('#ed-chk-shift-notes')?.addEventListener('change', (e) => {
        this.shiftNotesWithOffset = (e.target as HTMLInputElement).checked;
      });

      body.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => {
        b.addEventListener('click', () => {
          const curPos = this.audio.isPlaying()
            ? Math.max(0, this.getEffectiveEditorTimeMs())
            : this.getPlayheadMs();
          this.playbackRate = Number(b.dataset.speed);
          body.querySelectorAll('.speed-pill').forEach((p) => p.classList.remove('active'));
          b.classList.add('active');
          if (this.audio.isPlaying()) {
            this.startTransportFrom(curPos);
          }
        });
      });

      body.querySelector('#ed-chk-metro')?.addEventListener('change', (e) => {
        this.metronomeEnabled = (e.target as HTMLInputElement).checked;
        if (this.audio.isPlaying()) {
          this.scheduler.reset(this.audio.getAudioRenderTimeMs());
        }
      });
      body.querySelector('#ed-chk-hit')?.addEventListener('change', (e) => {
        this.hitsoundPreview = (e.target as HTMLInputElement).checked;
        if (this.audio.isPlaying()) {
          this.scheduler.reset(this.audio.getAudioRenderTimeMs());
        }
      });
    } else if (this.activeTab === 'actions') {
      body.innerHTML = `
        <!-- Context Scope & Clipboard Status Banner -->
        <div class="act-scope-banner" id="ed-act-scope">
          <div class="act-scope-left">
            <span class="act-scope-dot" id="ed-act-scope-dot"></span>
            <span class="act-scope-text" id="ed-act-scope-text">Seluruh Chart</span>
          </div>
          <div class="act-scope-right">
            <span class="act-clip-pill mono" id="ed-act-clip-pill">Clip 0</span>
            <button id="ed-act-desel" class="act-clear-sel hidden" title="Batal Pilih">Batal</button>
          </div>
        </div>

        <!-- Group 1: Selection & Clipboard -->
        <div class="insp-card act-card">
          <div class="act-group-head">
            <span>SELEKSI & CLIPBOARD</span>
          </div>
          <div class="act-tile-grid">
            <button id="ed-act-selall" class="act-tile">
              <span class="act-ico">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="3"/><polyline points="8 12 11 15 16 9"/></svg>
              </span>
              <span class="act-tile-text">
                <strong>Pilih Semua</strong>
                <small id="ed-act-total-sub" class="mono">${chart.notes.length} note</small>
              </span>
            </button>
            <button id="ed-act-copy" class="act-tile">
              <span class="act-ico">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              </span>
              <span class="act-tile-text">
                <strong>Salin</strong>
                <small>Ke clipboard</small>
              </span>
            </button>
            <button id="ed-act-paste" class="act-tile">
              <span class="act-ico">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/></svg>
              </span>
              <span class="act-tile-text">
                <strong>Tempel</strong>
                <small>Di playhead</small>
              </span>
            </button>
            <button id="ed-act-dup" class="act-tile">
              <span class="act-ico">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/><line x1="14" y1="11" x2="14" y2="17"/><line x1="11" y1="14" x2="17" y2="14"/></svg>
              </span>
              <span class="act-tile-text">
                <strong>Duplikat</strong>
                <small>Setelahnya</small>
              </span>
            </button>
          </div>
        </div>

        <!-- Group 2: Pattern Transformations -->
        <div class="insp-card act-card">
          <div class="act-group-head">
            <span>TRANSFORMASI POLA</span>
          </div>
          <div class="act-tile-grid">
            <button id="ed-act-mirror" class="act-tile act-tile-accent">
              <span class="act-ico">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="7 8 3 12 7 16"/><polyline points="17 8 21 12 17 16"/><line x1="12" y1="4" x2="12" y2="20" stroke-dasharray="2 2"/></svg>
              </span>
              <span class="act-tile-text">
                <strong>Mirror Lajur</strong>
                <small>L1↔L4 · L2↔L3</small>
              </span>
            </button>
            <button id="ed-act-quantize" class="act-tile act-tile-accent">
              <span class="act-ico">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
              </span>
              <span class="act-tile-text">
                <strong>Quantize</strong>
                <small id="ed-act-quant-sub" class="mono">Grid 1/${this.snap === 0 ? 4 : this.snap}</small>
              </span>
            </button>
          </div>

          <div class="act-sub-block">
            <div class="act-sub-label">Geser Waktu (Sesuai Arah Timeline)</div>
            <div class="act-seg-4">
              <button id="ed-act-shift-back-beat" class="act-seg-item mono" title="Mundur 1 Beat lebih awal">↓↓ −1B</button>
              <button id="ed-act-shift-back" class="act-seg-item mono" title="Mundur 1 Grid lebih awal">↓ −1G</button>
              <button id="ed-act-shift-fwd" class="act-seg-item mono" title="Maju 1 Grid lebih lambat">↑ +1G</button>
              <button id="ed-act-shift-fwd-beat" class="act-seg-item mono" title="Maju 1 Beat lebih lambat">↑↑ +1B</button>
            </div>
          </div>

          <div class="act-sub-block">
            <div class="act-sub-label">Geser Lajur Horizontal</div>
            <div class="act-seg-2">
              <button id="ed-act-lane-left" class="act-seg-item">← Lajur Kiri</button>
              <button id="ed-act-lane-right" class="act-seg-item">Lajur Kanan →</button>
            </div>
          </div>
        </div>

        <!-- Group 3: Chart Health / Anti-Miss Overlap Diagnostics -->
        <button id="ed-act-cleanup" class="act-health-card is-clean">
          <span class="act-health-ico" id="ed-act-health-ico">✓</span>
          <span class="act-health-copy">
            <strong id="ed-act-health-title">Chart Bersih</strong>
            <small id="ed-act-health-sub">0 konflik overlap lajur terdeteksi</small>
          </span>
        </button>

        <!-- Group 4: Safe Deletion -->
        <div class="act-danger-row">
          <button id="ed-act-del" class="act-danger-btn">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
            <span id="ed-act-del-label">Hapus Pilihan</span>
          </button>
          <button id="ed-act-clear" class="act-danger-btn act-danger-outline">
            <span id="ed-act-clear-label">Kosongkan</span>
          </button>
        </div>

        <!-- Group 5: Optional AI Chart Studio -->
        <div class="act-ai-card">
          <div class="act-ai-head">
            <span class="act-ai-title">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z"/></svg>
              Asisten Chart AI
            </span>
            <span class="badge-optional">Opsional</span>
          </div>
          <p class="insp-help">Susun pola otomatis dari audio dengan AI Lokal atau Gemini 4 Helium.</p>
          <button id="ed-act-open-ai" class="act-ai-btn">Buka Studio AI →</button>
        </div>
      `;

      body.querySelector('#ed-act-desel')?.addEventListener('click', () => this.store.clearSelection());
      body.querySelector('#ed-act-selall')?.addEventListener('click', () => {
        this.store.selectAll();
        this.cb.onToast(`${this.store.getChart().notes.length} note dipilih`);
      });
      body.querySelector('#ed-act-copy')?.addEventListener('click', () => {
        const count = this.store.copySelected();
        this.cb.onToast(count > 0 ? `${count} note disalin` : 'Pilih note terlebih dahulu');
      });
      body.querySelector('#ed-act-paste')?.addEventListener('click', () => {
        const count = this.store.pasteAt(this.getPlayheadMs());
        this.cb.onToast(count > 0 ? `${count} note ditempel di playhead` : 'Clipboard kosong');
      });
      body.querySelector('#ed-act-dup')?.addEventListener('click', () => {
        const step = this.store.getBeatMs() / (this.snap === 0 ? 4 : this.snap);
        const count = this.store.duplicateSelected(step);
        this.cb.onToast(count > 0 ? `${count} note diduplikasi` : 'Pilih note terlebih dahulu');
      });
      body.querySelector('#ed-act-mirror')?.addEventListener('click', () => {
        this.store.mirrorLanes();
        this.cb.onToast('Lajur di-mirror (L1↔L4, L2↔L3)');
      });
      body.querySelector('#ed-act-quantize')?.addEventListener('click', () => {
        const q = this.snap === 0 ? 4 : this.snap;
        this.store.quantize(q);
        this.cb.onToast(`Note dirapikan ke grid 1/${q}`);
      });

      const stepMs = () => this.store.getBeatMs() / (this.snap === 0 ? 4 : this.snap);
      body.querySelector('#ed-act-shift-back-beat')?.addEventListener('click', () =>
        this.store.shiftTime(-this.store.getBeatMs())
      );
      body.querySelector('#ed-act-shift-back')?.addEventListener('click', () =>
        this.store.shiftTime(-stepMs())
      );
      body.querySelector('#ed-act-shift-fwd')?.addEventListener('click', () =>
        this.store.shiftTime(stepMs())
      );
      body.querySelector('#ed-act-shift-fwd-beat')?.addEventListener('click', () =>
        this.store.shiftTime(this.store.getBeatMs())
      );

      body.querySelector('#ed-act-lane-left')?.addEventListener('click', () => {
        const moved = this.store.shiftLanes(-1);
        this.cb.onToast(moved > 0 ? `${moved} note digeser ke kiri` : 'Sudah di batas lajur L1');
      });
      body.querySelector('#ed-act-lane-right')?.addEventListener('click', () => {
        const moved = this.store.shiftLanes(1);
        this.cb.onToast(moved > 0 ? `${moved} note digeser ke kanan` : 'Sudah di batas lajur L4');
      });

      body.querySelector('#ed-act-cleanup')?.addEventListener('click', () => {
        const removed = this.store.cleanupOverlaps();
        if (removed > 0) {
          this.cb.onToast(`${removed} konflik overlap dibersihkan (Undo tersedia)`);
        } else {
          this.cb.onToast('Chart sudah bersih — tidak ada overlap lajur');
        }
      });

      body.querySelector('#ed-act-del')?.addEventListener('click', () => {
        const count = this.store.getSelectedIds().size;
        if (count > 0) {
          this.store.removeSelected();
          this.cb.onToast(`${count} note dihapus`);
        }
      });

      body.querySelector('#ed-act-clear')?.addEventListener('click', () => {
        if (this.store.getChart().notes.length === 0) return;
        if (!this.clearConfirmArmed) {
          this.clearConfirmArmed = true;
          const lbl = body.querySelector('#ed-act-clear-label');
          const btn = body.querySelector('#ed-act-clear');
          if (lbl) lbl.textContent = 'Yakin Hapus?';
          btn?.classList.add('is-armed');
          if (this.clearConfirmTimer) window.clearTimeout(this.clearConfirmTimer);
          this.clearConfirmTimer = window.setTimeout(() => {
            this.disarmClearConfirm();
            const l = this.container.querySelector('#ed-act-clear-label');
            const b = this.container.querySelector('#ed-act-clear');
            if (l) l.textContent = 'Kosongkan';
            b?.classList.remove('is-armed');
          }, 3500);
          return;
        }
        this.disarmClearConfirm();
        this.store.replaceAllNotes([]);
        this.cb.onToast('Semua note dikosongkan (tekan Undo untuk batal)');
      });

      body.querySelector('#ed-act-open-ai')?.addEventListener('click', () => {
        this.openAiAssistant();
      });

      this.refreshInspectorValues();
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
          <div class="insp-row-head"><span>Komposisi Chart</span></div>
          <div id="ed-stats-bar" class="ed-comp-bar" aria-hidden="true"></div>
          <div id="ed-stats-box" class="stats-mini mono"></div>
          <div class="btn-row-2" style="margin-top:6px">
            <button id="ed-btn-export" class="ed-sub-btn">Ekspor JSON</button>
            <button id="ed-btn-import" class="ed-sub-btn">Impor JSON</button>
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

    // Timing values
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

    // Actions tab dynamic state
    const selCount = this.store.getSelectedIds().size;
    const clipCount = this.store.getClipboardCount();
    const scopeText = this.container.querySelector('#ed-act-scope-text');
    const scopeDot = this.container.querySelector('#ed-act-scope-dot');
    const deselBtn = this.container.querySelector('#ed-act-desel');
    const clipPill = this.container.querySelector('#ed-act-clip-pill');
    const totalSub = this.container.querySelector('#ed-act-total-sub');
    const quantSub = this.container.querySelector('#ed-act-quant-sub');

    if (scopeText) {
      scopeText.textContent =
        selCount > 0 ? `${selCount} Note Terpilih` : `Seluruh Chart (${chart.notes.length})`;
    }
    if (scopeDot) scopeDot.classList.toggle('is-selected', selCount > 0);
    if (deselBtn) deselBtn.classList.toggle('hidden', selCount === 0);
    if (clipPill) {
      clipPill.textContent = `Clip ${clipCount}`;
      clipPill.classList.toggle('has-items', clipCount > 0);
    }
    if (totalSub) totalSub.textContent = `${chart.notes.length} note`;
    if (quantSub) quantSub.textContent = `Grid 1/${this.snap === 0 ? 4 : this.snap}`;

    const copyBtn = this.container.querySelector('#ed-act-copy') as HTMLButtonElement | null;
    const pasteBtn = this.container.querySelector('#ed-act-paste') as HTMLButtonElement | null;
    const dupBtn = this.container.querySelector('#ed-act-dup') as HTMLButtonElement | null;
    const delBtn = this.container.querySelector('#ed-act-del') as HTMLButtonElement | null;
    const delLbl = this.container.querySelector('#ed-act-del-label');
    const clearBtn = this.container.querySelector('#ed-act-clear') as HTMLButtonElement | null;
    if (copyBtn) copyBtn.disabled = selCount === 0;
    if (pasteBtn) pasteBtn.disabled = clipCount === 0;
    if (dupBtn) dupBtn.disabled = selCount === 0;
    if (delBtn) delBtn.disabled = selCount === 0;
    if (delLbl) delLbl.textContent = selCount > 0 ? `Hapus (${selCount})` : 'Hapus Pilihan';
    if (clearBtn) clearBtn.disabled = chart.notes.length === 0;

    // Overlap health diagnostics card
    const healthBtn = this.container.querySelector('#ed-act-cleanup');
    if (healthBtn) {
      const conflicts = this.store.findConflictNoteIds();
      const count = conflicts.size;
      const ico = this.container.querySelector('#ed-act-health-ico');
      const title = this.container.querySelector('#ed-act-health-title');
      const sub = this.container.querySelector('#ed-act-health-sub');
      healthBtn.classList.toggle('is-warn', count > 0);
      healthBtn.classList.toggle('is-clean', count === 0);
      if (ico) ico.textContent = count > 0 ? '!' : '✓';
      if (title) title.textContent = count > 0 ? `${count} Note Tumpang Tindih` : 'Chart Bersih & Siap';
      if (sub) {
        sub.textContent =
          count > 0
            ? 'Ketuk untuk bersihkan overlap agar tidak miss'
            : '0 konflik overlap lajur terdeteksi';
      }
    }

    // Info tab stats + composition bar
    if (this.statsEl) {
      const tap = chart.notes.filter((n) => n.type === 'tap').length;
      const hold = chart.notes.filter((n) => n.type === 'hold').length;
      const slide = chart.notes.filter((n) => n.type === 'slide').length;
      const total = Math.max(1, tap + hold + slide);
      const barEl = this.container.querySelector('#ed-stats-bar');
      if (barEl) {
        barEl.innerHTML = `
          <span class="ed-comp-seg seg-tap" style="width:${((tap / total) * 100).toFixed(1)}%"></span>
          <span class="ed-comp-seg seg-hold" style="width:${((hold / total) * 100).toFixed(1)}%"></span>
          <span class="ed-comp-seg seg-slide" style="width:${((slide / total) * 100).toFixed(1)}%"></span>
        `;
      }
      this.statsEl.innerHTML = `
        <span><i class="ed-stat-dot dot-tap"></i>Tap: <b>${tap}</b></span>
        <span><i class="ed-stat-dot dot-hold"></i>Hold: <b>${hold}</b></span>
        <span><i class="ed-stat-dot dot-slide"></i>Slide: <b>${slide}</b></span>
        <span>Total Combo: <b>${chart.totalJudgments}</b></span>
      `;
    }
  }

  private updateClockDisplay(ms: number): void {
    if (this.timeMainEl) this.timeMainEl.textContent = formatMinutesSeconds(ms);
    if (this.timeMsEl) this.timeMsEl.textContent = formatMillisPart(ms);
    if (this.barNumEl && this.beatNumEl) {
      const beatFloat = Math.max(0, this.store.msToBeat(ms));
      const bar = Math.floor(beatFloat / 4) + 1;
      const beat = Math.floor(beatFloat % 4) + 1;
      this.barNumEl.textContent = String(bar).padStart(2, '0');
      this.beatNumEl.textContent = `.${beat}`;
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

      this.scheduler.tick();

      const rawEffMs = this.getEffectiveEditorTimeMs();
      if (this.waitingPreRoll) {
        if (rawEffMs >= this.playStartMs) {
          this.waitingPreRoll = false;
        } else {
          this.timeline?.setPlayheadMs(this.playStartMs);
          this.timeline?.render();
          this.updateClockDisplay(this.playStartMs);
          return;
        }
      }

      const curMs = Math.max(0, rawEffMs);
      const dur = Math.max(1000, this.store.getChart().durationMs);
      if (curMs >= dur) {
        this.scheduler.stop();
        this.audio.stop();
        this.stopLoop();
        this.setPlayButtonState(false);
        this.timeline?.setPlayheadMs(dur);
        this.timeline?.render();
        this.updateClockDisplay(dur);
        return;
      }

      this.timeline?.setPlayheadMs(curMs);
      this.timeline?.render();
      this.updateClockDisplay(curMs);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private escapeHtml(s: string): string {
    return s.replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
    );
  }
}
