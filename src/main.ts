import { unlockAudio } from './audio';
import { BUILD_DATE, ULT_DESC, ULT_NAME, ControlMode, DIFFICULTY, Difficulty, FACTION_IDS, FACTIONS, FactionId, HALF_CHOICES, VERSION } from './config';
import { Game, MatchFormat, MatchSetup } from './game';
import { loadSave, writeSave } from './save';
import * as tm from './telemetry';

// Opened inside LINE's built-in browser (e.g. a link shared without the parameter): ask LINE to hand it to the phone's browser.
if (/\bLine\//i.test(navigator.userAgent) && !new URLSearchParams(location.search).has('openExternalBrowser')) {
  const u = new URL(location.href);
  u.searchParams.set('openExternalBrowser', '1');
  location.replace(u.toString());
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const save = loadSave();
const game = new Game($<HTMLCanvasElement>('view'));
const prefs = tm.loadPrefs();

// ---- playtest telemetry: the game reports, telemetry.ts records and uploads
game.onEvent = (e, ...a) => tm.event(e, ...a);
game.onSample = (p) => tm.sample(p);
game.onFrame = (dt) => tm.frame(dt);
const counts = () => ({ ...game.stats, goals: game.stats.goals.length, scout: game.scoutWeights });
tm.player(prefs, save.played);
void tm.flush();
addEventListener('online', () => void tm.flush());

for (const el of document.querySelectorAll('.ver')) el.textContent = `v${VERSION}`;
$('build-date').textContent = BUILD_DATE;
const nick = $<HTMLInputElement>('nick'), upload = $<HTMLInputElement>('upload');
nick.value = prefs.nick; upload.checked = prefs.upload;
const savePrefs = () => {
  prefs.nick = nick.value.trim().slice(0, 20); prefs.upload = upload.checked;
  tm.savePrefs(prefs);
  tm.player(prefs, save.played);
  void tm.flush();
};
nick.addEventListener('change', savePrefs);
upload.addEventListener('change', savePrefs);
$('tester-code').textContent = prefs.tester ? `邀請代碼：${prefs.tester}` : '';

let player: FactionId = save.lastFaction;
let enemy: FactionId | 'random' = 'random';

function factionButton(id: FactionId | 'random', small: boolean, onPick: () => void) {
  const b = document.createElement('button');
  b.className = 'faction';
  if (id === 'random') {
    b.innerHTML = '<b>隨機</b>';
    b.style.setProperty('--c', '#8a8fb5');
  } else {
    const f = FACTIONS[id];
    b.style.setProperty('--c', f.css);
    const s = f.stats;
    b.innerHTML = small
      ? `<b>${f.name}</b>`
      : `<b>${f.name}</b><span class="skill">特性：${f.passive}</span><span class="skill">技能：${f.skillName}</span>
         <span class="skill">大絕：${ULT_NAME[id]}</span>
         <span class="stats">速 ${s.speed}　加 ${s.accel}　機 ${s.agility}<br>穩 ${s.stability}　撞 ${s.push}　能 ${s.energy}</span>`;
  }
  b.addEventListener('click', onPick);
  return b;
}

function renderMenu() {
  const fBox = $('factions'), eBox = $('enemies');
  fBox.innerHTML = ''; eBox.innerHTML = '';
  for (const id of FACTION_IDS) {
    const b = factionButton(id, false, () => { player = id; renderMenu(); });
    b.classList.toggle('picked', id === player);
    fBox.appendChild(b);
  }
  for (const id of ['random', ...FACTION_IDS] as const) {
    const b = factionButton(id, true, () => { enemy = id; renderMenu(); });
    b.classList.toggle('picked', id === enemy);
    if (id === player) b.disabled = true;
    eBox.appendChild(b);
  }
  if (enemy === player) enemy = 'random';
  // full text for the faction being picked (the cards only carry the names)
  const f = FACTIONS[player];
  const info = $('faction-info');
  info.style.setProperty('--c', f.css);
  info.innerHTML = `<p><b>被動「${f.passive}」</b>${f.passiveDesc}</p><p><b>技能「${f.skillName}」</b>${f.skillDesc}</p><p><b>大絕「${ULT_NAME[f.id]}」</b>${ULT_DESC[f.id]}</p>`;
}

const st = save.settings;
const diff = $<HTMLSelectElement>('difficulty');
for (const [k, v] of Object.entries(DIFFICULTY)) diff.add(new Option(v.label, k, false, k === st.difficulty));
const half = $<HTMLSelectElement>('half-len');
for (const h of HALF_CHOICES) half.add(new Option(`${h} 秒`, String(h), false, h === st.half));
const format = $<HTMLSelectElement>('format');
format.value = st.format;
const syncFormat = () => $('half-wrap').classList.toggle('hidden', format.value !== 'time');
format.addEventListener('change', syncFormat);
syncFormat();
const mode = $<HTMLSelectElement>('mode');
mode.value = st.mode;
const assist = $<HTMLInputElement>('assist'), tracking = $<HTMLInputElement>('tracking'), gyro = $<HTMLInputElement>('gyro');
assist.checked = st.assist; tracking.checked = st.tracking; gyro.checked = st.gyro;
if (!game.gyro.available) gyro.disabled = true;

// new players: first 2 matches on easy, tactics button appears after the tutorial (or 3 matches)
if (save.played < 2) { diff.value = 'easy'; $('novice-note').classList.remove('hidden'); }
const syncNovice = () => document.body.classList.toggle('novice', !save.tutorialDone && save.played < 3);
syncNovice();

let lastSetup: MatchSetup | null = null;
let matchId: string | null = null;
function startSolo(format: 'tutorial' | 'practice') {
  startMatch({
    player, enemy: FACTION_IDS.find((f) => f !== player)!, difficulty: format === 'tutorial' ? 'easy' : (diff.value as Difficulty),
    assist: true, mode: 'striker', tracking: true, gyro: gyro.checked, half: 0, format,
  });
}

function startMatch(setup?: MatchSetup) {
  unlockAudio();
  if (tm.active()) tm.end('quit', game.currentScore, game.matchTime, counts());
  if (!setup) {
    const pool = FACTION_IDS.filter((f) => f !== player);
    setup = {
      player,
      enemy: enemy === 'random' ? pool[Math.floor(Math.random() * pool.length)] : enemy,
      difficulty: diff.value as Difficulty,
      assist: assist.checked,
      mode: mode.value as ControlMode,
      tracking: tracking.checked,
      gyro: gyro.checked,
      half: Number(half.value),
      format: format.value as MatchFormat,
    };
    save.settings = { difficulty: setup.difficulty, half: setup.half, mode: setup.mode, assist: setup.assist, tracking: setup.tracking, gyro: setup.gyro, format: setup.format };
  }
  lastSetup = setup;
  if (setup.format !== 'tutorial' && setup.format !== 'practice') save.lastFaction = setup.player;
  writeSave(save);
  for (const id of ['menu', 'end', 'pause']) $(id).classList.add('hidden');
  document.body.classList.add('playing');
  $('end-practice').classList.toggle('hidden', setup.format !== 'practice');
  matchId = tm.begin(setup, prefs);
  game.start(setup);
}

function toMenu() {
  if (tm.active()) { tm.end('quit', game.currentScore, game.matchTime, counts()); void tm.flush(); }
  game.quit();
  document.body.classList.remove('playing');
  for (const id of ['end', 'pause']) $(id).classList.add('hidden');
  $('menu').classList.remove('hidden');
  renderMenu();
  renderRecord();
}

const BADGES: [string, string, (s: typeof save) => boolean][] = [
  ['🎓', '完成新手教學', (s) => s.tutorialDone],
  ['🐾', '四族各贏或打完一場', (s) => FACTION_IDS.every((f) => s.byFaction[f])],
  ['💥', '蓄力射門得分', (s) => s.powerGoal],
  ['🏆', '贏下第一場', (s) => s.wins > 0],
  ['💬', '給過 3 次意見', (s) => s.feedbackCount >= 3],
  ['🎯', '射門練習 10 球', (s) => s.practiceBest >= 10],
];
const earned = () => BADGES.filter(([, , ok]) => ok(save)).map(([i, n]) => `${i} ${n}`);

function renderRecord() {
  const rows = FACTION_IDS.map((f) => {
    const r = save.byFaction[f];
    return `<span style="color:${FACTIONS[f].css}">${FACTIONS[f].short}</span> ${r ? `${r.w} 勝 ${r.d} 和 ${r.l} 敗` : '未出場'}`;
  });
  $('record').innerHTML = `<p>共 ${save.played} 場：${save.wins} 勝 ${save.draws} 和 ${save.losses} 敗，進 ${save.goals} 球${save.practiceBest ? `；射門練習最佳 ${save.practiceBest} 球` : ''}</p><p>${rows.join('　')}</p>`;
  $('badges').innerHTML = BADGES.map(([i, n, ok]) => `<span class="badge ${ok(save) ? 'on' : ''}">${i} ${n}</span>`).join('');
}
renderRecord();

game.onEnd = ({ score, setup }) => {
  const [a, b] = score;
  const before = earned();
  const id = tm.end('done', score, game.matchTime, counts());
  matchId = id;
  void tm.flush();
  const solo = setup.format === 'tutorial' || setup.format === 'practice';
  if (setup.format === 'tutorial') {
    save.tutorialDone = true;
    $('end-title').textContent = '教學完成！';
    $('end-score').textContent = '';
    $('end-record').textContent = '你已學會移動、升降、衝刺、蓄力、側閃與射門。來場快速賽吧！';
  } else if (setup.format === 'practice') {
    save.practiceBest = Math.max(save.practiceBest, a);
    $('end-title').textContent = '練習結束';
    $('end-score').textContent = `進 ${a} 球`;
    $('end-record').textContent = `最佳紀錄：${save.practiceBest} 球`;
  } else {
    const win = a > b, draw = a === b;
    if (win) save.wins++; else if (draw) save.draws++; else save.losses++;
    const rec = (save.byFaction[setup.player] ??= { w: 0, d: 0, l: 0 });
    if (win) rec.w++; else if (draw) rec.d++; else rec.l++;
    save.goals += a;
    save.played++;
    if (game.stats.goals.some((g) => g.team === 0 && g.how.startsWith('power'))) save.powerGoal = true;
    $('end-title').textContent = win ? '勝利！' : draw ? '平手' : '惜敗';
    $('end-score').innerHTML = `<span style="color:${FACTIONS[setup.player].css}">${FACTIONS[setup.player].name}</span> ${a} : ${b} <span style="color:${FACTIONS[setup.enemy].css}">${FACTIONS[setup.enemy].name}</span>`;
    $('end-record').textContent = `生涯戰績：${save.wins} 勝 ${save.draws} 和 ${save.losses} 敗，共進 ${save.goals} 球`;
  }
  writeSave(save);
  tm.player(prefs, save.played);
  syncNovice();
  const fresh = earned().filter((x) => !before.includes(x));
  $('end-badge').textContent = fresh.length ? `獲得徽章：${fresh.join('、')}` : '';
  $('end-badge').classList.toggle('hidden', !fresh.length);
  $('again').textContent = setup.format === 'tutorial' ? '開始快速賽' : '再來一場';
  if (setup.format === 'tutorial') lastSetup = null;
  resetFeedback(!solo && save.played >= 3);
  setTimeout(() => $('end').classList.remove('hidden'), 1200);
};

// ---- post-match feedback (optional, never blocks "play again")
const TAGS = ['操作太難', '看不清楚', 'AI 太強', 'AI 太弱', '不知道怎麼得分', '手機卡頓', '規則看不懂', '其他'];
const AGAIN = ['會', '也許', '不會'];
let fb = { stars: 0, tags: new Set<string>(), again: '' };
function chip(box: HTMLElement, label: string, on: () => boolean, toggle: () => void) {
  const b = document.createElement('button');
  b.className = 'chip'; b.type = 'button'; b.textContent = label;
  const sync = () => { for (const c of box.children) (c as HTMLElement & { sync?: () => void }).sync?.(); };
  (b as HTMLElement & { sync?: () => void }).sync = () => b.classList.toggle('on', on());
  b.addEventListener('click', () => { toggle(); sync(); ($('fb-send') as HTMLButtonElement).disabled = fb.stars === 0; });
  box.appendChild(b);
}
function resetFeedback(askAgain: boolean) {
  fb = { stars: 0, tags: new Set(), again: '' };
  const stars = $('fb-stars'), tags = $('fb-tags'), again = $('fb-again');
  stars.innerHTML = ''; tags.innerHTML = ''; again.innerHTML = '';
  for (let i = 1; i <= 5; i++) chip(stars, '★', () => fb.stars >= i, () => { fb.stars = i; });
  for (const t of TAGS) chip(tags, t, () => fb.tags.has(t), () => { if (!fb.tags.delete(t)) fb.tags.add(t); });
  for (const t of AGAIN) chip(again, t, () => fb.again === t, () => { fb.again = t; });
  $('fb-again-wrap').classList.toggle('hidden', !askAgain);
  $<HTMLTextAreaElement>('fb-text').value = '';
  $<HTMLButtonElement>('fb-send').disabled = true;
  $('fb-open').classList.remove('hidden');
  $('fb-form').classList.add('hidden');
  $('fb-done').classList.add('hidden');
}
$('fb-open').addEventListener('click', () => { $('fb-open').classList.add('hidden'); $('fb-form').classList.remove('hidden'); });
$('fb-send').addEventListener('click', () => {
  if (!matchId || !fb.stars) return;
  tm.feedback(matchId, {
    stars: fb.stars, tags: [...fb.tags], again: fb.again,
    text: $<HTMLTextAreaElement>('fb-text').value.trim().slice(0, 300),
    mode: lastSetup?.format ?? 'quick', played: save.played,
  });
  save.feedbackCount++;
  writeSave(save);
  $('fb-form').classList.add('hidden');
  $('fb-done').classList.remove('hidden');
});

game.onPause = (p) => $('pause').classList.toggle('hidden', !p);

// first launch: the start button runs the 1-minute tutorial first (once per visit; quitting it unlocks normal start)
let tutorialFirst = !save.tutorialDone && save.played === 0;
const syncStart = () => { $('start').textContent = tutorialFirst ? '開始（先玩 1 分鐘教學）' : '開始比賽'; };
syncStart();
$('start').addEventListener('click', () => {
  if (!tutorialFirst) { startMatch(); return; }
  tutorialFirst = false; syncStart();
  startSolo('tutorial');
});

// ---- invite: copies a short pitch + link. ?openExternalBrowser=1 makes LINE open it in the phone's own browser.
const PLAY_URL = location.hostname.endsWith('github.io') ? `${location.origin}${location.pathname}` : 'https://fallcloudlsk.github.io/skyorb-league/';
const INVITE = `【飛球聯盟 SkyOrb League】試玩邀請
可愛動物駕駛球形無人機，3 對 3 在空中穿環射門的足球對戰！手機、電腦瀏覽器打開就能玩。
正在找試玩夥伴，玩完一場後在結算畫面按「給點意見」告訴我們你的感想，就是最大的幫助 🙏
👉 ${PLAY_URL}?openExternalBrowser=1`;
async function copyText(t: string) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* fall back */ }
  const ta = document.createElement('textarea');
  ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}
