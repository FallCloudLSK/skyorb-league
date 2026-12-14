/**
 * Playtest records. Each match keeps a summary, an event log and a 4 Hz sample of the player's
 * drone. Records wait in localStorage (the outbox) and are gzip-compressed when uploaded, so a
 * closed tab or a lost connection does not lose them. Typical upload: 15-40 KB per match.
 */
import { BUILD_DATE, VERSION } from './config';
import { put, uid } from './firebase';
import type { GameEvent, MatchSetup, Probe } from './game';

const OUTBOX = 'skyorb-outbox-v1';
/** ?demo (AI-vs-AI balance runs) never records or uploads. */
const DEMO = new URLSearchParams(location.search).has('demo');
const PREFS = 'skyorb-tester-v1';
const MAX_OUTBOX = 10;

export interface TesterPrefs { upload: boolean; nick: string; tester: string; }

export function loadPrefs(): TesterPrefs {
  let p: TesterPrefs = { upload: true, nick: '', tester: '' };
  try { p = { ...p, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') }; } catch { /* keep defaults */ }
  // invitation links: ?tester=A07 tags this device's records with a group / invite code
  const code = new URLSearchParams(location.search).get('tester');
  if (code) p.tester = code.slice(0, 24).replace(/[^\w-]/g, '');
  savePrefs(p);
  return p;
}
export function savePrefs(p: TesterPrefs) {
  try { localStorage.setItem(PREFS, JSON.stringify(p)); } catch { /* private mode */ }
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const device = () => ({
  touch: matchMedia('(pointer: coarse)').matches,
  w: innerWidth, h: innerHeight, dpr: devicePixelRatio,
  ua: navigator.userAgent.slice(0, 160),
  lang: navigator.language,
});

interface MatchRecord {
  id: string; v: string; build: string; mode: string;
  setup: MatchSetup; started: string; device: ReturnType<typeof device>; tester: string; nick: string;
  /** done = played to the end, quit = left from the menu, closed = tab closed mid-match */
  result?: 'done' | 'quit' | 'closed';
  score?: number[]; seconds?: number; counts?: Record<string, unknown>;
  fps?: { avg: number; min: number };
  /** events: [t, code, ...args]; samples: [x, y, z, mx, mz, up, flags] every 0.25 s (flags: 1 dash held, 2 fallen, 4|8 slot) */
  ev: (number | string)[][]; sm: number[][];
}

let cur: MatchRecord | null = null;
let fpsFrames = 0, fpsTime = 0, fpsMin = 999, fpsSum = 0, fpsN = 0;

function newId() {
  const a = new Uint8Array(9);
  crypto.getRandomValues(a);
  return Date.now().toString(36) + Array.from(a, (b) => (b % 36).toString(36)).join('');
}

export function begin(setup: MatchSetup, prefs: TesterPrefs): string {
  if (DEMO) { cur = null; return ''; }
  cur = {
    id: newId(), v: VERSION, build: BUILD_DATE, mode: setup.format, setup, started: new Date().toISOString(),
    device: device(), tester: prefs.tester, nick: prefs.nick, ev: [], sm: [],
  };
  fpsFrames = 0; fpsTime = 0; fpsMin = 999; fpsSum = 0; fpsN = 0;
  return cur.id;
}

export function event(e: GameEvent, ...a: (number | string)[]) {
  if (cur && cur.ev.length < 4000) cur.ev.push([a[0] ?? 0, e, ...a.slice(1)]);
}

export function sample(p: Probe) {
  if (!cur || cur.sm.length > 4800) return;
  const flags = (p.dash ? 1 : 0) | (p.fallen ? 2 : 0) | (p.slot << 2);
  cur.sm.push([r1(p.x), r1(p.y), r1(p.z), r1(p.mx), r1(p.mz), r1(p.up), flags, Math.round(p.bal)]);
}

export function frame(dt: number) {
  fpsFrames++; fpsTime += dt;
  if (fpsTime >= 1) {
    const fps = fpsFrames / fpsTime;
    fpsMin = Math.min(fpsMin, fps); fpsSum += fps; fpsN++;
    fpsFrames = 0; fpsTime = 0;
  }
}

/** Closes the current record and queues it; returns its id (feedback refers to it). */
export function end(result: MatchRecord['result'], score: number[], seconds: number, counts: Record<string, unknown>): string | null {
  if (!cur) return null;
  const rec = cur;
  cur = null;
  rec.result = result; rec.score = score; rec.seconds = Math.round(seconds); rec.counts = counts;
  rec.fps = { avg: fpsN ? Math.round(fpsSum / fpsN) : 0, min: fpsN ? Math.round(fpsMin) : 0 };
  queue({ kind: 'match', id: rec.id, data: rec });
  return rec.id;
}

export function active() { return cur !== null; }

interface Pending { kind: 'match' | 'feedback' | 'player'; id: string; data: unknown; }

function readOutbox(): Pending[] {
  try { return JSON.parse(localStorage.getItem(OUTBOX) ?? '[]'); } catch { return []; }
}
function writeOutbox(q: Pending[]) {
  try { localStorage.setItem(OUTBOX, JSON.stringify(q.slice(-MAX_OUTBOX))); } catch { /* full: drop */ }
}
function queue(p: Pending) {
  const q = readOutbox().filter((x) => !(x.kind === p.kind && x.id === p.id));
  q.push(p);
  writeOutbox(q);
}

export function feedback(matchId: string, data: Record<string, unknown>) {
  queue({ kind: 'feedback', id: matchId, data: { ...data, match: matchId, v: VERSION } });
  void flush();
}

export function player(prefs: TesterPrefs, played: number) {
  if (DEMO) return;
  queue({ kind: 'player', id: 'me', data: { nick: prefs.nick, tester: prefs.tester, v: VERSION, played, device: device() } });
}

async function gzip64(text: string): Promise<{ enc: string; blob: string }> {
  if (typeof CompressionStream === 'undefined') return { enc: 'json', blob: text };
  const buf = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return { enc: 'gzip-b64', blob: btoa(s) };
}

let flushing = false;
/** Uploads whatever is waiting. Safe to call often; does nothing when uploads are off. */
export async function flush(prefs?: TesterPrefs) {
  if (DEMO || flushing || (prefs && !prefs.upload) || !loadPrefsQuiet().upload) return;
  flushing = true;
  try {
    for (const p of readOutbox()) {
      let ok = false;
      try {
        if (p.kind === 'match') {
          const r = p.data as MatchRecord;
          const { ev, sm, ...summary } = r;
          const packed = await gzip64(JSON.stringify({ ev, sm }));
          ok = await put('matches', p.id, { ...summary, ...packed, nEv: ev.length, nSm: sm.length });
        } else if (p.kind === 'feedback') ok = await put('feedback', p.id, p.data as Record<string, unknown>);
        else { const u = await uid(); ok = !!u && (await put('players', u, p.data as Record<string, unknown>, true)); }
      } catch (e) { console.warn('[skyorb] upload failed', e); }
      if (!ok) break;
      writeOutbox(readOutbox().filter((x) => !(x.kind === p.kind && x.id === p.id)));
    }
  } finally { flushing = false; }
}

function loadPrefsQuiet(): TesterPrefs {
  try { return { upload: true, nick: '', tester: '', ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') }; } catch { return { upload: true, nick: '', tester: '' }; }
}

/** Tab closing mid-match: keep what we have so it uploads on the next visit. */
addEventListener('pagehide', () => {
  if (cur) end('closed', [], (Date.now() - Date.parse(cur.started)) / 1000, {});
});
