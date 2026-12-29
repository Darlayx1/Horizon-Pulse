import type { AudioEngine } from '../audio/AudioEngine';
import type { GraphicsQuality, UserSettings } from '../types/gameplay';

export interface SettingsModalCallbacks {
  onChange: (next: UserSettings) => void;
  onClose: () => void;
}

export function openSettingsModal(
  parent: HTMLElement,
  initial: UserSettings,
  audio: AudioEngine,
  cb: SettingsModalCallbacks
): () => void {
  let settings: UserSettings = { ...initial };
  let calibTimer = 0;
  let calibRunning = false;
  let calibBeatTimes: number[] = [];
  let calibDeltas: number[] = [];

  const overlay = document.createElement('div');
  overlay.className = 'overlay-modal';
  overlay.innerHTML = `
    <div class="modal-card glass-panel">
      <div class="modal-head">
        <h3>Pengaturan Horizon Pulse</h3>
        <button id="set-close" class="btn-icon" aria-label="Tutup">✕</button>
      </div>

      <div class="settings-grid">
        <div class="setting-item">
          <div class="setting-item-head">
            <span>Kecepatan Note</span>
            <strong id="set-speed-val" class="mono">${settings.noteSpeed.toFixed(1)}</strong>
          </div>
          <input type="range" id="set-speed" class="range-slider" min="2.0" max="12.0" step="0.5" value="${settings.noteSpeed}" />
        </div>

        <div class="setting-item">
          <div class="setting-item-head">
            <span>Audio Offset (Sinkron HP)</span>
            <strong id="set-offset-val" class="mono">${settings.audioOffsetMs} ms</strong>
          </div>
          <input type="range" id="set-offset" class="range-slider" min="-200" max="200" step="2" value="${settings.audioOffsetMs}" />
        </div>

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
          <div class="setting-item-head"><span>Kualitas Grafis 3D</span></div>
          <select id="set-quality" class="input-compact">
            <option value="high" ${settings.graphicsQuality === 'high' ? 'selected' : ''}>Tinggi (Ultra Tajam & Shadow Penuh)</option>
            <option value="balanced" ${settings.graphicsQuality === 'balanced' ? 'selected' : ''}>Seimbang (Tajam, MSAA & Shadow)</option>
            <option value="battery" ${settings.graphicsQuality === 'battery' ? 'selected' : ''}>Hemat Baterai (Tajam 60 FPS)</option>
          </select>
        </div>

        <div class="setting-item" style="justify-content:center;gap:8px">
          <label class="toggle-row">
            <span>Aktifkan Hitsound</span>
            <input type="checkbox" id="set-hitsound" ${settings.hitsoundEnabled ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Indikator FAST / LATE</span>
            <input type="checkbox" id="set-fastlate" ${settings.showFastLate ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Getar Haptic Sentuhan</span>
            <input type="checkbox" id="set-haptics" ${settings.hapticsEnabled ? 'checked' : ''} />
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
    </div>
  `;

  parent.appendChild(overlay);

  const emitChange = () => cb.onChange({ ...settings });

  const stopCalib = () => {
    if (calibTimer) window.clearInterval(calibTimer);
    calibTimer = 0;
    calibRunning = false;
    overlay.querySelector('#calib-toggle')!.textContent = 'Mulai';
    overlay.querySelector('#calib-tap')!.classList.add('hidden');
  };

  const cleanup = () => {
    stopCalib();
    overlay.remove();
    cb.onClose();
  };

  overlay.querySelector('#set-close')?.addEventListener('click', cleanup);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) cleanup();
  });

  overlay.querySelector('#set-speed')?.addEventListener('input', (e) => {
    settings.noteSpeed = Number((e.target as HTMLInputElement).value);
    overlay.querySelector('#set-speed-val')!.textContent = settings.noteSpeed.toFixed(1);
    emitChange();
  });

  overlay.querySelector('#set-offset')?.addEventListener('input', (e) => {
    settings.audioOffsetMs = Number((e.target as HTMLInputElement).value);
    overlay.querySelector('#set-offset-val')!.textContent = `${settings.audioOffsetMs} ms`;
    emitChange();
  });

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

  overlay.querySelector('#set-quality')?.addEventListener('change', (e) => {
    settings.graphicsQuality = (e.target as HTMLSelectElement).value as GraphicsQuality;
    emitChange();
  });

  overlay.querySelector('#set-hitsound')?.addEventListener('change', (e) => {
    settings.hitsoundEnabled = (e.target as HTMLInputElement).checked;
    emitChange();
  });
  overlay.querySelector('#set-fastlate')?.addEventListener('change', (e) => {
    settings.showFastLate = (e.target as HTMLInputElement).checked;
    emitChange();
  });
  overlay.querySelector('#set-haptics')?.addEventListener('change', (e) => {
    settings.hapticsEnabled = (e.target as HTMLInputElement).checked;
    emitChange();
  });

  // Calibrator logic (120 BPM = 500ms interval)
  const dot = overlay.querySelector('#calib-dot')!;
  const statusEl = overlay.querySelector('#calib-status')!;
  const toggleBtn = overlay.querySelector('#calib-toggle')!;
  const tapBtn = overlay.querySelector('#calib-tap')!;

  toggleBtn.addEventListener('click', () => {
    if (calibRunning) {
      stopCalib();
      return;
    }
    audio.ensureContext();
    calibRunning = true;
    calibBeatTimes = [];
    calibDeltas = [];
    toggleBtn.textContent = 'Stop';
    tapBtn.classList.remove('hidden');
    statusEl.textContent = 'Ketuk tombol KETUK! tepat pada setiap bunyi (8×)...';

    let beatIdx = 0;
    const fireBeat = () => {
      const now = performance.now();
      calibBeatTimes.push(now);
      if (calibBeatTimes.length > 16) calibBeatTimes.shift();
      audio.getHitsound().playMetronome(beatIdx % 4 === 0);
      beatIdx++;
      dot.classList.add('beat');
      setTimeout(() => dot.classList.remove('beat'), 110);
    };
    fireBeat();
    calibTimer = window.setInterval(fireBeat, 500);
  });

  tapBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!calibRunning || calibBeatTimes.length === 0) return;
    const now = performance.now();
    // Compare against closest beat (past or upcoming next beat +500ms)
    const lastBeat = calibBeatTimes[calibBeatTimes.length - 1];
    const dPrev = now - lastBeat;
    const dNext = now - (lastBeat + 500);
    const delta = Math.abs(dPrev) < Math.abs(dNext) ? dPrev : dNext;
    if (Math.abs(delta) < 220) {
      calibDeltas.push(delta);
      const avg = Math.round(calibDeltas.reduce((a, b) => a + b, 0) / calibDeltas.length);
      statusEl.textContent = `Sampel ${calibDeltas.length}/8 • Rata-rata offset: ${avg} ms`;
      if (calibDeltas.length >= 8) {
        const clamped = Math.max(-200, Math.min(200, Math.round(avg / 2) * 2));
        settings.audioOffsetMs = clamped;
        (overlay.querySelector('#set-offset') as HTMLInputElement).value = String(clamped);
        overlay.querySelector('#set-offset-val')!.textContent = `${clamped} ms`;
        statusEl.textContent = `Kalibrasi selesai! Offset diatur ke ${clamped} ms.`;
        emitChange();
        stopCalib();
      }
    }
  });

  return cleanup;
}
