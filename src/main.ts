import { unlockAudio } from './audio';
import { ControlMode, DIFFICULTY, Difficulty, FACTION_IDS, FACTIONS, FactionId, HALF_CHOICES } from './config';
import { Game, MatchFormat, MatchSetup } from './game';
import { loadSave, writeSave } from './save';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const save = loadSave();
const game = new Game($<HTMLCanvasElement>('view'));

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
      : `<b>${f.name}</b><span class="skill">技能：${f.skillName}</span><span class="desc">${f.skillDesc}</span>
         <span class="skill">特性：${f.passive}</span><span class="desc">${f.passiveDesc}</span>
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

let lastSetup: MatchSetup | null = null;
function startMatch(setup?: MatchSetup) {
  unlockAudio();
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
  save.lastFaction = setup.player;
  writeSave(save);
  for (const id of ['menu', 'end', 'pause']) $(id).classList.add('hidden');
  document.body.classList.add('playing');
  game.start(setup);
}

function toMenu() {
  game.quit();
  document.body.classList.remove('playing');
  for (const id of ['end', 'pause']) $(id).classList.add('hidden');
  $('menu').classList.remove('hidden');
  renderMenu();
}

game.onEnd = ({ score, setup }) => {
  const [a, b] = score;
  const win = a > b, draw = a === b;
  if (win) save.wins++; else if (draw) save.draws++; else save.losses++;
  save.goals += a;
  writeSave(save);
  $('end-title').textContent = win ? '勝利！' : draw ? '平手' : '惜敗';
  $('end-score').innerHTML = `<span style="color:${FACTIONS[setup.player].css}">${FACTIONS[setup.player].name}</span> ${a} : ${b} <span style="color:${FACTIONS[setup.enemy].css}">${FACTIONS[setup.enemy].name}</span>`;
  $('end-record').textContent = `生涯戰績：${save.wins} 勝 ${save.draws} 和 ${save.losses} 敗，共進 ${save.goals} 球`;
  setTimeout(() => $('end').classList.remove('hidden'), 1200);
};
game.onPause = (p) => $('pause').classList.toggle('hidden', !p);

$('start').addEventListener('click', () => startMatch());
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
