import * as THREE from 'three';
import { GoalKind, GOAL_KIND_LABEL, GOAL_KINDS, keeperOf, Scout, thinkGuard, thinkStriker, TeamView } from './ai';
import { sfx } from './audio';
import {
  ARENA, ControlMode, CREASE, DIFFICULTY, Difficulty, DRONE_R, FACTIONS, FactionId, GOLDEN_SECONDS, HALF_OVERRIDE, MAX_BALANCE, Tactic, TACTICS, TACTIC_LABEL, ULT_NAME,
} from './config';
import { Control, Drone, emptyControl, integrate } from './drone';
import { ChargeAura, RepairHolo, Trails } from './effects';
import { Gyro } from './gyro';
import { Hud } from './hud';
import { Input } from './input';

export interface MatchSetup {
  player: FactionId; enemy: FactionId; difficulty: Difficulty; assist: boolean;
  mode: ControlMode; tracking: boolean; gyro: boolean; half: number;
  format: MatchFormat;
}
/**
 * time = two timed halves; score = first to 11 (switch at 6, deuce), with 3:00 / 4:30 cut-offs;
 * quick = one 2-minute period (playtest default); tutorial / practice = striker vs one keeper.
 */
export type MatchFormat = 'time' | 'score' | 'quick' | 'tutorial' | 'practice';
export const QUICK_SECONDS = 120, QUICK_GOLDEN = 30;
/** Telemetry event codes, see telemetry.ts. */
export type GameEvent = 'goal' | 'dash' | 'power' | 'side' | 'broken' | 'skill' | 'ult' | 'fall' | 'switch' | 'tactic' | 'foeTactic' | 'pause' | 'expel' | 'clash' | 'period' | 'tut' | 'lowq';
export interface Probe { x: number; y: number; z: number; mx: number; mz: number; up: number; dash: boolean; slot: number; fallen: boolean; bal: number; }

const TUTORIAL = [
  { title: '移動', text: '左手拇指按住螢幕左下任何地方就是搖桿（電腦 WASD），往前飛一段距離' },
  { title: '升降', text: '用升降推桿（電腦 空白鍵 / Shift）上下飛' },
  { title: '衝刺', text: '點一下衝刺鍵（電腦 F 或滑鼠左鍵）' },
  { title: '蓄力衝刺', text: '按住衝刺鍵到發光再放開；手機也可以按住升降推桿往右拉出去蓄力，放開就射' },
  { title: '側閃', text: '搖桿往左或右推，同時點一下衝刺鍵（電腦 A 或 D + F）：橫向閃開，用來騙守門員' },
  { title: '穿環得分', text: '從正面穿過對方的球門環（射門輔助會幫你對準）' },
  { title: '對上守門員', text: '守門員上場了！試試蓄力射門、側閃騙開它，或等它禁區超時' },
];
/** tutorial steps: the goal step and the keeper step */
const TUT_GOAL = 5, TUT_KEEPER = 6;
const GANG_WINDOW = 1.5;
const SCORE_WIN = 11, SCORE_SWITCH = 6, SCORE_T1 = 180, SCORE_T2 = 270;
type State = 'idle' | 'countdown' | 'play' | 'goal' | 'halftime' | 'end' | 'paused';

interface Fx { mesh: THREE.Mesh; life: number; max: number; grow: number; }

