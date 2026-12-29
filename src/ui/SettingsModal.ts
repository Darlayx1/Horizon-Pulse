import type { AudioEngine } from '../audio/AudioEngine';
import { resolveEventPerfTimeMs } from '../gameplay/TouchInputController';
import { createDefaultSettings } from '../storage/settings';
import type {
  FeatureOverride,
  GraphicsQuality,
  HitsoundPack,
  KeyBindings4,
  ParticleDensity,
  TargetFpsOption,
  TouchMarginMode,
  UserSettings,
} from '../types/gameplay';

export interface SettingsModalCallbacks {
  onChange: (next: UserSettings) => void;
  onClose: () => void;
}

type SettingsTab = 'gameplay' | 'graphics' | 'audio' | 'hud';

function formatKeyCode(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'Space') return 'SPC';
  if (code === 'Semicolon') return ';';
  if (code === 'Comma') return ',';
  if (code === 'Period') return '.';
  if (code === 'Slash') return '/';
  if (code === 'Quote') return "'";
  return code.slice(0, 6).toUpperCase();
}

export function openSettingsModal(
  parent: HTMLElement,
  initial: UserSettings,
  audio: AudioEngine,
  cb: SettingsModalCallbacks,
  detectedDisplayHz = 60
): () => void {
  let settings: UserSettings = {
    ...initial,
    keyBindings: [...initial.keyBindings] as KeyBindings4,
  };
  let activeTab: SettingsTab = 'gameplay';
  let listeningLane: number | null = null;
  let calibTimer = 0;
  let calibRunning = false;
  let calibBeatPerfTimes: number[] = [];
  let calibDeltas: number[] = [];
  let calibAudioCancels: Array<() => void> = [];
  let calibVisualTimers: number[] = [];

  const overlay = document.createElement('div');
  overlay.className = 'overlay-modal';
  parent.appendChild(overlay);

  const emitChange = () =>
    cb.onChange({
      ...settings,
      keyBindings: [...settings.keyBindings] as KeyBindings4,
    });

  const stopCalib = () => {
    if (calibTimer) window.clearInterval(calibTimer);
    calibTimer = 0;
    calibRunning = false;
    for (const cancel of calibAudioCancels) cancel();
    calibAudioCancels = [];
    for (const tid of calibVisualTimers) window.clearTimeout(tid);
    calibVisualTimers = [];
    const toggleBtn = overlay.querySelector('#calib-toggle');
    const tapBtn = overlay.querySelector('#calib-tap');
    if (toggleBtn) toggleBtn.textContent = 'Mulai';
    if (tapBtn) tapBtn.classList.add('hidden');
  };

  const stopKeyListening = () => {
    if (listeningLane !== null) {
      listeningLane = null;
      window.removeEventListener('keydown', handleRebindKeydown, true);
    }
  };

  const handleRebindKeydown = (e: KeyboardEvent) => {
    if (listeningLane === null) return;
    e.preventDefault();
    e.stopPropagation();

    if (e.code === 'Escape') {
      stopKeyListening();
      renderModal();
      return;
    }

    const targetLane = listeningLane;
    const newCode = e.code;
    const existingIdx = settings.keyBindings.indexOf(newCode);
    if (existingIdx !== -1 && existingIdx !== targetLane) {
      // Swap cleanly so all 4 lanes always have distinct keys
      settings.keyBindings[existingIdx] = settings.keyBindings[targetLane];
    }
    settings.keyBindings[targetLane] = newCode;
    stopKeyListening();
    emitChange();
    renderModal();
  };

  const cleanup = () => {
    stopCalib();
    stopKeyListening();
    overlay.remove();
    cb.onClose();
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) cleanup();
  });

  const renderTabBody = (): string => {
    if (activeTab === 'gameplay') {
      return `
        <div class="settings-grid">
          <div class="setting-item">
            <div class="setting-item-head">
              <span>Kecepatan Note</span>
              <strong id="set-speed-val" class="mono">${settings.noteSpeed.toFixed(1)}</strong>
            </div>
            <input type="range" id="set-speed" class="range-slider" min="2.0" max="12.0" step="0.1" value="${settings.noteSpeed}" />
          </div>

          <div class="setting-item">
            <div class="setting-item-head">
              <span>Audio Offset (Sinkron HP)</span>
              <strong id="set-offset-val" class="mono">${settings.audioOffsetMs} ms</strong>
            </div>
            <input type="range" id="set-offset" class="range-slider" min="-250" max="250" step="1" value="${settings.audioOffsetMs}" />
            <div class="muted" style="font-size:10.5px;margin-top:2px">
              Latensi dasar audio (${audio.getEstimatedOutputLatencyMs()} ms) dikompensasi otomatis. Gunakan slider ini untuk penyesuaian halus / Bluetooth.
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-item-head">
              <span>Skala Ukuran Note</span>
              <strong id="set-notescale-val" class="mono">${Math.round(settings.noteScale * 100)}%</strong>
            </div>
            <input type="range" id="set-notescale" class="range-slider" min="0.85" max="1.15" step="0.05" value="${settings.noteScale}" />
          </div>

          <div class="setting-item">
            <div class="setting-item-head">
              <span>Sudut Kamera (FOV Offset)</span>
              <strong id="set-fov-val" class="mono">${settings.cameraFovOffset >= 0 ? '+' : ''}${settings.cameraFovOffset}°</strong>
            </div>
            <input type="range" id="set-fov" class="range-slider" min="-5" max="5" step="1" value="${settings.cameraFovOffset}" />
          </div>

          <div class="setting-item setting-toggles-span">
            <label class="toggle-row">
              <span>Mode Mirror (Cermin Lajur 1↔4, 2↔3)</span>
              <input type="checkbox" id="set-mirror" ${settings.mirrorMode ? 'checked' : ''} />
            </label>
            <label class="toggle-row">
              <span>Indikator FAST / LATE</span>
              <input type="checkbox" id="set-fastlate" ${settings.showFastLate ? 'checked' : ''} />
            </label>
            <label class="toggle-row">
              <span>Tampilkan Selisih Timing (±ms)</span>
              <input type="checkbox" id="set-timingms" ${settings.showTimingMs ? 'checked' : ''} />
            </label>
            <label class="toggle-row">
              <span>Auto-Pause Saat Pindah Tab / Aplikasi</span>
              <input type="checkbox" id="set-autopause" ${settings.autoPauseOnBlur ? 'checked' : ''} />
            </label>
          </div>
        </div>

        <!-- Interactive Mobile Tap Offset Calibrator -->
        <div class="calibrator-box">
          <div style="display:flex;align-items:center;gap:12px">
            <div id="calib-dot" class="calib-pulse"></div>
            <div>
              <div style="font-size:13px;font-weight:700">Kalibrasi Offset Sentuhan</div>
              <div id="calib-status" class="muted" style="font-size:11px">
                Cocok untuk headset Bluetooth / speaker HP. Mulai & ketuk mengikuti bunyi ketukan.
              </div>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button id="calib-toggle" class="btn-glass btn-sm">Mulai</button>
            <button id="calib-tap" class="btn-primary btn-sm hidden">KETUK!</button>
          </div>
        </div>
      `;
    }

    if (activeTab === 'graphics') {
      const hzHint =
        detectedDisplayHz <= 62
          ? `VSync browser terdeteksi: <strong>${detectedDisplayHz} Hz</strong>. Memilih <strong>90–240 FPS / Unlimited</strong> akan otomatis mengaktifkan <em>High-Frequency Scheduler ⚡</em> di atas 60Hz. Untuk tampilan fisik 120Hz native di iPhone ProMotion, matikan <em>"Prefer Page Rendering Updates near 60fps"</em> di Pengaturan Safari → Lanjutan → Feature Flags.`
          : `VSync browser terdeteksi: <strong>${detectedDisplayHz} Hz native</strong> — layar siap menampilkan FPS tinggi secara mulus!`;
      return `
        <div class="settings-hz-info">
          <span>${hzHint}</span>
        </div>
        <div class="settings-grid">
          <div class="setting-item">
            <div class="setting-item-head"><span>Preset Kualitas Grafis 3D</span></div>
            <select id="set-quality" class="input-compact">
              <option value="esports" ${settings.graphicsQuality === 'esports' ? 'selected' : ''}>Ultra 120+ FPS (Esports — Dingin & Cepat)</option>
              <option value="high" ${settings.graphicsQuality === 'high' ? 'selected' : ''}>Tinggi (Ultra Tajam & Shadow Penuh)</option>
              <option value="balanced" ${settings.graphicsQuality === 'balanced' ? 'selected' : ''}>Seimbang (Tajam, Adaptive MSAA & Shadow)</option>
              <option value="battery" ${settings.graphicsQuality === 'battery' ? 'selected' : ''}>Hemat Baterai (Suhu Rendah & Stabil)</option>
            </select>
          </div>

          <div class="setting-item">
            <div class="setting-item-head"><span>Target FPS Gameplay</span></div>
            <select id="set-fps" class="input-compact">
              <option value="auto" ${settings.targetFps === 'auto' ? 'selected' : ''}>Auto / Native Layar (VSync — Paling Dingin)</option>
              <option value="60" ${settings.targetFps === 60 ? 'selected' : ''}>60 FPS</option>
              <option value="90" ${settings.targetFps === 90 ? 'selected' : ''}>90 FPS</option>
              <option value="120" ${settings.targetFps === 120 ? 'selected' : ''}>120 FPS (Direkomendasikan)</option>
              <option value="144" ${settings.targetFps === 144 ? 'selected' : ''}>144 FPS</option>
              <option value="165" ${settings.targetFps === 165 ? 'selected' : ''}>165 FPS</option>
              <option value="240" ${settings.targetFps === 240 ? 'selected' : ''}>240 FPS</option>
              <option value="unlimited" ${settings.targetFps === 'unlimited' ? 'selected' : ''}>Unlimited (Unlock Penuh ⚡)</option>
            </select>
          </div>

          <div class="setting-item">
            <div class="setting-item-head">
              <span>Skala Resolusi Render</span>
              <strong id="set-resscale-val" class="mono">${Math.round(settings.resolutionScale * 100)}%</strong>
            </div>
            <input type="range" id="set-resscale" class="range-slider" min="0.7" max="1.0" step="0.05" value="${settings.resolutionScale}" />
          </div>

          <div class="setting-item">
            <div class="setting-item-head">
              <span>Intensitas Cahaya Lajur</span>
              <strong id="set-glow-val" class="mono">${Math.round(settings.laneGlowIntensity * 100)}%</strong>
            </div>
            <input type="range" id="set-glow" class="range-slider" min="0.3" max="1.2" step="0.05" value="${settings.laneGlowIntensity}" />
          </div>

          <div class="setting-item">
            <div class="setting-item-head">
              <span>Redupkan Latar (Background Dim)</span>
              <strong id="set-bgdim-val" class="mono">${Math.round(settings.backgroundDim * 100)}%</strong>
            </div>
            <input type="range" id="set-bgdim" class="range-slider" min="0" max="0.6" step="0.05" value="${settings.backgroundDim}" />
          </div>

          <div class="setting-item">
            <div class="setting-item-head"><span>Kepadatan Partikel</span></div>
            <select id="set-particles" class="input-compact">
              <option value="high" ${settings.particleDensity === 'high' ? 'selected' : ''}>Tinggi (Penuh)</option>
              <option value="normal" ${settings.particleDensity === 'normal' ? 'selected' : ''}>Normal (Seimbang)</option>
              <option value="low" ${settings.particleDensity === 'low' ? 'selected' : ''}>Rendah (Ringan)</option>
              <option value="off" ${settings.particleDensity === 'off' ? 'selected' : ''}>Mati (Maksimal FPS)</option>
            </select>
          </div>

          <div class="setting-item">
            <div class="setting-item-head"><span>Bayangan Real-Time (Shadows)</span></div>
            <select id="set-shadows" class="input-compact">
              <option value="auto" ${settings.shadowsMode === 'auto' ? 'selected' : ''}>Otomatis (Ikuti Preset)</option>
              <option value="on" ${settings.shadowsMode === 'on' ? 'selected' : ''}>Selalu Aktif</option>
              <option value="off" ${settings.shadowsMode === 'off' ? 'selected' : ''}>Nonaktif (Lebih Dingin)</option>
            </select>
          </div>

          <div class="setting-item">
            <div class="setting-item-head"><span>Efek Bloom HDR Interaksi</span></div>
            <select id="set-bloom" class="input-compact">
              <option value="auto" ${settings.bloomMode === 'auto' ? 'selected' : ''}>Otomatis (Ikuti Preset)</option>
              <option value="on" ${settings.bloomMode === 'on' ? 'selected' : ''}>Selalu Aktif</option>
              <option value="off" ${settings.bloomMode === 'off' ? 'selected' : ''}>Nonaktif (Maksimal FPS)</option>
            </select>
          </div>

          <div class="setting-item setting-toggles-span">
            <label class="toggle-row">
              <span>Kurangi Gerak Kamera (Matikan Beat FOV Kick & Goyang Menu)</span>
              <input type="checkbox" id="set-reducedmotion" ${settings.reducedMotion ? 'checked' : ''} />
            </label>
          </div>
        </div>
      `;
    }

    if (activeTab === 'audio') {
      return `
        <div class="settings-grid">
          <div class="setting-item">
            <div class="setting-item-head">
              <span>Volume Musik</span>
              <strong id="set-mvol-val" class="mono">${Math.round(settings.musicVolume * 100)}%</strong>
            </div>
            <input type="range" id="set-mvol" class="range-slider" min="0" max="1" step="0.05" value="${settings.musicVolume}" />
          </div>

          <div class="setting-item">
            <div class="setting-item-head">
              <span>Volume Hitsound</span>
              <strong id="set-svol-val" class="mono">${Math.round(settings.sfxVolume * 100)}%</strong>
            </div>
            <input type="range" id="set-svol" class="range-slider" min="0" max="1" step="0.05" value="${settings.sfxVolume}" />
          </div>

          <div class="setting-item">
            <div class="setting-item-head"><span>Tema Suara Hitsound</span></div>
            <select id="set-pack" class="input-compact">
              <option value="crystal" ${settings.hitsoundPack === 'crystal' ? 'selected' : ''}>Kristal (Bawaan Jernih)</option>
              <option value="arcade" ${settings.hitsoundPack === 'arcade' ? 'selected' : ''}>Arcade Crisp (Tajam & Cepat)</option>
              <option value="soft" ${settings.hitsoundPack === 'soft' ? 'selected' : ''}>Kayu Lembut (Nyaman Telinga)</option>
            </select>
          </div>

          <div class="setting-item">
            <div class="setting-item-head"><span>Margin Sentuh Tepi Lajur</span></div>
            <select id="set-touchmargin" class="input-compact">
              <option value="normal" ${settings.touchMargin === 'normal' ? 'selected' : ''}>Normal (8% — Presisi)</option>
              <option value="wide" ${settings.touchMargin === 'wide' ? 'selected' : ''}>Lebar (14% — Nyaman Ibu Jari)</option>
            </select>
          </div>

          <div class="setting-item setting-toggles-span">
            <label class="toggle-row">
              <span>Aktifkan Hitsound</span>
              <input type="checkbox" id="set-hitsound" ${settings.hitsoundEnabled ? 'checked' : ''} />
            </label>
            <label class="toggle-row">
              <span>Getar Haptic Sentuhan (HP/Tablet)</span>
              <input type="checkbox" id="set-haptics" ${settings.hapticsEnabled ? 'checked' : ''} />
            </label>
          </div>
        </div>
      `;
    }

    // Tab 4: HUD & Kontrol
    return `
      <div class="settings-grid">
        <div class="setting-item setting-toggles-span">
          <label class="toggle-row">
            <span>Tampilkan Penghitung FPS & Frame Time (ms)</span>
            <input type="checkbox" id="set-showfps" ${settings.showFpsCounter ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Tampilkan Audio Visualizer Mini HUD</span>
            <input type="checkbox" id="set-showviz" ${settings.showVisualizer ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Tampilkan Efek Aura Combo Fever</span>
            <input type="checkbox" id="set-showfever" ${settings.showFeverAura ? 'checked' : ''} />
          </label>
        </div>

        <div class="setting-item setting-toggles-span">
          <div class="setting-item-head">
            <span>Kustomisasi Tombol Keyboard (4 Lajur)</span>
            <span class="muted" style="font-size:11px">${
              listeningLane !== null ? 'Tekan tombol baru (ESC batal)...' : 'Klik lajur untuk ubah'
            }</span>
          </div>
          <div class="keybind-row">
            ${[0, 1, 2, 3]
              .map(
                (lane) => `
              <button class="keybind-btn ${listeningLane === lane ? 'listening' : ''}" data-bind-lane="${lane}">
                <span class="keybind-lane">LAJUR ${lane + 1}</span>
                <strong class="keybind-key mono">${
                  listeningLane === lane ? '...' : formatKeyCode(settings.keyBindings[lane])
                }</strong>
              </button>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="setting-item setting-toggles-span setting-reset-row">
          <span class="muted" style="font-size:11.5px">Kembalikan seluruh pengaturan grafis, audio, gameplay & kontrol ke bawaan.</span>
          <button id="set-reset-all" class="btn-danger btn-sm">↺ Reset Default</button>
        </div>
      </div>
    `;
  };

  const renderModal = () => {
    stopCalib();
    overlay.innerHTML = `
      <div class="modal-card glass-panel settings-modal-card">
        <div class="modal-head">
          <h3>Pengaturan Horizon Pulse</h3>
          <button id="set-close" class="btn-icon" aria-label="Tutup">✕</button>
        </div>

        <div class="settings-tabs" role="tablist">
          <button class="settings-tab ${activeTab === 'gameplay' ? 'active' : ''}" data-tab="gameplay">Gameplay</button>
          <button class="settings-tab ${activeTab === 'graphics' ? 'active' : ''}" data-tab="graphics">Grafis & FPS</button>
          <button class="settings-tab ${activeTab === 'audio' ? 'active' : ''}" data-tab="audio">Audio & Sentuh</button>
          <button class="settings-tab ${activeTab === 'hud' ? 'active' : ''}" data-tab="hud">HUD & Kontrol</button>
        </div>

        <div class="settings-tab-body">
          ${renderTabBody()}
        </div>
      </div>
    `;

    bindModalEvents();
  };

  const bindModalEvents = () => {
    overlay.querySelector('#set-close')?.addEventListener('click', cleanup);

    overlay.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.tab as SettingsTab;
        if (nextTab === activeTab) return;
        stopKeyListening();
        activeTab = nextTab;
        renderModal();
      });
    });

    // --- Tab 1: Gameplay ---
    overlay.querySelector('#set-speed')?.addEventListener('input', (e) => {
      settings.noteSpeed = Math.round(Number((e.target as HTMLInputElement).value) * 10) / 10;
      overlay.querySelector('#set-speed-val')!.textContent = settings.noteSpeed.toFixed(1);
      emitChange();
    });

    overlay.querySelector('#set-offset')?.addEventListener('input', (e) => {
      settings.audioOffsetMs = Math.round(Number((e.target as HTMLInputElement).value));
      overlay.querySelector('#set-offset-val')!.textContent = `${settings.audioOffsetMs} ms`;
      emitChange();
    });

    overlay.querySelector('#set-notescale')?.addEventListener('input', (e) => {
      settings.noteScale = Math.round(Number((e.target as HTMLInputElement).value) * 100) / 100;
      overlay.querySelector('#set-notescale-val')!.textContent = `${Math.round(settings.noteScale * 100)}%`;
      emitChange();
    });

    overlay.querySelector('#set-fov')?.addEventListener('input', (e) => {
      settings.cameraFovOffset = Math.round(Number((e.target as HTMLInputElement).value));
      overlay.querySelector('#set-fov-val')!.textContent = `${settings.cameraFovOffset >= 0 ? '+' : ''}${settings.cameraFovOffset}°`;
      emitChange();
    });

    overlay.querySelector('#set-mirror')?.addEventListener('change', (e) => {
      settings.mirrorMode = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    overlay.querySelector('#set-fastlate')?.addEventListener('change', (e) => {
      settings.showFastLate = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    overlay.querySelector('#set-timingms')?.addEventListener('change', (e) => {
      settings.showTimingMs = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    overlay.querySelector('#set-autopause')?.addEventListener('change', (e) => {
      settings.autoPauseOnBlur = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    // Sample-accurate Web Audio Tap Calibrator (120 BPM = 0.5s interval)
    const dot = overlay.querySelector('#calib-dot');
    const statusEl = overlay.querySelector('#calib-status');
    const toggleBtn = overlay.querySelector('#calib-toggle');
    const tapBtn = overlay.querySelector('#calib-tap');

    if (dot && statusEl && toggleBtn && tapBtn) {
      toggleBtn.addEventListener('click', () => {
        if (calibRunning) {
          stopCalib();
          return;
        }
        calibRunning = true;
        calibBeatPerfTimes = [];
        calibDeltas = [];
        toggleBtn.textContent = 'Stop';
        tapBtn.classList.remove('hidden');
        statusEl.textContent = 'Ketuk tombol KETUK! tepat pada setiap bunyi (8×)...';

        void audio.ensureRunning().then((ctx) => {
          if (!calibRunning) return;
          const beatSec = 0.5;
          let nextBeatCtx = ctx.currentTime + 0.12;
          let beatIdx = 0;

          const scheduleAhead = () => {
            if (!calibRunning) return;
            const horizon = ctx.currentTime + 0.2;
            while (nextBeatCtx <= horizon) {
              const targetCtx = nextBeatCtx;
              const isDown = beatIdx % 4 === 0;
              const cancel = audio.getHitsound().playMetronome(isDown, targetCtx);
              if (cancel) {
                calibAudioCancels.push(cancel);
                if (calibAudioCancels.length > 16) calibAudioCancels.shift();
              }

              const presentedPerfMs = audio.ctxTimeToPresentedPerfMs(targetCtx);
              calibBeatPerfTimes.push(presentedPerfMs);
              if (calibBeatPerfTimes.length > 24) calibBeatPerfTimes.shift();

              const delayMs = Math.max(0, Math.round(presentedPerfMs - performance.now()));
              const tOn = window.setTimeout(() => {
                if (!calibRunning) return;
                dot.classList.add('beat');
                const tOff = window.setTimeout(() => dot.classList.remove('beat'), 110);
                calibVisualTimers.push(tOff);
              }, delayMs);
              calibVisualTimers.push(tOn);

              nextBeatCtx += beatSec;
              beatIdx++;
            }
          };

          scheduleAhead();
          calibTimer = window.setInterval(scheduleAhead, 40);
        });
      });

      tapBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (!calibRunning || calibBeatPerfTimes.length === 0) return;
        const tapPerfMs = resolveEventPerfTimeMs(e.timeStamp);

        // Find nearest scheduled beat in presented speaker time
        let bestDelta = Infinity;
        for (let i = 0; i < calibBeatPerfTimes.length; i++) {
          const d = tapPerfMs - calibBeatPerfTimes[i];
          if (Math.abs(d) < Math.abs(bestDelta)) {
            bestDelta = d;
          }
        }

        if (Math.abs(bestDelta) < 220) {
          calibDeltas.push(bestDelta);
          const sorted = [...calibDeltas].sort((a, b) => a - b);
          // Trimmed mean (drop min & max once >= 5 samples) to reject accidental outlier taps
          const slice = sorted.length >= 5 ? sorted.slice(1, -1) : sorted;
          const avg = Math.round(slice.reduce((a, b) => a + b, 0) / slice.length);
          statusEl.textContent = `Sampel ${calibDeltas.length}/8 • Rata-rata offset: ${avg} ms`;
          if (calibDeltas.length >= 8) {
            const clamped = Math.max(-250, Math.min(250, avg));
            settings.audioOffsetMs = clamped;
            const offsetIn = overlay.querySelector('#set-offset') as HTMLInputElement | null;
            if (offsetIn) offsetIn.value = String(clamped);
            const offsetVal = overlay.querySelector('#set-offset-val');
            if (offsetVal) offsetVal.textContent = `${clamped} ms`;
            statusEl.textContent = `Kalibrasi selesai! Offset diatur ke ${clamped} ms.`;
            emitChange();
            stopCalib();
          }
        }
      });
    }

    // --- Tab 2: Grafis & FPS ---
    overlay.querySelector('#set-quality')?.addEventListener('change', (e) => {
      settings.graphicsQuality = (e.target as HTMLSelectElement).value as GraphicsQuality;
      emitChange();
    });

    overlay.querySelector('#set-fps')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      settings.targetFps = (
        val === 'auto' || val === 'unlimited' ? val : Number(val)
      ) as TargetFpsOption;
      emitChange();
    });

    overlay.querySelector('#set-resscale')?.addEventListener('input', (e) => {
      settings.resolutionScale =
        Math.round(Number((e.target as HTMLInputElement).value) * 20) / 20;
      overlay.querySelector('#set-resscale-val')!.textContent = `${Math.round(
        settings.resolutionScale * 100
      )}%`;
      emitChange();
    });

    overlay.querySelector('#set-glow')?.addEventListener('input', (e) => {
      settings.laneGlowIntensity =
        Math.round(Number((e.target as HTMLInputElement).value) * 20) / 20;
      overlay.querySelector('#set-glow-val')!.textContent = `${Math.round(
        settings.laneGlowIntensity * 100
      )}%`;
      emitChange();
    });

    overlay.querySelector('#set-bgdim')?.addEventListener('input', (e) => {
      settings.backgroundDim = Math.round(Number((e.target as HTMLInputElement).value) * 20) / 20;
      overlay.querySelector('#set-bgdim-val')!.textContent = `${Math.round(
        settings.backgroundDim * 100
      )}%`;
      emitChange();
    });

    overlay.querySelector('#set-particles')?.addEventListener('change', (e) => {
      settings.particleDensity = (e.target as HTMLSelectElement).value as ParticleDensity;
      emitChange();
    });

    overlay.querySelector('#set-shadows')?.addEventListener('change', (e) => {
      settings.shadowsMode = (e.target as HTMLSelectElement).value as FeatureOverride;
      emitChange();
    });

    overlay.querySelector('#set-bloom')?.addEventListener('change', (e) => {
      settings.bloomMode = (e.target as HTMLSelectElement).value as FeatureOverride;
      emitChange();
    });

    overlay.querySelector('#set-reducedmotion')?.addEventListener('change', (e) => {
      settings.reducedMotion = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    // --- Tab 3: Audio & Sentuh ---
    overlay.querySelector('#set-mvol')?.addEventListener('input', (e) => {
      settings.musicVolume = Number((e.target as HTMLInputElement).value);
      overlay.querySelector('#set-mvol-val')!.textContent = `${Math.round(settings.musicVolume * 100)}%`;
      emitChange();
    });

    overlay.querySelector('#set-svol')?.addEventListener('input', (e) => {
      settings.sfxVolume = Number((e.target as HTMLInputElement).value);
      overlay.querySelector('#set-svol-val')!.textContent = `${Math.round(settings.sfxVolume * 100)}%`;
      emitChange();
    });

    overlay.querySelector('#set-pack')?.addEventListener('change', (e) => {
      settings.hitsoundPack = (e.target as HTMLSelectElement).value as HitsoundPack;
      emitChange();
      // Instant preview of selected hitsound theme!
      audio.ensureContext();
      audio.setHitsoundPack(settings.hitsoundPack);
      audio.getHitsound().playHit('PERFECT', 'tap');
    });

    overlay.querySelector('#set-touchmargin')?.addEventListener('change', (e) => {
      settings.touchMargin = (e.target as HTMLSelectElement).value as TouchMarginMode;
      emitChange();
    });

    overlay.querySelector('#set-hitsound')?.addEventListener('change', (e) => {
      settings.hitsoundEnabled = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    overlay.querySelector('#set-haptics')?.addEventListener('change', (e) => {
      settings.hapticsEnabled = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    // --- Tab 4: HUD & Kontrol ---
    overlay.querySelector('#set-showfps')?.addEventListener('change', (e) => {
      settings.showFpsCounter = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    overlay.querySelector('#set-showviz')?.addEventListener('change', (e) => {
      settings.showVisualizer = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    overlay.querySelector('#set-showfever')?.addEventListener('change', (e) => {
      settings.showFeverAura = (e.target as HTMLInputElement).checked;
      emitChange();
    });

    overlay.querySelectorAll<HTMLButtonElement>('[data-bind-lane]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lane = Number(btn.dataset.bindLane);
        stopKeyListening();
        listeningLane = lane;
        window.addEventListener('keydown', handleRebindKeydown, true);
        renderModal();
      });
    });

    overlay.querySelector('#set-reset-all')?.addEventListener('click', () => {
      stopKeyListening();
      settings = createDefaultSettings();
      emitChange();
      renderModal();
    });
  };

  renderModal();
  return cleanup;
}
