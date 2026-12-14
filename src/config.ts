/** Shown on the menu footer and stored with every playtest record. */
export const VERSION = '0.7.5';
export const BUILD_DATE = '2026-12-14';

export type FactionId = 'cat' | 'bird' | 'shiba' | 'hamster';

export interface Stats {
  speed: number; // 極速
  accel: number; // 加速
  agility: number; // 機動
  stability: number; // 穩定（抗失衡）
  push: number; // 撞擊力
  energy: number; // 能量（技能回充）
}

export interface Faction {
  id: FactionId;
  name: string;
  short: string;
  color: number; // shield / team colour
  css: string;
  fur: number; // animal body colour
  stats: Stats;
  skillName: string;
  skillDesc: string;
  repairTime: number; // seconds on the repair floor after a fall
  passive: string; // faction trait tied to the attack/defence moves
  passiveDesc: string;
}

export const FACTIONS: Record<FactionId, Faction> = {
  cat: {
    id: 'cat', name: '橘喵族', short: '橘喵', color: 0xff8a2a, css: '#ff8a2a', fur: 0xf29a4a,
    stats: { speed: 5, accel: 4, agility: 4, stability: 8, push: 8, energy: 5 },
    skillName: '胖貓壓頂', skillDesc: '短暫變得超重：不會失衡、撞擊力大增', repairTime: 5,
    passive: '重砲衝撞', passiveDesc: '蓄力更快且不會被撞斷；蓄力衝刺撞到敵機時放出震波，推開周圍敵機。側閃較短',
  },
  bird: {
    id: 'bird', name: '翠鳥族', short: '翠鳥', color: 0x19c37d, css: '#19c37d', fur: 0x2aa9c9,
    stats: { speed: 8, accel: 7, agility: 6, stability: 6, push: 4, energy: 5 },
    skillName: '羽刃擾流', skillDesc: '前方扇形羽刃：命中的敵機 2.5 秒內無法蓄力、衝刺變弱', repairTime: 4,
    passive: '迴旋側閃', passiveDesc: '側閃可連用 2 次，且會保留往前的速度；蓄力射門是「穿針」：更快、導向更強、幾乎不會被撞歪，但撞不穿守門員支撐',
  },
  shiba: {
    id: 'shiba', name: '赤柴族', short: '赤柴', color: 0xe8413a, css: '#e8413a', fur: 0xd9783d,
    stats: { speed: 7, accel: 6, agility: 8, stability: 5, push: 5, energy: 5 },
    skillName: '汪汪咆哮', skillDesc: '震懾附近敵機：打斷蓄力，並讓守門員 1.3 秒內失去禁區支撐', repairTime: 4,
    passive: '二段衝刺', passiveDesc: '衝刺可連用 2 次（每次較短），可以衝刺接衝刺改變路線',
  },
  hamster: {
    id: 'hamster', name: '金鼠族', short: '金鼠', color: 0xf2c230, css: '#f2c230', fur: 0xe9b874,
    stats: { speed: 5, accel: 5, agility: 6, stability: 6, push: 5, energy: 7 },
    skillName: '維修小無人機', skillDesc: '回復自己與附近隊友的平衡值', repairTime: 5,
    passive: '扳手干擾', passiveDesc: '衝刺撞到敵機會打斷它的蓄力並延後它的下一次衝刺；護衛可在禁區停留 7 秒（其他族 5 秒）',
  },
};

export const FACTION_IDS: FactionId[] = ['cat', 'bird', 'shiba', 'hamster'];

export const ARENA = {
  radius: 28,
  height: 16,
  goalX: 22, // goal rings sit at x = ±goalX
  goalY: 6,
  ringR: 2.2,
  ringTube: 0.32,
};

export const DRONE_R = 0.9;
/** ?half=N overrides the menu's half length (seconds), handy for tests. */
export const HALF_OVERRIDE = Number(new URLSearchParams(location.search).get('half')) || 0;
export const HALF_CHOICES = [90, 120];
export const GOLDEN_SECONDS = 60;
export const MAX_BALANCE = 100;

export type Difficulty = 'easy' | 'normal' | 'hard';
export const DIFFICULTY: Record<Difficulty, { label: string; speed: number; aim: number }> = {
  easy: { label: '輕鬆', speed: 0.84, aim: 0.66 },
  normal: { label: '普通', speed: 0.9, aim: 0.8 },
  hard: { label: '困難', speed: 1.0, aim: 1.0 },
};

export type Tactic = 'attack' | 'balanced' | 'defend' | 'press';
export const TACTICS: Tactic[] = ['attack', 'balanced', 'defend', 'press'];
export const TACTIC_LABEL: Record<Tactic, string> = { attack: '全力進攻', balanced: '平衡', defend: '輪換死守', press: '前場夾擊' };

/** Goal crease: the box in front of each ring where guards are braced, for a limited time. */
export const CREASE = { depth: 3.2, radius: ARENA.ringR + 1, regen: 0.8, reenter: 2 };

/** striker = player only flies the striker; team = player can switch between all three. */
export type ControlMode = 'striker' | 'team';

export const ULT_NAME: Record<FactionId, string> = { cat: '九命貓魂', bird: '暴風羽陣', shiba: '赤焰鬥魂', hamster: '滾輪超載' };
export const ULT_DESC: Record<FactionId, string> = {
  cat: '8 秒內不會跌落', bird: '吹飛附近敵機並造成失衡', shiba: '6 秒內撞擊造成的失衡 ×1.5，自己被撞只受一半', hamster: '全隊平衡全滿，維修中的隊友時間減半',
};
export const ULT_USES = 2;
