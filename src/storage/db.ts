import type { CustomSongRecord, ScoreRecord } from '../types/chart';

const DB_NAME = 'HorizonPulseDB';
const DB_VERSION = 1;
const STORE_CUSTOM_SONGS = 'customSongs';
const STORE_SCORES = 'scores';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CUSTOM_SONGS)) {
        db.createObjectStore(STORE_CUSTOM_SONGS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SCORES)) {
        db.createObjectStore(STORE_SCORES, { keyPath: 'chartId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txRequest<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

export async function getAllCustomSongs(): Promise<CustomSongRecord[]> {
  try {
    const items = await txRequest<CustomSongRecord[]>(STORE_CUSTOM_SONGS, 'readonly', (s) =>
      s.getAll()
    );
    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function getCustomSong(id: string): Promise<CustomSongRecord | undefined> {
  try {
    return await txRequest<CustomSongRecord | undefined>(STORE_CUSTOM_SONGS, 'readonly', (s) =>
      s.get(id)
    );
  } catch {
    return undefined;
  }
}

export async function saveCustomSong(record: CustomSongRecord): Promise<void> {
  await txRequest(STORE_CUSTOM_SONGS, 'readwrite', (s) => s.put(record));
}

export async function deleteCustomSong(id: string): Promise<void> {
  await txRequest(STORE_CUSTOM_SONGS, 'readwrite', (s) => s.delete(id));
}

export async function getAllScores(): Promise<Record<string, ScoreRecord>> {
  try {
    const rows = await txRequest<ScoreRecord[]>(STORE_SCORES, 'readonly', (s) => s.getAll());
    const map: Record<string, ScoreRecord> = {};
    for (const r of rows) map[r.chartId] = r;
    return map;
  } catch {
    return {};
  }
}

export async function getScore(chartId: string): Promise<ScoreRecord | undefined> {
  try {
    return await txRequest<ScoreRecord | undefined>(STORE_SCORES, 'readonly', (s) =>
      s.get(chartId)
    );
  } catch {
    return undefined;
  }
}

export async function upsertBestScore(incoming: ScoreRecord): Promise<boolean> {
  const existing = await getScore(incoming.chartId);
  const isNewBest = !existing || incoming.bestScore > existing.bestScore;
  const merged: ScoreRecord = existing
    ? {
        chartId: incoming.chartId,
        bestScore: Math.max(existing.bestScore, incoming.bestScore),
        bestAccuracy: Math.max(existing.bestAccuracy, incoming.bestAccuracy),
        bestMaxCombo: Math.max(existing.bestMaxCombo, incoming.bestMaxCombo),
        bestProgressPct: Math.max(existing.bestProgressPct, incoming.bestProgressPct),
        grade: isNewBest ? incoming.grade : existing.grade,
        fullCombo: existing.fullCombo || incoming.fullCombo,
        allPerfect: existing.allPerfect || incoming.allPerfect,
        updatedAt: Date.now(),
      }
    : incoming;

  await txRequest(STORE_SCORES, 'readwrite', (s) => s.put(merged));
  return isNewBest;
}
