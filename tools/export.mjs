// 飛球聯盟 playtest export: run on your own computer.
//
//   cd tools && npm install            (once)
//   node export.mjs path/to/service-account.json
//
// Writes to tools/out/:
//   matches.csv        one row per match (summary), appended on each run
//   feedback.csv       one row per feedback form, appended on each run
//   players.csv        all players, rewritten on each run
//   matches/<id>.json  full record of each match, with the event log and samples unpacked
// Only documents newer than the last run are read (tools/out/state.json), so a daily run is cheap.
// Keep the service-account key out of the repository (.gitignore covers *adminsdk*.json and tools/out/).
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const here = dirname(fileURLToPath(import.meta.url));
const keyPath = process.argv[2] || process.env.GOOGLE_APPLICATION_CREDENTIALS;
if (!keyPath) { console.error('Usage: node export.mjs <service-account.json>'); process.exit(1); }
initializeApp({ credential: cert(JSON.parse(readFileSync(keyPath, 'utf8'))) });
const db = getFirestore();

const out = join(here, 'out');
mkdirSync(join(out, 'matches'), { recursive: true });
const statePath = join(out, 'state.json');
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { matches: 0, feedback: 0 };

const csv = (v) => {
  if (v === undefined || v === null) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const iso = (t) => (t instanceof Timestamp ? t.toDate().toISOString() : t ?? '');
function append(file, header, rows) {
  const p = join(out, file);
  if (!existsSync(p)) writeFileSync(p, '﻿' + header.join(',') + '\n'); // BOM so Excel reads 中文
  if (rows.length) appendFileSync(p, rows.map((r) => r.map(csv).join(',')).join('\n') + '\n');
}
async function newer(col, since) {
  const snap = await db.collection(col).where('at', '>', Timestamp.fromMillis(since)).orderBy('at').get();
  return snap.docs;
}

// ---- matches
const M = ['id', 'at', 'uid', 'nick', 'tester', 'v', 'mode', 'result', 'player', 'enemy', 'difficulty', 'ctrl', 'scoreUs', 'scoreThem',
  'seconds', 'goals', 'falls', 'power', 'side', 'skill', 'ult', 'broken', 'expel', 'fpsAvg', 'fpsMin', 'touch', 'screen', 'nEvents', 'nSamples'];
const mDocs = await newer('matches', state.matches);
const mRows = [];
for (const d of mDocs) {
  const r = d.data();
  let detail = {};
  try {
    detail = r.enc === 'gzip-b64' ? JSON.parse(gunzipSync(Buffer.from(r.blob, 'base64')).toString('utf8')) : JSON.parse(r.blob);
  } catch (e) { console.warn('cannot unpack', d.id, e.message); }
  const { blob, ...summary } = r;
  writeFileSync(join(out, 'matches', `${d.id}.json`), JSON.stringify({ ...summary, at: iso(r.at), ...detail }, null, 1));
  const c = r.counts ?? {}, s = r.setup ?? {};
  mRows.push([d.id, iso(r.at), r.uid, r.nick, r.tester, r.v, r.mode, r.result, s.player, s.enemy, s.difficulty, s.mode,
    r.score?.[0], r.score?.[1], r.seconds, c.goals, c.falls, c.power, c.side, c.skill, c.ult, c.broken, c.expel,
    r.fps?.avg, r.fps?.min, r.device?.touch, r.device ? `${r.device.w}x${r.device.h}` : '', r.nEv, r.nSm]);
  state.matches = Math.max(state.matches, r.at.toMillis());
}
append('matches.csv', M, mRows);

// ---- feedback
const F = ['match', 'at', 'uid', 'v', 'mode', 'played', 'stars', 'again', 'tags', 'text'];
const fDocs = await newer('feedback', state.feedback);
append('feedback.csv', F, fDocs.map((d) => {
  const r = d.data();
  state.feedback = Math.max(state.feedback, r.at.toMillis());
  return [d.id, iso(r.at), r.uid, r.v, r.mode, r.played, r.stars, r.again, (r.tags ?? []).join('|'), r.text];
}));

// ---- players (small, rewritten each time)
const pSnap = await db.collection('players').get();
writeFileSync(join(out, 'players.csv'), '﻿' + ['uid', 'nick', 'tester', 'played', 'v', 'touch', 'lastSeen'].join(',') + '\n'
  + pSnap.docs.map((d) => { const r = d.data(); return [d.id, r.nick, r.tester, r.played, r.v, r.device?.touch, iso(r.at)].map(csv).join(','); }).join('\n') + '\n');

writeFileSync(statePath, JSON.stringify(state));
console.log(`matches +${mRows.length}, feedback +${fDocs.length}, players ${pSnap.size} -> ${out}`);
