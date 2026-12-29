import './styles/tokens.css';
import './styles/base.css';
import './styles/screens.css';
import './styles/editor.css';

import { builtinToSongListItems } from './data/builtin-songs';
import { AudioEngine } from './audio/AudioEngine';
import { HorizonScene } from './engine3d/HorizonScene';
import { GameController } from './gameplay/GameController';
import { TrackEditorController } from './editor/TrackEditorController';
import {
  deleteCustomSong,
  getAllCustomSongs,
  getAllScores,
  saveCustomSong,
  upsertBestScore,
} from './storage/db';
import { loadSettings, saveSettings } from './storage/settings';
import type {
  BiomeId,
  ChartData,
  CustomSongRecord,
  DifficultySelection,
  ScoreRecord,
  SongListItem,
} from './types/chart';
import type { GameplayResult, UserSettings } from './types/gameplay';
import { OrientationGuard, requestLandscapeFullscreen } from './ui/OrientationGuard';
import { renderTitleView } from './ui/TitleView';
import { renderSongSelectView } from './ui/SongSelectView';
import { GameplayHUD } from './ui/GameplayHUD';
import { renderResultsView } from './ui/ResultsView';
import { openSettingsModal } from './ui/SettingsModal';
import { openImportSongModal } from './ui/ImportSongModal';

class HorizonPulseApp {
  private uiRoot: HTMLElement;
  private toastRoot: HTMLElement;
  private scene: HorizonScene;
  private audio: AudioEngine;
  private settings: UserSettings;

  private songs: SongListItem[] = [];
  private scores: Record<string, ScoreRecord> = {};
  private selectedSongId = 'komorebi-promenade';
  private selectedDiff: DifficultySelection = 'normal';

  private gameController: GameController | null = null;
  private activeHud: GameplayHUD | null = null;
  private editorController: TrackEditorController | null = null;

  // Track editor return context (for seamless 3D Playtest <-> Track Editor roundtrip!)
  private editorContext: {
    song: SongListItem;
    customRecord?: CustomSongRecord;
    playheadMs: number;
    draftChart: ChartData;
  } | null = null;
  private inPlaytest = false;
  private activeSong: SongListItem | null = null;
  private activeChart: ChartData | null = null;
  private previewTimer = 0;

  constructor() {
    const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;
    this.uiRoot = document.getElementById('ui-root') as HTMLElement;

    this.toastRoot = document.createElement('div');
    this.toastRoot.className = 'toast-container';
    document.body.appendChild(this.toastRoot);

    new OrientationGuard(document.body);

    this.settings = loadSettings();
    this.audio = new AudioEngine();
    this.applyAudioSettings();

    this.scene = new HorizonScene(canvas, this.settings.graphicsQuality);
    this.scene.applyVisualSettings(this.settings);
    this.scene.start();

    this.registerServiceWorker();
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    await this.refreshLibrary();
    this.showTitle();
  }

  private async refreshLibrary(): Promise<void> {
    const [customRecords, scores] = await Promise.all([
      getAllCustomSongs(),
      getAllScores(),
    ]);
    this.scores = scores;

    const customItems: SongListItem[] = customRecords.map((rec) => ({
      id: rec.id,
      title: rec.title,
      artist: rec.artist,
      genre: rec.genre || 'Custom',
      bpm: rec.bpm,
      durationMs: rec.durationMs,
      biome: rec.biome,
      cover: rec.coverDataUrl || './covers/sunlit-morning.jpg',
      isCustom: true,
      previewStartMs: Math.round(rec.durationMs * 0.25),
      charts: { custom: rec.chart },
      customRecord: rec,
    }));

    this.songs = [...builtinToSongListItems(), ...customItems];
    if (!this.songs.some((s) => s.id === this.selectedSongId)) {
      this.selectedSongId = this.songs[0]?.id ?? 'sunlit-morning';
    }
  }

  private applyAudioSettings(): void {
    this.audio.setMusicVolume(this.settings.musicVolume);
    this.audio.setSfxVolume(this.settings.sfxVolume);
    this.audio.setHitsoundEnabled(this.settings.hitsoundEnabled);
    this.audio.setHitsoundPack(this.settings.hitsoundPack);
  }

