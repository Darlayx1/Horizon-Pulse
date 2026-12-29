import type { GraphicsQuality, UserSettings } from '../types/gameplay';

const SETTINGS_KEY = 'horizon-pulse:settings:v1';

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

export const DEFAULT_SETTINGS: UserSettings = {
  audioOffsetMs: 0,
  noteSpeed: 6.5,
  musicVolume: 0.85,
  sfxVolume: 0.78,
  hitsoundEnabled: true,
  showFastLate: true,
  hapticsEnabled: true,
  graphicsQuality: detectDefaultQuality(),
  laneGlowIntensity: 0.85,
};

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      audioOffsetMs: clamp(parsed.audioOffsetMs ?? DEFAULT_SETTINGS.audioOffsetMs, -250, 250),
      noteSpeed: clamp(parsed.noteSpeed ?? DEFAULT_SETTINGS.noteSpeed, 2.0, 12.0),
      musicVolume: clamp(parsed.musicVolume ?? DEFAULT_SETTINGS.musicVolume, 0, 1),
      sfxVolume: clamp(parsed.sfxVolume ?? DEFAULT_SETTINGS.sfxVolume, 0, 1),
      laneGlowIntensity: clamp(parsed.laneGlowIntensity ?? DEFAULT_SETTINGS.laneGlowIntensity, 0.3, 1.2),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in private mode
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