const params = new URLSearchParams(location.search);
/** ?demo lets the AI fly the player's drone too (attract mode / automated tests). */
const DEMO = params.has('demo');
/** ?ts=N runs N simulation steps per frame in demo mode (fast automated balance runs). */
const TIME_SCALE = DEMO ? Math.max(1, Math.min(20, Number(params.get('ts')) || 1)) : 1;
const DASH_TAP = 0.18; // a dash press held longer than this starts charging

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.1, 400);
  private input: Input;
  private hud = new Hud();
  private drones: Drone[] = [];
  private teams: [Drone[], Drone[]] = [[], []];
  private shadows = new Map<Drone, THREE.Mesh>();
  private trails = new Trails();
  /** The AI side's memory of how the player scores (kept between matches, fading). */
  private scout = new Scout();
  private auras = new Map<Drone, ChargeAura>();
  private holos = new Map<Drone, RepairHolo>();
  private spawnTmp = new THREE.Vector3();
  private fx: Fx[] = [];
  private state: State = 'idle';
  private resumeState: State = 'play';
  private stateTime = 0;
  private half = 1;
  private clock = 120;
  private halfLen = 120;
  private tracking = true;
  private trackOffset = 0;
  readonly gyro = new Gyro();
  private lastGuard = 1;
  private golden = false;
  // score format
  private elapsed = 0;
  private switched = false;
  private phase: 'normal' | 'target' | 'sudden' = 'normal';
  private target = SCORE_WIN;
  private lastBig = -1;
  private shake = 0;
  private score = [0, 0];
  private controlled!: Drone;
  private camYaw = Math.PI / 2;
  private camPos = new THREE.Vector3(-30, 10, 0);
  private tactic: Tactic = 'balanced';
  private foeTactic: Tactic = 'balanced';
  private foeTacticT = 12;
  private holdT = 0;
  private sideReady = false;
  private dashCancelled = false;
  private creaseMeshes: THREE.Mesh[] = [];
  /** Per-match stats for automated balance runs (window.__skyorb). */
  stats = { goals: [] as { team: number; how: string; t: number }[], falls: [0, 0], power: [0, 0], side: [0, 0], expel: [0, 0], clash: 0, broken: [0, 0], skill: [0, 0], ult: [0, 0], pushed: [0, 0] };
  private switchDelay = -1;
  private setup!: MatchSetup;
  private last = performance.now();
  private t = 0;
  private playerCtl = emptyControl();
  private idleCtl = emptyControl();
  private arenaGroup = new THREE.Group();
  private goalMeshes: THREE.Mesh[] = [];
  onEnd: (result: { score: number[]; setup: MatchSetup }) => void = () => {};
  onPause: (paused: boolean) => void = () => {};
  /** Telemetry hooks: discrete events (t = match seconds) and a 4 Hz probe of the player's drone. */
  onEvent: (e: GameEvent, ...a: (number | string)[]) => void = () => {};
  onSample: (p: Probe) => void = () => {};
  onFrame: (dt: number) => void = () => {};
  private sampleT = 0;
  private lastInp: { mx: number; mz: number; up: number; dash: boolean } = { mx: 0, mz: 0, up: 0, dash: false };
  private tutStep = 0;
  private tutAcc = 0;
  private tutStart = new THREE.Vector3();
  private get solo() { return this.setup.format === 'tutorial' || this.setup.format === 'practice'; }
  /** Match seconds since kickoff (pauses excluded). */
  get matchTime() { return this.t - this.t0; }
  private t0 = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(localStorage.getItem('skyorb-lowq') === '1' ? 1 : Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.input = new Input(canvas);
    this.buildWorld();
    this.scene.add(this.trails.points);
    addEventListener('resize', () => this.resize());
    this.resize();
    requestAnimationFrame(this.frame);
  }

  // ---------------------------------------------------------------- world
  private buildWorld() {
    const s = this.scene;
    s.background = new THREE.Color(0x8fd0ff);
    s.fog = new THREE.Fog(0x8fd0ff, 60, 160);
    s.add(new THREE.HemisphereLight(0xffffff, 0x7f8fd0, 1.6));
    const sun = new THREE.DirectionalLight(0xfff2dd, 1.6);
    sun.position.set(12, 30, 8);
    s.add(sun);
    s.add(this.arenaGroup);

    // floating island under the arena
    const island = new THREE.Mesh(new THREE.ConeGeometry(ARENA.radius + 4, 18, 9), new THREE.MeshToonMaterial({ color: 0x8a6a4f }));
    island.rotation.x = Math.PI;
    island.position.y = -9.3;
    s.add(island);
    const grass = new THREE.Mesh(new THREE.CylinderGeometry(ARENA.radius + 4, ARENA.radius + 4, 0.6, 9), new THREE.MeshToonMaterial({ color: 0x7fd36b }));
    grass.position.y = -0.31;
    s.add(grass);
    // clouds
    const cloudMat = new THREE.MeshToonMaterial({ color: 0xffffff });
    for (let i = 0; i < 14; i++) {
      const g = new THREE.Group();
      for (let j = 0; j < 4; j++) {
        const b = new THREE.Mesh(new THREE.IcosahedronGeometry(2 + Math.random() * 2, 0), cloudMat);
        b.position.set(j * 2.5, Math.random() * 1.5, Math.random() * 2);
        g.add(b);
      }
      const a = (i / 14) * Math.PI * 2;
      const r = 55 + Math.random() * 40;
      g.position.set(Math.cos(a) * r, -10 + Math.random() * 35, Math.sin(a) * r);
      s.add(g);
    }
  }

  private buildArena(colA: number, colB: number) {
    const g = this.arenaGroup;
    g.clear();
    this.goalMeshes = [];
    this.creaseMeshes = [];
    const R = ARENA.radius;
    const floor = new THREE.Mesh(new THREE.CircleGeometry(R, 64), new THREE.MeshToonMaterial({ color: 0xe9e4ff }));
    floor.rotation.x = -Math.PI / 2;
    g.add(floor);
    // team-tinted halves = repair zones
    for (const [col, start] of [[colA, Math.PI / 2], [colB, -Math.PI / 2]] as const) {
      const half = new THREE.Mesh(new THREE.CircleGeometry(R - 0.3, 48, start, Math.PI),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.16 }));
      half.rotation.x = -Math.PI / 2;
      half.position.y = 0.01;
      g.add(half);
    }
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    for (const r of [6, R - 0.15]) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(r - 0.12, r, 64), lineMat);
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.02; g.add(ring);
    }
    const mid = new THREE.Mesh(new THREE.PlaneGeometry(0.24, R * 2), lineMat);
    mid.rotation.x = -Math.PI / 2; mid.position.y = 0.02; g.add(mid);

    const wall = new THREE.Mesh(new THREE.CylinderGeometry(R, R, ARENA.height, 64, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xbfe6ff, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }));
    wall.position.y = ARENA.height / 2;
    g.add(wall);
    const rimMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.12, 6, 96), rimMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = ARENA.height; g.add(rim);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, ARENA.height, 5), rimMat);
      rib.position.set(Math.cos(a) * R, ARENA.height / 2, Math.sin(a) * R);
      g.add(rib);
    }

    // goal rings: team 0 defends -x, team 1 defends +x
    for (const [x, col] of [[-ARENA.goalX, colA], [ARENA.goalX, colB]] as const) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(ARENA.ringR, ARENA.ringTube, 12, 48),
        new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.6 }));
      ring.position.set(x, ARENA.goalY, 0);
      ring.rotation.y = Math.PI / 2;
      g.add(ring);
      this.goalMeshes.push(ring);
      const film = new THREE.Mesh(new THREE.CircleGeometry(ARENA.ringR, 40),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }));
      film.position.copy(ring.position); film.rotation.y = Math.PI / 2; g.add(film);
      // goal crease: guards are braced inside it, but only for a few seconds at a time
      const crease = new THREE.Mesh(new THREE.CylinderGeometry(CREASE.radius, CREASE.radius, CREASE.depth * 2, 36, 1, true),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }));
      crease.rotation.z = Math.PI / 2;
      crease.position.copy(ring.position);
      g.add(crease);
      this.creaseMeshes.push(crease);
      const poleH = ARENA.goalY - ARENA.ringR;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.4, poleH, 8), new THREE.MeshToonMaterial({ color: 0xffffff }));
      pole.position.set(x, poleH / 2, 0);
      g.add(pole);
    }
  }

  private resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 80 : 62;
    this.camera.updateProjectionMatrix();
    this.trails.setViewport(h);
  }

  // ---------------------------------------------------------------- match flow
  start(setup: MatchSetup) {
    this.setup = setup;
    for (const d of this.drones) this.scene.remove(d.group);
    for (const m of this.shadows.values()) this.scene.remove(m);
    this.shadows.clear();
    for (const a of this.auras.values()) this.scene.remove(a.group);
    for (const h of this.holos.values()) this.scene.remove(h.group);
    this.auras.clear(); this.holos.clear();
    this.drones = [];
    this.teams = [[], []];
    const fa = FACTIONS[setup.player], fb = FACTIONS[setup.enemy];
    this.buildArena(fa.color, fb.color);
    const shadowGeo = new THREE.CircleGeometry(DRONE_R * 0.9, 20);
    for (const team of [0, 1] as const) {
      for (let slot = 0; slot < 3; slot++) {
        const d = new Drone(team === 0 ? fa : fb, team, slot === 0 ? 'striker' : 'guard', slot);
        this.drones.push(d);
        this.teams[team].push(d);
        this.scene.add(d.group);
        const sh = new THREE.Mesh(shadowGeo, new THREE.MeshBasicMaterial({ color: 0x1a1640, transparent: true, opacity: 0.3, depthWrite: false }));
        sh.rotation.x = -Math.PI / 2;
        this.scene.add(sh);
        this.shadows.set(d, sh);
        const aura = new ChargeAura(d.faction.color), holo = new RepairHolo(d);
        this.auras.set(d, aura); this.holos.set(d, holo);
        this.scene.add(aura.group, holo.group);
      }
    }
    this.hud.setTeams(this.teams[0], this.teams[1]);
    this.hud.hint('');
    this.score = [0, 0];
    this.half = 1;
    this.golden = false;
    this.elapsed = 0; this.switched = false; this.phase = 'normal'; this.target = SCORE_WIN; this.lastBig = -1; this.shake = 0;
    this.halfLen = setup.format === 'quick' ? HALF_OVERRIDE || QUICK_SECONDS : HALF_OVERRIDE || setup.half;
    this.t0 = this.t; this.sampleT = 0; this.tutStep = 0; this.tutAcc = 0;
    // practice / tutorial: only our striker and their keeper fly; the tutorial adds the keeper at the last step
    for (const d of this.drones) d.benched = this.solo && !(d.team === 0 && d.slot === 0) && !(d.team === 1 && d.slot === 1 && setup.format === 'practice');
    document.body.classList.toggle('solo', this.solo);
    this.clock = this.solo ? 0 : this.halfLen;
    this.tutShown = -1;
    this.tactic = 'balanced';
    this.foeTactic = 'balanced';
    this.scout.learn = this.solo ? 0 : setup.difficulty === 'easy' ? 0.3 : setup.difficulty === 'normal' ? 0.6 : 1;
    this.loadScout();
    this.foeTacticT = 10;
    this.holdT = 0;
    this.stats = { goals: [], falls: [0, 0], power: [0, 0], side: [0, 0], expel: [0, 0], clash: 0, broken: [0, 0], skill: [0, 0], ult: [0, 0], pushed: [0, 0] };
    (window as unknown as { __skyorb: Game }).__skyorb = this;
    this.tracking = setup.tracking;
    this.trackOffset = 0;
    this.lastGuard = 1;
    if (setup.gyro) this.gyro.enable(); else this.gyro.disable();
    document.body.classList.toggle('striker-mode', setup.mode === 'striker');
    for (const d of this.drones) d.ult = 0;
    this.setControlled(this.teams[0][0]);
    this.kickoff(true);
    this.hud.show(true);
  }

  private kickoff(fullRepair: boolean) {
    const spots = [[-10, 6, 0], [-21, 6, 0], [-7, 5, 6]]; // striker, keeper, escort
    for (const d of this.drones) {
      if (fullRepair) d.resetFull();
      else { d.fallen = false; d.vel.set(0, 0, 0); d.body.rotation.set(0, 0, 0); d.invuln = 0; }
      const [x, y, z] = spots[d.slot];
      const s = d.team === 0 ? 1 : -1;
      d.pos.set(x * s, y, z * s);
      d.prevPos.copy(d.pos);
      d.yaw = d.team === 0 ? Math.PI / 2 : -Math.PI / 2;
      this.trails.forget(d);
    }
    this.applyBench();
    this.camYaw = Math.PI / 2;
    this.setState('countdown');
  }

  private setState(s: State) { this.state = s; this.stateTime = 0; }

  private applyBench() {
    for (const d of this.drones) {
      d.group.visible = !d.benched;
      const sh = this.shadows.get(d);
      if (sh) sh.visible = !d.benched;
      if (!d.benched) continue;
      d.fallen = true; d.repair = 1e9; d.vel.set(0, 0, 0);
      d.pos.set(d.pos.x, -50, d.pos.z); d.prevPos.copy(d.pos);
    }
  }

  private setControlled(d: Drone) {
    if (this.controlled) this.controlled.controlled = false;
    this.controlled = d;
    d.controlled = true;
    if (this.setup && this.state !== 'idle') this.onEvent('switch', this.mt(), d.slot);
  }

  private toStriker() {
    const st = this.teams[0][0];
    if (!st.fallen) this.setControlled(st);
  }

  /** Alternates between the two guards (from the striker, returns to the last guard used). */
  private toGuard() {
    const team = this.teams[0];
    const cur = this.controlled.role === 'guard' ? this.controlled.slot : 0;
    const first = cur === 0 ? this.lastGuard : cur === 1 ? 2 : 1;
    for (const slot of [first, first === 1 ? 2 : 1]) {
      const g = team[slot];
      if (!g.fallen && g !== this.controlled) { this.setControlled(g); this.lastGuard = slot; return; }
    }
  }

  /** After the player's drone falls: striker first, then any guard still flying. */
  private autoSwitch() {
    if (!this.controlled.fallen) return;
    const next = this.teams[0].find((d) => !d.fallen);
    if (next) this.setControlled(next);
  }

  togglePause() {
    if (this.state === 'paused') { this.state = this.resumeState; this.onPause(false); }
    else if (this.state !== 'idle' && this.state !== 'end') { this.resumeState = this.state; this.state = 'paused'; this.onPause(true); this.onEvent('pause', this.mt()); }
  }

  quit() { this.setState('idle'); this.hud.show(false); this.hud.bigClear(); document.body.classList.remove('solo'); }

  /** Ends practice from the pause menu (counts as finished, not abandoned). */
  endPractice() { if (this.setup?.format === 'practice' && this.state !== 'idle' && this.state !== 'end') this.finish(); }

  /** Seconds since kickoff, one decimal, for telemetry. */
  private mt() { return Math.round((this.t - this.t0) * 10) / 10; }
  get isLive() { return this.state !== 'idle' && this.state !== 'end'; }
  get currentScore() { return [...this.score]; }

  // ---------------------------------------------------------------- loop
  private frame = (now: number) => {
    requestAnimationFrame(this.frame);
    const raw = (now - this.last) / 1000;
    const dt = Math.min(0.05, raw);
    this.last = now;
    if (this.state === 'play' && raw < 0.5) this.watchFps(raw);
    if (this.state !== 'paused') this.t += dt;
    if (this.state !== 'idle' && this.state !== 'paused') this.onFrame(dt);
    // fixed-ish substeps (<= 1/60 s) so fast drones can't tunnel through each other on slow devices
    const n = Math.ceil((dt * TIME_SCALE) / (1 / 60) - 1e-6);
    for (let i = 0; i < n; i++) this.step((dt * TIME_SCALE) / n);
    this.renderer.render(this.scene, this.camera);
  };

  // Auto low quality: a device that runs a match under ~30 FPS for several seconds drops to 1x resolution
  // (a 2x tablet then draws a quarter of the pixels). Remembered on this device.
  private lowQ = localStorage.getItem('skyorb-lowq') === '1';
  private fpsAvg = 1 / 60;
  private slowT = 0;
  private watchFps(raw: number) {
    if (this.lowQ || DEMO) return;
    this.fpsAvg += (raw - this.fpsAvg) * 0.05;
    this.slowT = this.fpsAvg > 1 / 30 ? this.slowT + raw : 0;
    if (this.slowT > 5 && devicePixelRatio > 1) {
      this.lowQ = true;
      try { localStorage.setItem('skyorb-lowq', '1'); } catch { /* ignore */ }
      this.applyQuality();
      this.hud.toast('畫面有點卡，已自動切換為流暢畫質', 2.5);
      this.onEvent('lowq', this.mt(), Math.round(1 / this.fpsAvg));
    }
  }
  private applyQuality() {
    this.renderer.setPixelRatio(this.lowQ ? 1 : Math.min(devicePixelRatio, 2));
    this.resize();
  }

  private step(dt: number) {
    const inp = this.input.read(dt);
    if (this.state === 'idle') { this.idleCamera(dt); return; }
    this.lastInp = { mx: inp.mx, mz: inp.mz, up: inp.up, dash: inp.dashHeld };
    if (inp.pause) this.togglePause();
    if (this.state === 'paused' || this.state === 'end') { this.updateCamera(dt, inp.camDelta, true); return; }
    this.stateTime += dt;

    if (this.setup.mode === 'team') {
      if (inp.toStriker) this.toStriker();
      if (inp.toGuard) this.toGuard();
    }
    if (inp.track) { this.tracking = !this.tracking; this.trackOffset = 0; this.hud.banner(this.tracking ? '追蹤視角：開' : '追蹤視角：關', '', 0.8); }
    const tBefore = this.tactic;
    if (inp.tactic) this.tactic = TACTICS[(TACTICS.indexOf(this.tactic) + 1) % TACTICS.length];
    if (inp.tacticPick) this.tactic = TACTICS[inp.tacticPick - 1];
    if (this.tactic !== tBefore) this.onEvent('tactic', this.mt(), this.tactic);

    const live = this.state === 'play' || this.state === 'goal';
    if (this.state === 'countdown') {
      const n = 3 - Math.floor(this.stateTime);
      if (n !== this.lastCount && n > 0) { this.hud.banner(String(n), this.golden ? '黃金進球：先得分者獲勝' : '', 0.9); sfx.beep(); }
      this.lastCount = n;
      if (this.stateTime >= 3) { this.setState('play'); this.hud.banner('開始！', '', 0.8); sfx.whistle(); this.lastCount = -1; }
    }

    if (live) {
      this.buildPlayerControl(inp, dt);
      if (this.state === 'play' && !this.solo) this.updateFoeTactic(dt);
      const { aim, speed: enemyMul } = this.foeLevel();
      for (const team of [0, 1] as const) {
        const view: TeamView = {
          mates: this.teams[team], foes: this.teams[1 - team], attackSign: team === 0 ? 1 : -1,
          tactic: team === 0 && !DEMO ? this.tactic : team === 0 ? this.demoTactic : this.foeTactic,
          scout: team === 1 ? this.scout : undefined,
          // the player's own guards always take full care not to push their striker into our ring
          care: team === 0 && (!DEMO || params.has('care0')) ? 1 : undefined,
        };
        for (const d of this.teams[team]) {
          if (d.fallen || (d === this.controlled && !DEMO)) continue;
          if (this.setup.format === 'tutorial' && team === 1 && this.tutStep < TUT_KEEPER) { Object.assign(d.ai, emptyControl()); continue; }
          const a = team === 0 && !DEMO ? 0.85 : aim;
          if (d.role === 'striker') thinkStriker(d, view, a, dt); else thinkGuard(d, view, a, dt);
        }
      }
      for (const d of this.drones) {
        if (d.benched) continue;
        const ctl: Control = this.state === 'goal' ? this.idleCtl : d === this.controlled && !DEMO ? this.playerCtl : d.ai;
        // 蓄力: holding dash (when it is ready) charges a power dash and slows the drone
        if (ctl.hold && !d.fallen && d.canCharge && this.state === 'play') {
          d.charging = true;
          d.charge = Math.min(1, d.charge + dt / d.chargeTime);
        }
        // a charge broken since last step (knocks land in the collision pass, after this loop)
        if (d.chargeBlock > d.seenBlock + 0.1) { this.stats.broken[d.team]++; if (d.controlled) { this.hud.toast('蓄力被打斷', 1.2); this.onEvent('broken', this.mt()); } }
        const wasDash = d.dashStock, wasSide = d.sideStock;
        integrate(d, ctl, dt, d.team === 1 || DEMO ? enemyMul : d === this.controlled ? 1 : 0.92);
        if (d.dashStock < wasDash) {
          if (d.controlled) { sfx.dash(); this.tutOnDash(d.power > 0); this.onEvent(d.power > 0 ? 'power' : 'dash', this.mt(), Math.round(d.powerLevel * 10) / 10); }
          if (d.power > 0) { this.stats.power[d.team]++; this.spawnFx(d.pos, d.faction.color, 2 + d.powerLevel * 2, 0.35); }
        }
        if (d.sideStock < wasSide) { this.stats.side[d.team]++; if (d.controlled) { sfx.dash(); this.tutOnSide(); this.onEvent('side', this.mt()); } this.spawnFx(d.pos, 0xffffff, 1.2, 0.2); }
        if (!ctl.hold || d.fallen || d.dashStock < wasDash) { d.charging = false; d.charge = 0; }
        d.seenBlock = d.chargeBlock;
        if (d.power > 0 && d.role === 'striker') this.guidePowerShot(d, dt);
        this.trails.track(d);
        if (!d.fallen && ctl.skill && this.state === 'play') this.useSkill(d, ctl);
        if (!d.fallen && ctl.ult && this.state === 'play') this.useUlt(d);
        if (!d.fallen && this.state === 'play') d.ult = Math.min(100, d.ult + dt * 0.8);
        // striker dashing at the enemy ring gets super armour (射門衝刺)
        const gx = d.team === 0 ? ARENA.goalX : -ARENA.goalX;
        const toRing = (gx - d.pos.x) * (d.team === 0 ? 1 : -1);
        d.shooting = d.role === 'striker' && d.dashTime > 0 && toRing > 0 && toRing < 12;
      }
      this.updateCrease(dt);
      this.updateDrafting();
      for (let it = 0; it < 2; it++) this.collideDrones();
      for (const d of this.drones) { if (d.benched) continue; this.collideArena(d); this.collideGoals(d); }
      for (const d of this.drones) {
        if (!d.fallen && d.balance >= MAX_BALANCE) this.fall(d);
        else if (d.fallen && d.repair <= 0 && !d.benched) this.respawn(d);
      }
      if (this.state === 'play') this.checkGoals();
      if (this.state === 'play' && this.setup.format === 'tutorial') this.tickTutorial(dt);
      if (this.state === 'play' && this.setup.format === 'practice') this.clock += dt;
      else if (this.state === 'play' && this.setup.format !== 'tutorial') {
        if (this.setup.format === 'score') this.tickScoreFormat(dt);
        else {
          this.clock -= dt;
          if (this.clock <= 0) this.endPeriod();
        }
      }
      if (this.state === 'play') this.bigCountdown();
      this.sampleT += dt;
      if (this.sampleT >= 0.25) {
        this.sampleT -= 0.25;
        const c = this.controlled, i = this.lastInp;
        this.onSample({ x: c.pos.x, y: c.pos.y, z: c.pos.z, mx: i.mx, mz: i.mz, up: i.up, dash: i.dash, slot: c.slot, fallen: c.fallen, bal: c.balance });
      }
    }

    if (this.state === 'goal' && this.stateTime > 2.6) this.afterGoal();
    if (this.state === 'halftime' && this.stateTime > 3) this.kickoff(true);

    if (this.switchDelay >= 0) {
      this.switchDelay -= dt;
      if (this.switchDelay < 0) this.autoSwitch();
    }

    this.updateFx(dt);
    this.trails.update(dt);
    for (const d of this.drones) {
      d.syncVisual(dt, this.t);
      this.auras.get(d)!.update(d, dt);
      // repair: after the tumble, the wreck fades out and a scan-line hologram rebuilds at the respawn point
      const down = d.fallen && !d.benched ? d.faction.repairTime - d.repair : -1;
      const holo = down > 0.8;
      if (!d.benched) d.group.visible = !holo;
      this.holos.get(d)!.update(this.spawnPoint(d, this.spawnTmp), holo, THREE.MathUtils.clamp(1 - d.repair / d.faction.repairTime, 0, 1), this.t);
      const sh = this.shadows.get(d)!;
      sh.visible = !d.benched && !holo;
      sh.position.set(d.pos.x, 0.03, d.pos.z);
      const h = Math.max(0, d.pos.y);
      (sh.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.clamp(0.45 - h * 0.025, 0.08, 0.45);
      sh.scale.setScalar(1 + h * 0.03);
    }
    for (const g of this.goalMeshes) g.rotation.x += dt * 0.6;
    this.updateCamera(dt, inp.camDelta, inp.camInputRecent, inp);
    this.hud.update(dt, {
      score: this.score, clock: this.remaining(), phase: this.phaseLabel(),
      sideReady: this.sideReady, holding: this.holdT > DASH_TAP,
      controlled: this.controlled, tactic: this.tactic, foeTactic: this.foeTactic, drones: this.drones, tracking: this.tracking,
      chargeHint: this.controlled.charging ? this.controlled.charge : 0,
    });
    this.hud.creaseMeters(this.camera, this.teams[0], this.teams[1]);
    this.tintCreases();
    this.hud.markers(this.camera, this.teams[0][0], this.teams[1][0]);
  }
  private lastCount = -1;

  private buildPlayerControl(inp: ReturnType<Input['read']>, dt: number) {
    const c = this.playerCtl;
    c.dashDir = null; c.dash = false; c.side = false; c.hold = false; c.dashPower = 0;
    const d = this.controlled;
    // dash fires on release: a tap dashes (or sidesteps with the stick sideways), a hold charges
    if (inp.dashCancel) this.dashCancelled = true;
    const held = inp.dashHeld && !this.dashCancelled;
    if (held) this.holdT += dt;
    const released = inp.dashUp && !this.dashCancelled; // catches taps shorter than a frame too
    if (!inp.dashHeld) this.dashCancelled = false;
    const holdT = this.holdT;
    if (!held) this.holdT = 0;
    if (d.fallen) { c.dir.set(0, 0, 0); c.skill = false; c.ult = false; return; }
    const f = new THREE.Vector3(Math.sin(this.camYaw), 0, Math.cos(this.camYaw));
    const r = new THREE.Vector3(-Math.cos(this.camYaw), 0, Math.sin(this.camYaw));
    c.dir.copy(f).multiplyScalar(inp.mz).addScaledVector(r, inp.mx);
    c.up = inp.up;
    c.holdAlt = inp.up === 0;
    c.skill = inp.skill;
    c.ult = inp.ult;
    c.hold = held && holdT > DASH_TAP;
    const sideways = Math.abs(inp.mx) > 0.5 && Math.abs(inp.mx) > Math.abs(inp.mz) * 1.2;
    this.sideReady = sideways && d.canSide && !(held && holdT > DASH_TAP);
    if (released) {
      if (d.charging && d.charge > 0.15) { c.dash = true; c.dashPower = d.charge; }
      else if (sideways && d.canSide) c.side = true;
      else c.dash = true;
    }
    const s = d.team === 0 ? 1 : -1;
    const gx = ARENA.goalX * s;
    const toRing = (gx - d.pos.x) * s;
    // shot assist: heading at the enemy ring from the front, ease onto the ring's axis
    if (this.setup.assist && d.role === 'striker' && toRing > 1 && toRing < 12 && c.dir.x * s > 0.3 && d.sinceSide > 0.5) {
      const pull = 1 - toRing / 14;
      c.dir.z += THREE.MathUtils.clamp(-d.pos.z * 0.5 - d.vel.z * 0.12, -1, 1) * pull;
      if (c.dir.lengthSq() > 1) c.dir.normalize();
    }
    if (c.side) c.dir.copy(r).multiplyScalar(Math.sign(inp.mx)); // pure sideways hop
    // homing dash: striker near the ring shoots at its centre; otherwise lock onto the tracked target
    if (c.dash && d.canDash) {
      let target: THREE.Vector3 | null = null;
      const range = c.dashPower > 0 ? 14 : 12;
      if (d.role === 'striker' && toRing > 1 && toRing < range) target = new THREE.Vector3(gx, ARENA.goalY, 0);
      else if (d.role === 'guard') {
        const foe = this.trackTarget(d);
        if (foe && foe.distanceTo(d.pos) < (c.dashPower > 0 ? 13 : 10)) target = foe;
      }
      if (target) {
        const to = target.clone().sub(d.pos);
        const hint = c.dir.lengthSq() > 0.01 ? c.dir.clone().normalize() : d.facing();
        const flat = to.clone().setY(0).normalize();
        if (flat.dot(hint) > 0.45) c.dashDir = to.normalize(); // within ~60 degrees of where you steer
      }
    }
    // altitude assist: line the striker up with the enemy ring when attacking it
    if (this.setup.assist && c.holdAlt && d.role === 'striker') {
      const toGoal = ARENA.goalX - d.pos.x;
      if (toGoal > 0 && toGoal < 14) {
        c.holdAlt = false;
        c.up = THREE.MathUtils.clamp((ARENA.goalY - d.pos.y) * 0.9 - d.vel.y * 0.2, -1, 1);
      }
    }
  }

  /** A charged striker shot keeps curving toward the ring centre while it lasts. */
  private guidePowerShot(d: Drone, dt: number) {
    const s = d.team === 0 ? 1 : -1;
    const gx = ARENA.goalX * s;
    const toRing = (gx - d.pos.x) * s;
    if (toRing < 0.3 || toRing > 15 || d.vel.x * s < 2 || d.powerLevel < 0.5) return;
    const to = new THREE.Vector3(gx, ARENA.goalY, 0).sub(d.pos).normalize();
    const sp = d.vel.length();
    d.vel.lerp(to.multiplyScalar(sp), 1 - Math.exp(-dt * 2.5 * d.powerLevel * (d.faction.id === 'bird' ? 1.6 : 1)));
  }

  /** Crease rule: guards are braced inside their crease, but get shut out once their time runs dry. */
  private updateCrease(dt: number) {
    for (const d of this.drones) {
      const own = d.team === 0 ? -ARENA.goalX : ARENA.goalX;
      const out = d.team === 0 ? 1 : -1;
      const dx = (d.pos.x - own) * out; // >0 = field side of the ring
      const inZone = d.role === 'guard' && !d.fallen && Math.abs(dx) < CREASE.depth && Math.hypot(d.pos.y - ARENA.goalY, d.pos.z) < CREASE.radius;
      if (inZone && !d.creaseLock) {
        d.creaseFuel -= dt;
        if (d.creaseFuel <= 0) {
          d.creaseFuel = 0; d.creaseLock = true;
          this.stats.expel[d.team]++;
          this.onEvent('expel', this.mt(), d.team, d.slot);
          if (d.team === 0) this.hud.banner('禁區超時', `${d.name} 被球門力場推出`, 1.1);
          this.spawnFx(d.pos, 0xff4d4d, 2.5, 0.4);
        }
      } else if (!inZone) d.creaseFuel = Math.min(d.creaseMax, d.creaseFuel + CREASE.regen * dt);
      if (d.creaseLock && d.creaseFuel >= CREASE.reenter) d.creaseLock = false;
      if (d.creaseLock && inZone) {
        // the ring's field pushes a timed-out guard back out of the crease
        const side = dx >= 0 ? 1 : -1;
        d.pos.x = own + out * side * CREASE.depth;
        if (d.vel.x * out * side < 0) d.vel.x = -d.vel.x * 0.5;
        d.vel.x += out * side * 2;
      }
      d.braced = inZone && !d.creaseLock && d.shaken <= 0;
    }
  }

  /** 尾流: flying close behind a fast teammate gives a small speed boost (lead a charge, striker follows). */
  private updateDrafting() {
    for (const d of this.drones) {
      if (d.fallen) continue;
      for (const m of this.teams[d.team]) {
        if (m === d || m.fallen) continue;
        const sp = Math.hypot(m.vel.x, m.vel.z);
        if (sp < 5) continue;
        const rx = d.pos.x - m.pos.x, rz = d.pos.z - m.pos.z;
        const along = (rx * m.vel.x + rz * m.vel.z) / sp; // negative = behind the mate
        const across = Math.abs(rx * m.vel.z - rz * m.vel.x) / sp;
        if (along < -1 && along > -5 && across < 1.4 && Math.abs(d.pos.y - m.pos.y) < 1.5) d.boost = Math.max(d.boost, 0.15);
      }
    }
  }

  private tintCreases() {
    for (const [i, mesh] of this.creaseMeshes.entries()) {
      const team = this.teams[i];
      const keeper = team.find((g) => g.braced);
      const m = mesh.material as THREE.MeshBasicMaterial;
      const low = keeper ? 1 - keeper.creaseFuel / keeper.creaseMax : 0;
      m.color.set(team[0].faction.color).lerp(new THREE.Color(0xff3030), keeper ? low : 0);
      m.opacity = keeper ? 0.08 + low * 0.12 : 0.05;
    }
  }

  private demoTactic: Tactic = 'balanced';
  private demoTacticT = 10;

  /** The AI side changes its plan with the score and the clock, and the HUD shows which. */
  private updateFoeTactic(dt: number) {
    this.foeTacticT -= dt;
    if (this.foeTacticT <= 0) {
      this.foeTacticT = 12 + Math.random() * 8;
      const next = this.pickTactic(this.score[1] - this.score[0]);
      if (next !== this.foeTactic) {
        this.foeTactic = next;
        this.onEvent('foeTactic', this.mt(), next);
        if (!DEMO) this.hud.toast(`敵方戰術：${TACTIC_LABEL[next]}`);
      }
    }
    if (DEMO) {
      this.demoTacticT -= dt;
      if (this.demoTacticT <= 0) { this.demoTacticT = 12 + Math.random() * 8; this.demoTactic = this.pickTactic(this.score[0] - this.score[1]); }
    }
  }

  /**
   * Enemy skill for this moment. Easy and normal catch up a little while the player is well ahead,
   * so a new player's 7:0 becomes a closer game without the AI ever getting harder than the next level.
   */
  private foeLevel() {
    const base = DIFFICULTY[this.setup.difficulty];
    const lead = this.solo ? 0 : this.score[0] - this.score[1];
    if (this.setup.difficulty === 'hard' || lead < 2) return base;
    const easy = this.setup.difficulty === 'easy';
    const n = lead - 1;
    return {
      ...base,
      speed: base.speed + Math.min(easy ? 0.08 : 0.05, (easy ? 0.025 : 0.015) * n),
      aim: base.aim + Math.min(easy ? 0.12 : 0.08, (easy ? 0.04 : 0.025) * n),
    };
  }

  private pickTactic(lead: number): Tactic {
    if (this.setup.difficulty === 'easy') return 'balanced';
    const late = this.setup.format === 'score' ? this.phase !== 'normal' || this.elapsed > 140 : this.golden || ((this.half === 2 || this.setup.format === 'quick') && this.clock < 45);
    // all-out plans only make sense when chasing the game late; otherwise mostly hold shape
    const w: Record<Tactic, number> = { balanced: 3, attack: 0.6, press: 0.3, defend: 1 };
    if (lead >= 2 || (lead >= 1 && late)) { w.defend = 3; w.attack = 0.2; w.press = 0.1; }
    if (lead <= -1 && late) { w.attack = 3; w.press = 2; w.defend = 0; }
    else if (lead <= -2) { w.attack = 1.5; w.press = 0.6; }
    // learned: conceding into an empty goal or by waiting out the keeper calls for two at the back
    const sc = this.scout;
    w.defend += 2 * sc.get('open') + 1.5 * sc.get('wait');
    w.attack *= 1 - 0.7 * sc.get('open');
    w.press *= 1 - 0.8 * sc.get('open');
    // straight fly-ins: a second guard at the back, or one guard hunting their striker before it lines up
    w.defend += 1.2 * sc.get('direct');
    w.press += 0.8 * sc.get('direct') * (1 - sc.get('open'));
    w.attack *= 1 - 0.5 * sc.get('direct');
    let r = Math.random() * TACTICS.reduce((a, t) => a + w[t], 0);
    for (const t of TACTICS) { r -= w[t]; if (r <= 0) return t; }
    return 'balanced';
  }

  private useUlt(d: Drone) {
    if (d.ult < 100) return;
    d.ult = 0;
    this.stats.ult[d.team]++;
    if (d.controlled || d.team === 1) this.onEvent('ult', this.mt(), d.team, d.controlled ? 1 : 0);
    const col = d.faction.color;
    if (d.team === 0) sfx.goal();
    if (d.controlled) this.hud.banner(ULT_NAME[d.faction.id], '', 1.2);
    const id = d.faction.id;
    if (id === 'cat') {
      d.ultTime = 8; d.balance = Math.min(d.balance, 50);
      this.spawnFx(d.pos, col, 4, 0.7);
    } else if (id === 'bird') {
      for (const f of this.teams[1 - d.team]) {
        if (f.fallen) continue;
        const n = f.pos.clone().sub(d.pos);
        const dist = n.length();
        if (dist < 10 && dist > 0.01) { f.vel.addScaledVector(n.normalize(), 16); f.addImbalance(25); }
      }
      this.spawnFx(d.pos, col, 10, 0.7);
    } else if (id === 'shiba') {
      d.ultTime = 6; // 赤焰鬥魂: hits land 1.8x harder, knocks taken 0.3x
      this.spawnFx(d.pos, col, 4, 0.6);
    } else {
      for (const m of this.teams[d.team]) {
        if (m.fallen) m.repair /= 2; else m.balance = 0;
      }
      this.spawnFx(d.pos, col, 14, 0.8);
    }
  }

  private useSkill(d: Drone, c: Control) {
    if (d.skillCd > 0) return;
    d.skillCd = d.skillCooldown;
    if (!d.controlled) d.aiSkillWait = d.skillCooldown * 2.2 + Math.random() * 4;
    this.stats.skill[d.team]++;
    if (d.controlled) this.onEvent('skill', this.mt());
    if (d.controlled || d.team === 0) sfx.skill();
    const id = d.faction.id;
    const col = d.faction.color;
    if (id === 'cat') {
      d.heavy = 2;
      this.spawnFx(d.pos, col, 2.5, 0.4);
    } else if (id === 'shiba') {
      // 汪汪咆哮: nearby foes lose their charge and their crease brace for a moment
      for (const f of this.teams[1 - d.team]) {
        if (f.fallen || f.pos.distanceTo(d.pos) > 5.5) continue;
        f.charge = 0; f.charging = false; f.chargeBlock = 1.5; f.shaken = 1.3; f.addImbalance(10);
      }
      this.spawnFx(d.pos, col, 5.5, 0.45);
    } else if (id === 'bird') {
      // 羽刃擾流: a fan of feathers ahead jams enemy dashes (no charging, weak dashes)
      const fwd = c.dir.lengthSq() > 0.01 ? c.dir.clone().setY(0).normalize() : d.facing();
      for (const f of this.teams[1 - d.team]) {
        if (f.fallen) continue;
        const to = f.pos.clone().sub(d.pos);
        const dist = to.length();
        if (dist < 3 || (dist < 9 && to.setY(0).normalize().dot(fwd) > 0.35)) {
          f.jammed = 2.5; f.charge = 0; f.charging = false; f.addImbalance(8);
          this.spawnFx(f.pos, col, 1.5, 0.3);
        }
      }
      this.spawnFx(d.pos.clone().addScaledVector(fwd, 3), col, 5, 0.4);
    } else {
      for (const m of this.teams[d.team]) {
        if (m.pos.distanceTo(d.pos) > 9) continue;
        if (m.fallen) m.repair -= 1.5;
        else m.balance = Math.max(0, m.balance - 45);
      }
      this.spawnFx(d.pos, col, 9, 0.6);
    }
  }

  private shockwave(src: Drone, hit: Drone) {
    for (const f of this.teams[1 - src.team]) {
      if (f.fallen || f === hit) continue;
      const n = f.pos.clone().sub(src.pos);
      const dist = n.length();
      if (dist < 4.5 && dist > 0.01) { f.vel.addScaledVector(n.normalize(), 8); f.addImbalance(10); }
    }
    this.spawnFx(src.pos, src.faction.color, 4.5, 0.35);
  }

  private fall(d: Drone) {
    d.fallen = true;
    this.stats.falls[d.team]++;
    this.onEvent('fall', this.mt(), d.team, d.slot, d.controlled ? 1 : 0, Math.round(d.pos.x), Math.round(d.pos.z));
    d.repair = d.faction.repairTime;
    d.vel.y = 3;
    d.tumble.set((Math.random() - 0.5) * 14, 0, (Math.random() - 0.5) * 14);
    sfx.fall();
    this.spawnFx(d.pos, 0xffffff, 2.2, 0.4);
    if (d.controlled && this.setup.mode === 'team') this.switchDelay = 0.6;
  }

  private loadScout() {
    try {
      const w = JSON.parse(localStorage.getItem('skyorb-scout-v1') ?? '{}');
      for (const g of GOAL_KINDS) this.scout.w[g] = Math.min(1, Math.max(0, Number(w[g]) || 0));
    } catch { /* fresh */ }
    this.scout.carryOver();
  }

  private saveScout() {
    try { localStorage.setItem('skyorb-scout-v1', JSON.stringify(this.scout.w)); } catch { /* ignore */ }
  }

  /** Snapshot for telemetry and the end screen. */
  get scoutWeights() { return { ...this.scout.w }; }

  private spawnPoint(d: Drone, out: THREE.Vector3) {
    const s = d.team === 0 ? -1 : 1;
    return out.set(s * (ARENA.goalX - 5), ARENA.goalY, (d.slot - 1) * 3);
  }

  private respawn(d: Drone) {
    d.resetFull();
    this.spawnPoint(d, d.pos);
    this.trails.forget(d);
    d.prevPos.copy(d.pos);
    d.invuln = 1.5;
    if (d.team === 0) sfx.respawn();
  }

  private checkGoals() {
    for (const team of [0, 1] as const) {
      const d = this.teams[team][0];
      if (d.fallen) continue;
      const s = team === 0 ? 1 : -1;
      const gx = ARENA.goalX * s;
      if ((d.prevPos.x - gx) * s < 0 && (d.pos.x - gx) * s >= 0 && Math.hypot(d.pos.y - ARENA.goalY, d.pos.z) < ARENA.ringR) {
        this.score[team]++;
        if (this.setup.format === 'tutorial') {
          if (team === 0 && this.tutStep >= TUT_GOAL) { this.setState('goal'); sfx.goal(); this.hud.banner('GOAL!', '', 1.6); this.tutPending = true; }
          else { this.score[team]--; }
          if (team === 0 && this.tutStep >= TUT_GOAL) { this.onEvent('goal', this.mt(), team, 'tut'); return; }
          continue;
        }
        const how = d.power > 0 ? 'power' : d.sinceSide < 1.2 ? 'feint' : d.dashTime > 0 ? 'dash' : 'fly';
        const keeper = keeperOf(this.teams[1 - team], gx);
        // 烏龍球: an enemy guard knocked the striker in from behind in the last moment
        const kb = d.knockedBy;
        const pushed = !!kb && kb.team !== team && kb.role === 'guard' && this.t - d.knockedT < 0.7 && d.knockedX * s > 0.5;
        if (pushed) this.stats.pushed[team]++;
        const defT = team === 0 ? this.foeTactic : this.demoTactic;
        this.stats.goals.push({ team, how: how + (keeper ? (keeper.braced ? '+keeper' : keeper.creaseLock ? '+locked' : '+guard') : '+open') + '/' + defT + '/down' + this.teams[1 - team].filter((x) => x.fallen && x.role === 'guard').length, t: Math.round(this.t) });
        this.onEvent('goal', this.mt(), team, how + (keeper ? (keeper.braced ? '+keeper' : '+guard') : '+open') + (pushed ? '+pushed' : ''), d.controlled ? 1 : 0);
        if (team === 0) {
          const kind: GoalKind = !keeper ? 'open' : how === 'power' ? 'power' : how === 'feint' ? 'feint' : keeper.creaseLock || keeper.creaseFuel < 0.3 ? 'wait' : 'direct';
          if (this.scout.saw(kind)) setTimeout(() => this.hud.toast(`敵方開始提防你的「${GOAL_KIND_LABEL[kind]}」`, 3), 2600);
          this.saveScout();
        }
        for (const m of this.teams[1 - team]) m.ult = Math.min(100, m.ult + 12); // the side that conceded gets a little back
        this.setState('goal');
        sfx.goal();
        this.spawnFx(new THREE.Vector3(gx, ARENA.goalY, 0), d.faction.color, 6, 0.8);
        const label = how === 'power' ? '蓄力射門！' : how === 'feint' ? '假動作破門！' : `${d.faction.name} 得分`;
        this.hud.banner('GOAL!', how === 'power' || how === 'feint' ? `${d.faction.short} ${label}` : label, 2.4);
        return;
      }
    }
  }

  private tutShow() {
    const s = TUTORIAL[this.tutStep];
    this.hud.banner(`教學 ${this.tutStep + 1}/${TUTORIAL.length}：${s.title}`, s.text, 3.2);
    this.hud.hint(`${this.tutStep + 1}/${TUTORIAL.length} ${s.title}：${s.text}`);
    this.onEvent('tut', this.mt(), this.tutStep);
  }

  /** Each step watches for the move it teaches, then moves on. The goal steps are passed by checkGoals(). */
  private tickTutorial(dt: number) {
    const me = this.teams[0][0];
    if (this.tutShown !== this.tutStep) { this.tutShown = this.tutStep; this.tutStart.copy(me.pos); this.tutShow(); }
    let done = false;
    if (this.tutStep === 0) done = me.pos.distanceTo(this.tutStart) > 8;
    else if (this.tutStep === 1) { this.tutAcc += Math.abs(me.vel.y) * dt; done = this.tutAcc > 4; }
    if (done) this.tutNext();
  }

  private tutShown = -1;
  private tutNext() {
    sfx.respawn();
    this.tutStep++; this.tutAcc = 0;
    if (this.tutStep >= TUTORIAL.length) {
      this.hud.hint('');
      this.hud.banner('教學完成！', '可以開始快速賽了', 2.5);
      this.finish();
      return;
    }
    if (this.tutStep === TUT_KEEPER) {
      const k = this.teams[1][1];
      k.benched = false; k.resetFull();
      k.group.visible = true; this.shadows.get(k)!.visible = true;
      k.pos.set(ARENA.goalX - 1.2, ARENA.goalY, 0); k.prevPos.copy(k.pos); k.vel.set(0, 0, 0);
    }
  }

  /** Tutorial steps 3-5 react to the player's dashes and sidesteps. */
  private tutOnDash(power: boolean) {
    if (this.setup.format !== 'tutorial' || this.state !== 'play') return;
    if (this.tutStep === 2 || (this.tutStep === 3 && power)) this.tutNext();
  }
  private tutOnSide() {
    if (this.setup.format === 'tutorial' && this.state === 'play' && this.tutStep === 4) this.tutNext();
  }

  /** Seconds left in the current timed stage (-1 = none). */
  private tutPending = false;
  private remaining(): number {
    if (this.solo) return -1;
    if (this.setup.format === 'time' || this.setup.format === 'quick') return this.clock;
    if (this.phase === 'normal') return SCORE_T1 - this.elapsed;
    if (this.phase === 'target') return SCORE_T2 - this.elapsed;
    return -1;
  }

  private phaseLabel(): string {
    if (this.setup.format === 'tutorial') return '新手教學';
    if (this.setup.format === 'practice') return `射門練習 · ${Math.floor(this.clock / 60)}:${String(Math.floor(this.clock % 60)).padStart(2, '0')}`;
    if (this.setup.format === 'quick') return this.golden ? '黃金進球' : '快速賽';
    if (this.setup.format === 'time') return this.golden ? '黃金進球' : this.half === 1 ? '上半場' : '下半場';
    if (this.phase === 'normal') return `${this.half === 1 ? '上' : '下'}半場 · ${SCORE_WIN} 分制`;
    if (this.phase === 'target') return `先到 ${this.target} 分`;
    return '決勝球';
  }

  /** A timed stage just ran out: a countdown on screen finishes on "0" and clears. Returns whether it was showing. */
  private stageEnd(): boolean {
    const showing = this.lastBig >= 1;
    if (showing) this.hud.bigZero();
    this.lastBig = -1;
    return showing;
  }

  /** Last 10 seconds of every timed stage: big numbers, sparks, and from 5 a growing screen shake. */
  private bigCountdown() {
    const rem = this.remaining();
    if (rem < 0 || rem > 10) { this.lastBig = -1; return; }
    const n = Math.ceil(rem);
    if (n === this.lastBig || n < 1) return;
    this.lastBig = n;
    this.hud.bigCount(n);
    sfx.beep();
    if (n <= 5) this.shake = Math.max(this.shake, 0.12 + (5 - n) * 0.1);
  }

  private tickScoreFormat(dt: number) {
    this.elapsed += dt;
    if (this.phase === 'normal' && this.elapsed >= SCORE_T1) {
      // 3:00: the leader's score + 2 becomes the target, deuce no longer applies
      this.phase = 'target';
      // leader + 2, but never past the normal winning score (11); with someone already on 11+, the next goal ahead wins
      const lead = Math.max(this.score[0], this.score[1]);
      this.target = Math.max(Math.min(SCORE_WIN, lead + 2), lead + 1);
      sfx.whistle();
      const z = this.stageEnd();
      this.hud.bigWord('延長賽', `先到 ${this.target} 分獲勝（取消 Deuce）`, z ? 0.75 : 0);
    } else if (this.phase === 'target' && this.elapsed >= SCORE_T2) {
      sfx.whistle();
      const z = this.stageEnd();
      if (this.score[0] !== this.score[1]) { this.hud.banner('時間到！', '', 1.5); this.finish(); return; }
      this.phase = 'sudden';
      this.hud.bigWord('決勝球', '同分！再得 1 分者獲勝', z ? 0.75 : 0);
    }
  }

  private scoreWinner(): number | null {
    for (const t of [0, 1]) {
      const me = this.score[t], them = this.score[1 - t];
      if (this.phase === 'sudden' && me > them) return t;
      if (this.phase === 'target' && me >= this.target) return t;
      if (this.phase === 'normal' && me >= SCORE_WIN && me - them >= 2) return t;
    }
    return null;
  }

  private afterGoal() {
    if (this.setup.format === 'tutorial') { if (this.tutPending) { this.tutPending = false; this.kickoff(false); this.tutNext(); } return; }
    if (this.setup.format === 'practice') { this.kickoff(false); return; }
    if (this.setup.format === 'time' || this.setup.format === 'quick') {
      if (this.golden) this.finish(); else this.kickoff(false);
      return;
    }
    if (this.scoreWinner() !== null) { this.finish(); return; }
    if (!this.switched && Math.max(this.score[0], this.score[1]) >= SCORE_SWITCH) {
      this.switched = true;
      this.half = 2;
      this.setState('halftime');
      this.hud.banner('交換半場', `先到 ${SCORE_SWITCH} 分，全隊無人機完全修復`, 3);
      for (const d of this.drones) d.resetFull();
      return;
    }
    if (this.phase === 'normal' && this.score[0] >= SCORE_WIN - 1 && this.score[1] >= SCORE_WIN - 1) this.hud.toast('Deuce！領先 2 分才獲勝', 2.5);
    this.kickoff(false);
  }

  private endPeriod() {
    sfx.whistle();
    const z = this.stageEnd();
    if (this.golden) { this.finish(); return; }
    this.onEvent('period', this.mt(), this.half);
    if (this.half === 1 && this.setup.format !== 'quick') {
      this.half = 2;
      this.clock = this.halfLen;
      this.setState('halftime');
      this.hud.banner('上半場結束', '全隊無人機完全修復', 3);
      for (const d of this.drones) d.resetFull();
      return;
    }
    if (this.score[0] === this.score[1]) {
      this.golden = true;
      this.clock = this.setup.format === 'quick' ? QUICK_GOLDEN : GOLDEN_SECONDS;
      this.setState('halftime');
      this.hud.bigWord('延長賽', '平手！黃金進球：先得分者獲勝', z ? 0.75 : 0);
      return;
    }
    this.finish();
  }

  private finish() {
    this.setState('end');
    this.onEnd({ score: [...this.score], setup: this.setup });
  }

  // ---------------------------------------------------------------- physics
  private collideDrones() {
    const ds = this.drones;
    for (let i = 0; i < ds.length; i++) {
      for (let j = i + 1; j < ds.length; j++) {
        const a = ds[i], b = ds[j];
        if (a.fallen || b.fallen) continue;
        const n = b.pos.clone().sub(a.pos);
        const dist = n.length();
        const min = DRONE_R * 2;
        if (dist >= min || dist < 1e-4) continue;
        n.divideScalar(dist);
        // only a fully charged striker shot breaks through a keeper's brace (翠鳥's slips, it doesn't ram)
        const breaks = (x: Drone) => x.power > 0 && x.role === 'striker' && x.powerLevel >= 0.9 && x.faction.id !== 'bird';
        const ma = a.mass / (a.braced && breaks(b) ? 1.8 : 1);
        const mb = b.mass / (b.braced && breaks(a) ? 1.8 : 1);
        const overlap = min - dist;
        a.pos.addScaledVector(n, -overlap * (mb / (ma + mb)));
        b.pos.addScaledVector(n, overlap * (ma / (ma + mb)));
        const rv = a.vel.clone().sub(b.vel).dot(n);
        if (rv <= 0) continue;
        const j0 = (1.35 * rv) / (1 / ma + 1 / mb);
        a.vel.addScaledVector(n, -j0 / ma);
        b.vel.addScaledVector(n, j0 / mb);
        if (a.team !== b.team && rv > 2) {
          a.knockedBy = b; a.knockedT = this.t; a.knockedX = -n.x; b.knockedBy = a; b.knockedT = this.t; b.knockedX = n.x;
          const rvc = Math.min(rv, 16);
          const k = 2.6;
          const fury = (x: Drone) => (x.faction.id === 'shiba' && x.ultTime > 0 ? 1.5 : 1); // 赤焰鬥魂
          let toB = rvc * (ma / (ma + mb)) * 2 * k * 0.5 * (a.dashTime > 0 ? 1.5 : 1) * (a.power > 0 ? 1 + a.powerLevel * 0.5 : 1) * fury(a);
          let toA = rvc * (mb / (ma + mb)) * 2 * k * 0.5 * (b.dashTime > 0 ? 1.5 : 1) * (b.power > 0 ? 1 + b.powerLevel * 0.5 : 1) * fury(b);
          // 蓄力對撞: two charged dashes meet head-on, both are thrown back and shaken badly
          if (a.power > 0 && b.power > 0) {
            a.vel.addScaledVector(n, -9); b.vel.addScaledVector(n, 9);
            toA += 30; toB += 30;
            a.power = 0; b.power = 0;
            this.stats.clash++;
            this.onEvent('clash', this.mt());
            this.spawnFx(a.pos.clone().addScaledVector(n, DRONE_R), 0xffffff, 4, 0.4);
            if (a.team === 0 || b.team === 0) this.hud.banner('對撞！', '', 0.7);
          }
          for (const [x, y] of [[a, b], [b, a]] as const) {
            // 橘喵 重砲: a charged hit sends out a shockwave once per dash
            if (x.faction.id === 'cat' && x.power > 0 && !x.shockUsed) { x.shockUsed = true; this.shockwave(x, y); }
            // 金鼠 扳手干擾: a hamster dash knocks the charge out of its target and stalls its next dash
            if (x.faction.id === 'hamster' && x.dashTime > 0) {
              y.charge = 0; y.charging = false; y.chargeBlock = 1;
              if (y.dashStock === 0) y.dashCd += 0.8;
              else { y.dashStock--; y.dashCd = Math.max(y.dashCd, 0.8); }
            }
          }
          // 圍攻: a second (or third) attacker within a short window knocks less, so a double-team
          // still slows the striker down but rarely drops it outright
          toB *= this.gangMul(b, a); toA *= this.gangMul(a, b);
          b.addImbalance(toB);
          a.addImbalance(toA);
          a.ult = Math.min(100, a.ult + toB * 0.17 + toA * 0.06);
          b.ult = Math.min(100, b.ult + toA * 0.17 + toB * 0.06);
          if (a.controlled || b.controlled || rv > 8) sfx.hit(rv);
          if (rv > 7) this.spawnFx(a.pos.clone().addScaledVector(n, DRONE_R), 0xffffff, 1.4, 0.25);
        }
      }
    }
  }

  private gangMul(victim: Drone, by: Drone) {
    let others = 0;
    for (const [x, t] of victim.hitLog) if (x !== by && this.t - t < GANG_WINDOW) others++;
    victim.hitLog.set(by, this.t);
    return others === 0 ? 1 : others === 1 ? 0.7 : 0.55;
  }

  private collideArena(d: Drone) {
    const R = ARENA.radius - DRONE_R;
    const r = Math.hypot(d.pos.x, d.pos.z);
    if (r > R) {
      const nx = d.pos.x / r, nz = d.pos.z / r;
      d.pos.x = nx * R; d.pos.z = nz * R;
      const vn = d.vel.x * nx + d.vel.z * nz;
      if (vn > 0) {
        d.vel.x -= nx * vn * 1.6; d.vel.z -= nz * vn * 1.6;
        if (vn > 7) d.addImbalance((vn - 7) * 2.5);
      }
    }
    if (d.fallen) return;
    const top = ARENA.height - DRONE_R;
    if (d.pos.y > top) { d.pos.y = top; if (d.vel.y > 0) d.vel.y *= -0.5; }
    const floor = 1.1;
    if (d.pos.y < floor) { d.pos.y = floor; if (d.vel.y < 0) d.vel.y = 0; }
  }

  private collideGoals(d: Drone) {
    const tube = ARENA.ringTube + DRONE_R * (d.fallen ? 0.6 : 1);
    for (const gx of [-ARENA.goalX, ARENA.goalX]) {
      // torus: closest point on the ring's centre circle (circle lies in the y-z plane)
      const vy = d.pos.y - ARENA.goalY, vz = d.pos.z;
      const l = Math.hypot(vy, vz);
      const qy = l > 1e-4 ? vy / l : 1, qz = l > 1e-4 ? vz / l : 0;
      const cx = gx, cy = ARENA.goalY + qy * ARENA.ringR, cz = qz * ARENA.ringR;
      this.pushOut(d, cx, cy, cz, tube);
      // pole
      // the ring's energy film only lets the opposing striker through; everyone else bounces off it
      const owner = gx < 0 ? 0 : 1;
      if (!d.fallen && !(d.role === 'striker' && d.team !== owner) && l < ARENA.ringR && Math.abs(d.pos.x - gx) < DRONE_R) {
        const side = Math.sign(d.prevPos.x - gx) || (gx < 0 ? 1 : -1);
        d.pos.x = gx + side * DRONE_R;
        if ((d.vel.x - 0) * side < 0) d.vel.x = -d.vel.x * 0.5;
      }
      const poleTop = ARENA.goalY - ARENA.ringR;
      if (d.pos.y < poleTop) this.pushOut(d, gx, d.pos.y, 0, 0.35 + DRONE_R);
    }
  }

  private pushOut(d: Drone, x: number, y: number, z: number, min: number) {
    const dx = d.pos.x - x, dy = d.pos.y - y, dz = d.pos.z - z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist >= min || dist < 1e-5) return;
    const nx = dx / dist, ny = dy / dist, nz = dz / dist;
    d.pos.x = x + nx * min; d.pos.y = y + ny * min; d.pos.z = z + nz * min;
    const vn = d.vel.x * nx + d.vel.y * ny + d.vel.z * nz;
    if (vn < 0) {
      d.vel.x -= nx * vn * 1.5; d.vel.y -= ny * vn * 1.5; d.vel.z -= nz * vn * 1.5;
      if (vn < -8) d.addImbalance((-vn - 8) * 2);
    }
  }

  // ---------------------------------------------------------------- effects & camera
  private spawnFx(at: THREE.Vector3, color: number, size: number, life: number) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false }));
    m.position.copy(at);
    m.scale.setScalar(0.3);
    this.scene.add(m);
    this.fx.push({ mesh: m, life, max: life, grow: size });
  }

  private updateFx(dt: number) {
    this.fx = this.fx.filter((f) => {
      f.life -= dt;
      const k = 1 - f.life / f.max;
      f.mesh.scale.setScalar(0.3 + k * f.grow);
      (f.mesh.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - k);
      if (f.life <= 0) {
        this.scene.remove(f.mesh);
        f.mesh.geometry.dispose();
        (f.mesh.material as THREE.Material).dispose();
        return false;
      }
      return true;
    });
  }

  private idleCamera(dt: number) {
    this.t += dt;
    const a = this.t * 0.08;
    this.camera.position.set(Math.cos(a) * 38, 14, Math.sin(a) * 38);
    this.camera.lookAt(0, 4, 0);
  }

  /** Where the tracking camera looks: striker -> enemy ring, guard -> enemy striker. */
  private trackTarget(d: Drone): THREE.Vector3 | null {
    const s = d.team === 0 ? 1 : -1;
    const gx = ARENA.goalX * s;
    if (d.role === 'striker') {
      // past the ring plane: look back at the approach point so the loop round is easy
      return (d.pos.x - gx) * s > -1 ? new THREE.Vector3(gx - s * 8, 0, 0) : new THREE.Vector3(gx, 0, 0);
    }
    const foeStriker = this.teams[1 - d.team][0];
    if (!foeStriker.fallen) return foeStriker.pos;
    const near = this.teams[1 - d.team].filter((f) => !f.fallen).sort((a, b) => a.pos.distanceTo(d.pos) - b.pos.distanceTo(d.pos))[0];
    return near ? near.pos : null;
  }

  private updateCamera(dt: number, camDelta: number, camRecent: boolean, inp?: ReturnType<Input['read']>) {
    const d = this.controlled;
    if (!d) return;
    const gyro = this.gyro.consume();
    // striker-only mode: while our striker is under repair, wait at its respawn point
    if (d.fallen && this.setup.mode === 'striker') {
      const s = d.team === 0 ? 1 : -1;
      const spot = new THREE.Vector3(-s * (ARENA.goalX - 5), ARENA.goalY, 0);
      this.camYaw = s > 0 ? Math.PI / 2 : -Math.PI / 2;
      const want = spot.clone().add(new THREE.Vector3(-s * 7, 3, 0));
      this.camPos.lerp(want, 1 - Math.exp(-dt * 3));
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(spot.x + s * 6, spot.y, 0);
      return;
    }
    const target = this.tracking && !d.fallen ? this.trackTarget(d) : null;
    if (target) {
      // manual drag / gyro nudge the view; the nudge eases back to the target
      this.trackOffset += camDelta + gyro;
      if (!camRecent) this.trackOffset *= Math.exp(-dt * 1.5);
      const want = Math.atan2(target.x - d.pos.x, target.z - d.pos.z) + this.trackOffset;
      const diff = Math.atan2(Math.sin(want - this.camYaw), Math.cos(want - this.camYaw));
      this.camYaw += diff * Math.min(1, dt * 5);
    } else {
      this.camYaw += camDelta + gyro;
      if (inp && !camRecent && inp.mz > 0.3 && Math.abs(inp.mz) > Math.abs(inp.mx) && !d.fallen) {
        const sp = Math.hypot(d.vel.x, d.vel.z);
        if (sp > 3) {
          const t = Math.atan2(d.vel.x, d.vel.z);
          const diff = Math.atan2(Math.sin(t - this.camYaw), Math.cos(t - this.camYaw));
          this.camYaw += diff * Math.min(1, dt * 1.2);
        }
      }
    }
    const f = new THREE.Vector3(Math.sin(this.camYaw), 0, Math.cos(this.camYaw));
    const want = d.pos.clone().addScaledVector(f, -8.5);
    want.y = d.pos.y + 3.4;
    const r = Math.hypot(want.x, want.z), lim = ARENA.radius + 6;
    if (r > lim) { want.x *= lim / r; want.z *= lim / r; }
    want.y = Math.max(1.2, want.y);
    this.camPos.lerp(want, 1 - Math.exp(-dt * 7));
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(d.pos.x + f.x * 3, d.pos.y + 0.6, d.pos.z + f.z * 3);
    if (this.shake > 0.005) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y += (Math.random() - 0.5) * this.shake;
      this.camera.rotation.z += (Math.random() - 0.5) * this.shake * 0.08;
      this.shake *= Math.exp(-dt * 3);
    }
  }
}
