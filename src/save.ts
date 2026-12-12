import type { FactionId } from './config';

/**
 * Local-first save. Phase 1 will mirror this object to Firestore (players/{uid})
 * after anonymous sign-in; the shape is kept flat so it syncs as one document.
 */
export interface SaveData {
  version: 1;
  lastFaction: FactionId;
  wins: number;
  losses: number;
  draws: number;
  goals: number;
}

const KEY = 'skyorb-save-v1';
const fresh = (): SaveData => ({ version: 1, lastFaction: 'cat', wins: 0, losses: 0, draws: 0, goals: 0 });

export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...fresh(), ...JSON.parse(raw) } : fresh();
  } catch {
    return fresh();
  }
}

export function writeSave(s: SaveData) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: ignore */ }
}