  private toast(msg: string): void {
    const item = document.createElement('div');
    item.className = 'toast-item';
    item.textContent = msg;
    this.toastRoot.appendChild(item);
    setTimeout(() => item.remove(), 2600);
  }

  private cleanupActiveModes(): void {
    if (this.previewTimer) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = 0;
    }
    this.scene.setOnViewportChange(null);
    this.gameController?.stop();
    this.gameController = null;
    this.activeHud = null;
    this.editorController?.destroy();
    this.editorController = null;
    this.audio.stop();
  }

  // --- Screen 1: Title ---

  private showTitle(): void {
    this.cleanupActiveModes();
    this.inPlaytest = false;
    this.editorContext = null;
    this.scene.setMode('menu');

    renderTitleView(this.uiRoot, this.scene.getBiomeId(), {
      onPlay: () => {
        this.audio.ensureContext();
        this.audio.getHitsound().playUiTap();
        this.showSongSelect();
      },
      onImport: () => {
        this.audio.ensureContext();
        this.openImportFlow();
      },
      onSettings: () => {
        this.audio.ensureContext();
        this.openSettingsFlow();
      },
      onFullscreen: () => {
        void requestLandscapeFullscreen();
      },
      onSelectBiome: (biome: BiomeId) => {
        this.scene.applyBiome(biome);
      },
    });
  }

  // --- Screen 2: Song Select ---

  private showSongSelect(autoPreview = true, keepAudio = false): void {
    if (!keepAudio) {
      this.cleanupActiveModes();
    }
    this.inPlaytest = false;
    this.editorContext = null;
    this.scene.setMode('menu');

    const currentSong =
      this.songs.find((s) => s.id === this.selectedSongId) ?? this.songs[0];
    if (currentSong) {
      this.scene.applyBiome(currentSong.biome);
      if (autoPreview) this.schedulePreview(currentSong);
    }

    renderSongSelectView(
      this.uiRoot,
      {
        songs: this.songs,
        selectedSongId: this.selectedSongId,
        selectedDiff: this.selectedDiff,
        scores: this.scores,
      },
      {
        onBack: () => this.showTitle(),
        onSelectSong: (song) => {
          const sameSong = this.selectedSongId === song.id;
          this.selectedSongId = song.id;
          this.audio.getHitsound().playUiTap();
          if (!sameSong) {
            this.showSongSelect(true, false);
          }
        },
        onSelectDiff: (diff) => {
          if (this.selectedDiff === diff) return;
          this.selectedDiff = diff;
          this.audio.getHitsound().playUiTap();
          this.showSongSelect(false, true);
        },
        onPlay: (song, chart) => {
          void this.startGameplay(song, chart, 0, false);
        },
        onOpenEditor: (song, chart) => {
          void this.openTrackEditor(song, chart, 0);
        },
        onImport: () => this.openImportFlow(),
        onDeleteCustom: (song) => {
          if (!song.isCustom) return;
          void deleteCustomSong(song.id).then(async () => {
            await this.refreshLibrary();
            this.toast(`"${song.title}" dihapus`);
            this.showSongSelect(false, false);
          });
        },
        onSettings: () => this.openSettingsFlow(),
      }
    );
  }

  private schedulePreview(song: SongListItem): void {
    if (this.previewTimer) window.clearTimeout(this.previewTimer);
    this.audio.stop();
    this.previewTimer = window.setTimeout(async () => {
      try {
        await this.loadSongAudio(song);
        // Only start preview if user is still on Song Select for this song
        if (this.selectedSongId === song.id && !this.gameController && !this.editorController) {
          this.audio.play(song.previewStartMs, 1.0, 0.7);
        }
      } catch {
        // Autoplay may be blocked before first gesture; safely ignore
      }
    }, 220);
  }

  private async loadSongAudio(song: SongListItem): Promise<void> {
    if (song.isCustom && song.customRecord) {
      await this.audio.loadFromBlob(song.id, song.customRecord.audioBlob);
    } else if (song.audioUrl) {
      await this.audio.loadFromUrl(song.id, song.audioUrl);
    }
  }

  // --- Screen 3: 3D Gameplay ---

  private async startGameplay(
    song: SongListItem,
    chart: ChartData,
    startFromMs: number,
    isPlaytest: boolean
  ): Promise<void> {
    this.cleanupActiveModes();
    this.inPlaytest = isPlaytest;
    this.activeSong = song;
    this.activeChart = chart;

    try {
      await this.loadSongAudio(song);
      await this.audio.ensureRunning();
    } catch {
      this.toast('Gagal memuat audio lagu.');
      this.showSongSelect(false);
      return;
    }

    this.activeHud = new GameplayHUD(
      this.uiRoot,
      chart,
      this.settings,
      isPlaytest,
      {
        onPause: () => this.gameController?.pause(),
        onResume: () => this.gameController?.resume(),
        onRestart: () => {
          if (this.activeHud) {
            this.activeHud.setPaused(false);
            this.gameController?.restart(this.activeHud.getTouchSurface());
          }
        },
        onQuit: () => {
          if (this.inPlaytest && this.editorContext) {
            const ctx = this.editorContext;
            void this.openTrackEditor(ctx.song, ctx.draftChart, ctx.playheadMs);
          } else {
            this.showSongSelect(false);
          }
        },
      }
    );

    this.gameController = new GameController(
      this.scene,
      this.audio,
      this.settings,
      {
        onHudUpdate: (stats, songTimeMs, durationMs, spectrumBars, beatEnergy, dt, perf) => {
          this.activeHud?.updateStats(stats, songTimeMs, durationMs, spectrumBars, beatEnergy, dt, perf);
        },
        onJudgment: (ev) => {
          this.activeHud?.showJudgment(ev);
        },
        onPausedChange: (paused) => {
          this.activeHud?.setPaused(paused);
        },
        onFinished: (result) => {
          void this.handleGameplayFinished(result);
        },
      }
    );

    this.gameController.start(chart, this.activeHud.getTouchSurface(), startFromMs);

    const syncHudAnchors = () => {
      this.activeHud?.setComboAnchorX(this.scene.getComboCenterNormX(-6.0));
      this.activeHud?.setJudgeAnchorY(this.scene.getJudgeAnchorNormY(-0.95));
      this.gameController?.refreshInputLayout();
    };
    syncHudAnchors();
    this.scene.setOnViewportChange(syncHudAnchors);
  }

  private async handleGameplayFinished(result: GameplayResult): Promise<void> {
    let isNewBest = false;
    if (!this.inPlaytest) {
      isNewBest = await upsertBestScore({
        chartId: result.chartId,
        bestScore: result.score,
        bestAccuracy: result.accuracy,
        bestMaxCombo: result.maxCombo,
        bestProgressPct: result.comboProgressPct,
        grade: result.grade,
        fullCombo: result.fullCombo,
        allPerfect: result.allPerfect,
        updatedAt: Date.now(),
      });
      await this.refreshLibrary();
    }

    const finalResult: GameplayResult = { ...result, isNewBest };
    this.scene.setMode('menu');

    renderResultsView(this.uiRoot, finalResult, this.inPlaytest, {
      onRetry: () => {
        if (this.activeSong && this.activeChart) {
          const fromMs = this.inPlaytest ? this.editorContext?.playheadMs ?? 0 : 0;
          void this.startGameplay(this.activeSong, this.activeChart, fromMs, this.inPlaytest);
        }
      },
      onContinue: () => {
        if (this.inPlaytest && this.editorContext) {
          const ctx = this.editorContext;
          void this.openTrackEditor(ctx.song, ctx.draftChart, ctx.playheadMs);
        } else {
          this.showSongSelect(false);
        }
      },
    });
  }

  // --- Screen 4: Mobile Track Editor ---

  private async openTrackEditor(
    song: SongListItem,
    chart: ChartData,
    initialPlayheadMs = 0
  ): Promise<void> {
    this.cleanupActiveModes();
    this.inPlaytest = false;

    try {
      await this.loadSongAudio(song);
    } catch {
      this.toast('Gagal memuat audio untuk editor.');
      this.showSongSelect(false);
      return;
    }

    this.scene.setMode('editor');

    // If user chose "Remix di Editor" on a built-in song, clone it cleanly into a CustomSongRecord upon saving!
    this.editorContext = {
      song,
      customRecord: song.customRecord,
      playheadMs: initialPlayheadMs,
      draftChart: chart,
    };

    this.editorController = new TrackEditorController(
      this.uiRoot,
      this.audio,
      chart,
      {
        onSave: async (updatedChart) => {
          await this.persistEditedChart(song, updatedChart);
        },
        onPlaytest: (draftChart, fromMs) => {
          if (this.editorContext) {
            this.editorContext.draftChart = draftChart;
            this.editorContext.playheadMs = fromMs;
          }
          void this.startGameplay(song, draftChart, fromMs, true);
        },
        onExit: () => {
          void this.refreshLibrary().then(() => this.showSongSelect(false));
        },
        onToast: (msg) => this.toast(msg),
        getAudioOffsetMs: () => this.settings.audioOffsetMs,
        getAudioBlob: async () => {
          if (song.customRecord?.audioBlob) return song.customRecord.audioBlob;
          if (song.audioUrl) {
            try {
              const res = await fetch(song.audioUrl);
              if (res.ok) return await res.blob();
            } catch {
              return null;
            }
          }
          return null;
        },
      },
      initialPlayheadMs
    );
  }

  private async persistEditedChart(song: SongListItem, updatedChart: ChartData): Promise<void> {
    if (song.isCustom && song.customRecord) {
      const updatedRecord: CustomSongRecord = {
        ...song.customRecord,
        title: updatedChart.title,
        artist: updatedChart.artist,
        bpm: updatedChart.bpm,
        offsetMs: updatedChart.offsetMs,
        biome: updatedChart.biome,
        updatedAt: Date.now(),
        chart: updatedChart,
      };
      await saveCustomSong(updatedRecord);
      song.customRecord = updatedRecord;
      if (this.editorContext) this.editorContext.customRecord = updatedRecord;
      await this.refreshLibrary();
      return;
    }

    // Built-in song remixed in editor -> fetch its audio blob and save as a new Custom Song!
    if (song.audioUrl) {
      const res = await fetch(song.audioUrl);
      const blob = await res.blob();
      const newId = `remix-${song.id}-${Date.now().toString(36)}`;
      const remixChart: ChartData = {
        ...updatedChart,
        id: `${newId}-custom`,
        songId: newId,
        title: updatedChart.title.includes('(Remix)')
          ? updatedChart.title
          : `${updatedChart.title} (Remix)`,
        difficulty: 'Custom',
      };
      const record: CustomSongRecord = {
        id: newId,
        title: remixChart.title,
        artist: remixChart.artist,
        genre: 'Remix',
        bpm: remixChart.bpm,
        offsetMs: remixChart.offsetMs,
        durationMs: remixChart.durationMs,
        biome: remixChart.biome,
        coverDataUrl: song.cover,
        audioBlob: blob,
        audioFileName: `${song.id}.mp3`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        chart: remixChart,
      };
      await saveCustomSong(record);
      this.selectedSongId = newId;
      await this.refreshLibrary();
      const savedSong = this.songs.find((s) => s.id === newId);
      if (savedSong && this.editorContext) {
        this.editorContext.song = savedSong;
        this.editorContext.customRecord = record;
      }
    }
  }

  // --- Modals ---

  private openSettingsFlow(): void {
    openSettingsModal(
      document.body,
      this.settings,
      this.audio,
      {
        onChange: (next) => {
          this.settings = next;
          saveSettings(next);
          this.applyAudioSettings();
          this.scene.applyVisualSettings(next);
          this.activeHud?.applySettings(next);
          this.gameController?.updateSettings(next);
        },
        onClose: () => undefined,
      },
      this.scene.getDetectedDisplayHz()
    );
  }

  private openImportFlow(): void {
    openImportSongModal(document.body, this.audio, {
      onImported: async (record, openEditor) => {
        await saveCustomSong(record);
        this.selectedSongId = record.id;
        await this.refreshLibrary();
        const item = this.songs.find((s) => s.id === record.id);
        this.toast(`Lagu "${record.title}" berhasil diimpor!`);
        if (item && item.charts.custom) {
          if (openEditor) {
            await this.openTrackEditor(item, item.charts.custom, 0);
          } else {
            await this.startGameplay(item, item.charts.custom, 0, false);
          }
        }
      },
      onClose: () => undefined,
    });
  }

  private registerServiceWorker(): void {
    if ('serviceWorker' in navigator && import.meta.env.PROD) {
      window.addEventListener('load', () => {
        void navigator.serviceWorker.register('./sw.js').catch(() => undefined);
      });
    }
  }
}

// Boot Horizon Pulse
new HorizonPulseApp();
