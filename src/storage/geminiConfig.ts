import type { AiEngineMode } from '../types/editor';

export const GEMINI_MODEL_ID = 'gemini-helium';
export const GEMINI_THINKING_LEVEL = 'high';
export const GOOGLE_AI_STUDIO_API_KEY_URL = 'https://aistudio.google.com/apikey';

const GEMINI_API_KEY_STORAGE = 'horizon-pulse:gemini-api-key:v1';
const GEMINI_PREFS_STORAGE = 'horizon-pulse:ai-prefs:v1';

export interface StoredAiPrefs {
  rememberKey: boolean;
  lastEngine: AiEngineMode;
}

const DEFAULT_PREFS: StoredAiPrefs = {
  rememberKey: true,
  lastEngine: 'gemini',
};

function safeStorage(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Ignore storage access errors in restricted/private contexts
  }
  return null;
}

/**
 * Loads the user's custom Gemini API key from localStorage (never exported to chart JSON or IndexedDB).
 */
export function loadGeminiApiKey(): string {
  const storage = safeStorage();
  if (!storage) return '';
  try {
    return (storage.getItem(GEMINI_API_KEY_STORAGE) ?? '').trim();
  } catch {
    return '';
  }
}

/**
 * Persists the user's custom Gemini API key locally in this browser.
 */
export function saveGeminiApiKey(apiKey: string): void {
  const storage = safeStorage();
  if (!storage) return;
  const trimmed = apiKey.trim();
  try {
    if (!trimmed) {
      storage.removeItem(GEMINI_API_KEY_STORAGE);
    } else {
      storage.setItem(GEMINI_API_KEY_STORAGE, trimmed);
    }
  } catch {
    // Ignore quota errors
  }
}

export function clearGeminiApiKey(): void {
  const storage = safeStorage();
  if (!storage) return;
  try {
    storage.removeItem(GEMINI_API_KEY_STORAGE);
  } catch {
    // Ignore storage errors
  }
}

export function loadAiPrefs(): StoredAiPrefs {
  const storage = safeStorage();
  if (!storage) return { ...DEFAULT_PREFS };
  try {
    const raw = storage.getItem(GEMINI_PREFS_STORAGE);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<StoredAiPrefs>;
    return {
      rememberKey: parsed.rememberKey !== false,
      lastEngine: parsed.lastEngine === 'local' ? 'local' : 'gemini',
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveAiPrefs(prefs: Partial<StoredAiPrefs>): StoredAiPrefs {
  const merged: StoredAiPrefs = { ...loadAiPrefs(), ...prefs };
  const storage = safeStorage();
  if (storage) {
    try {
      storage.setItem(GEMINI_PREFS_STORAGE, JSON.stringify(merged));
    } catch {
      // Ignore quota errors
    }
  }
  return merged;
}
