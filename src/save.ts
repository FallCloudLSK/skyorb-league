import type { ControlMode, Difficulty, FactionId } from './config';
import type { MatchFormat } from './game';

export interface Settings {
  difficulty: Difficulty; half: number; mode: ControlMode; assist: boolean; tracking: boolean; gyro: boolean; format: MatchFormat;
}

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
  settings: Settings;
  /** playtest progress: matches finished, badges, per-faction record */
  played: number;
  tutorialDone: boolean;
  powerGoal: boolean;
  feedbackCount: number;
  byFaction: Partial<Record<FactionId, { w: number; d: number; l: number }>>;
  practiceBest: number;
}

const KEY = 'skyorb-save-v1';
const fresh = (): SaveData => ({
  version: 1, lastFaction: 'cat', wins: 0, losses: 0, draws: 0, goals: 0,
  settings: { difficulty: 'normal', half: 120, mode: 'striker', assist: true, tracking: true, gyro: false, format: 'quick' },
  played: 0, tutorialDone: false, powerGoal: false, feedbackCount: 0, byFaction: {}, practiceBest: 0,
});

export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh();
    const f = fresh(), d = JSON.parse(raw);
    const out: SaveData = { ...f, ...d, settings: { ...f.settings, ...(d.settings ?? {}) } };
    if (d.played === undefined) out.settings.format = 'quick'; // save from before the playtest build
    return out;
  } catch {
    return fresh();
  }
}

export function writeSave(s: SaveData) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: ignore */ }
}