$('share').addEventListener('click', async () => {
  const b = $('share');
  const ok = await copyText(INVITE);
  b.textContent = ok ? '✓ 已複製！貼到 LINE 或社群就能分享' : '複製失敗，請長按網址列複製連結';
  setTimeout(() => { b.textContent = '📣 邀請朋友試玩（複製說明與連結）'; }, 2500);
});
$('btn-tutorial').addEventListener('click', () => startSolo('tutorial'));
$('btn-practice').addEventListener('click', () => startSolo('practice'));
$('end-practice').addEventListener('click', () => { game.togglePause(); game.endPractice(); $('pause').classList.add('hidden'); });
$('again').addEventListener('click', () => startMatch(lastSetup ?? undefined));
$('end-menu').addEventListener('click', toMenu);
$('to-menu').addEventListener('click', toMenu);
$('resume').addEventListener('click', () => game.togglePause());
$('btn-pause').addEventListener('click', () => game.togglePause());

const touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
document.body.classList.toggle('touch', touch);
renderMenu();

// Fullscreen hides the mobile browser's address bar (Android; iPhone Safari has no fullscreen API).
async function goFullscreen() {
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await (screen.orientation as unknown as { lock?: (o: string) => Promise<void> }).lock?.('landscape');
  } catch { /* refused or unsupported */ }
}
for (const id of ['fullscreen', 'fullscreen2']) {
  const b = $(id);
  if (!document.fullscreenEnabled) b.classList.add('hidden');
  b.addEventListener('click', goFullscreen);
}
