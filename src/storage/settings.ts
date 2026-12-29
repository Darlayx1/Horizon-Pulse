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

const SETTINGS_KEY = 'horizon-pulse:settings:v1';

const VALID_QUALITIES = new Set<GraphicsQuality>(['high', 'balanced', 'battery', 'esports']);
const VALID_FPS = new Set<TargetFpsOption>(['auto', 60, 90, 120, 144, 165, 240, 'unlimited']);
const VALID_OVERRIDES = new Set<FeatureOverride>(['auto', 'on', 'off']);
const VALID_PARTICLES = new Set<ParticleDensity>(['off', 'low', 'normal', 'high']);
const VALID_PACKS = new Set<HitsoundPack>(['crystal', 'arcade', 'soft']);
const VALID_MARGINS = new Set<TouchMarginMode>(['normal', 'wide']);

export const DEFAULT_KEY_BINDINGS: KeyBindings4 = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];

export function detectDefaultQuality(
  nav: { deviceMemory?: number; hardwareConcurrency?: number } | undefined =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined
): GraphicsQuality {
  if (!nav) return 'balanced';
  const mem = nav.deviceMemory ?? 4;
  const cores = nav.hardwareConcurrency ?? 4;
  if (mem <= 2 || cores <= 2) return 'battery';
  if (mem >= 6 && cores >= 6) return 'high';
  return 'balanced';
}

export function createDefaultSettings(): UserSettings {
  return {
    audioOffsetMs: 0,
    noteSpeed: 6.5,
    musicVolume: 0.85,
    sfxVolume: 0.78,
    hitsoundEnabled: true,
    showFastLate: true,
    hapticsEnabled: true,
    graphicsQuality: detectDefaultQuality(),
    laneGlowIntensity: 0.85,
    targetFps: 120,
    resolutionScale: 1.0,
    shadowsMode: 'auto',
    bloomMode: 'auto',
    particleDensity: 'normal',
    backgroundDim: 0,
    reducedMotion: false,
    noteScale: 1.0,
    cameraFovOffset: 0,
    mirrorMode: false,
    showTimingMs: false,
    autoPauseOnBlur: true,
    hitsoundPack: 'crystal',
    touchMargin: 'normal',
    showFpsCounter: true,
    showVisualizer: true,
    showFeverAura: true,
    keyBindings: [...DEFAULT_KEY_BINDINGS] as KeyBindings4,
  };
}

export const DEFAULT_SETTINGS: UserSettings = createDefaultSettings();

function sanitizeKeyBindings(raw: unknown): KeyBindings4 {
  if (Array.isArray(raw) && raw.length === 4 && raw.every((k) => typeof k === 'string' && k.length > 0)) {
    const unique = new Set(raw);
    if (unique.size === 4) {
      return [raw[0], raw[1], raw[2], raw[3]];
    }
  }
  return [...DEFAULT_KEY_BINDINGS] as KeyBindings4;
}

export function loadSettings(): UserSettings {
  const defaults = createDefaultSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      ...defaults,
      ...parsed,
      audioOffsetMs: Math.round(clamp(parsed.audioOffsetMs ?? defaults.audioOffsetMs, -250, 250)),
      noteSpeed: Math.round(clamp(parsed.noteSpeed ?? defaults.noteSpeed, 2.0, 12.0) * 10) / 10,
      musicVolume: clamp(parsed.musicVolume ?? defaults.musicVolume, 0, 1),
      sfxVolume: clamp(parsed.sfxVolume ?? defaults.sfxVolume, 0, 1),
      laneGlowIntensity: clamp(parsed.laneGlowIntensity ?? defaults.laneGlowIntensity, 0.3, 1.2),
      graphicsQuality:
        parsed.graphicsQuality && VALID_QUALITIES.has(parsed.graphicsQuality)
          ? parsed.graphicsQuality
          : defaults.graphicsQuality,
      targetFps:
        parsed.targetFps !== undefined && VALID_FPS.has(parsed.targetFps)
          ? parsed.targetFps
          : defaults.targetFps,
      resolutionScale:
        Math.round(clamp(parsed.resolutionScale ?? defaults.resolutionScale, 0.7, 1.0) * 20) / 20,
      shadowsMode:
        parsed.shadowsMode && VALID_OVERRIDES.has(parsed.shadowsMode)
          ? parsed.shadowsMode
          : defaults.shadowsMode,
      bloomMode:
        parsed.bloomMode && VALID_OVERRIDES.has(parsed.bloomMode)
          ? parsed.bloomMode
          : defaults.bloomMode,
      particleDensity:
        parsed.particleDensity && VALID_PARTICLES.has(parsed.particleDensity)
          ? parsed.particleDensity
          : defaults.particleDensity,
      backgroundDim:
        Math.round(clamp(parsed.backgroundDim ?? defaults.backgroundDim, 0, 0.6) * 20) / 20,
      reducedMotion: Boolean(parsed.reducedMotion ?? defaults.reducedMotion),
      noteScale: Math.round(clamp(parsed.noteScale ?? defaults.noteScale, 0.85, 1.15) * 100) / 100,
      cameraFovOffset: Math.round(clamp(parsed.cameraFovOffset ?? defaults.cameraFovOffset, -5, 5)),
      mirrorMode: Boolean(parsed.mirrorMode ?? defaults.mirrorMode),
      showTimingMs: Boolean(parsed.showTimingMs ?? defaults.showTimingMs),
      autoPauseOnBlur: Boolean(parsed.autoPauseOnBlur ?? defaults.autoPauseOnBlur),
      hitsoundPack:
        parsed.hitsoundPack && VALID_PACKS.has(parsed.hitsoundPack)
          ? parsed.hitsoundPack
          : defaults.hitsoundPack,
      touchMargin:
        parsed.touchMargin && VALID_MARGINS.has(parsed.touchMargin)
          ? parsed.touchMargin
          : defaults.touchMargin,
      showFpsCounter: Boolean(parsed.showFpsCounter ?? defaults.showFpsCounter),
      showVisualizer: Boolean(parsed.showVisualizer ?? defaults.showVisualizer),
      showFeverAura: Boolean(parsed.showFeverAura ?? defaults.showFeverAura),
      keyBindings: sanitizeKeyBindings(parsed.keyBindings),
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in private mode
  }
}

export function resetSettings(): UserSettings {
  const defaults = createDefaultSettings();
  saveSettings(defaults);
  return defaults;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
