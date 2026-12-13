import * as THREE from 'three';
import { ARENA, CREASE, MAX_BALANCE, Tactic, TACTIC_LABEL, ULT_NAME } from './config';
import type { Drone } from './drone';

const $ = (id: string) => document.getElementById(id)!;

/** Stability is shown like HP: full green, orange under 2/3, red under 1/3. */
function setStability(bar: HTMLElement, d: Drone) {
  const hp = d.fallen ? 0 : 1 - d.balance / MAX_BALANCE;
  bar.style.width = `${hp * 100}%`;
  bar.className = hp < 1 / 3 ? 'red' : hp < 2 / 3 ? 'orange' : 'green';
}

export class Hud {
  private cards = new Map<Drone, { bar: HTMLElement; status: HTMLElement; el: HTMLElement }>();
  private bannerTimer = 0;
  private toastTimer = 0;
  private mini = $('minimap') as HTMLCanvasElement;
  private miniCtx = this.mini.getContext('2d')!;
  private v = new THREE.Vector3();

  show(on: boolean) { $('hud').classList.toggle('hidden', !on); }

  setTeams(a: Drone[], b: Drone[]) {
    this.cards.clear();
    const build = (box: HTMLElement, team: Drone[]) => {
      box.innerHTML = '';
      for (const d of team) {
        const el = document.createElement('div');
        el.className = 'card';
        el.style.setProperty('--c', d.faction.css);
        const label = d.role === 'striker' ? '射手' : `護衛${d.slot}`;
        el.innerHTML = `<span class="role">${d.role === 'striker' ? '★' : '盾'}</span><span class="nm">${label}</span><span class="st"></span><div class="bar"><i></i></div>`;
        box.appendChild(el);
        this.cards.set(d, { bar: el.querySelector('.bar i') as HTMLElement, status: el.querySelector('.st') as HTMLElement, el });
      }
    };
    build($('team-a'), a);
    build($('team-b'), b);
    $('name-a').textContent = a[0].faction.name;
    $('name-a').style.color = a[0].faction.css;
    $('name-b').textContent = b[0].faction.name;
    $('name-b').style.color = b[0].faction.css;
    $('ult-name').textContent = ULT_NAME[a[0].faction.id];
    $('btn-ult').title = '大絕';
    this.bigClear();
    $('actions').style.setProperty('--c', a[0].faction.css);
    $('mk-own').style.setProperty('--c', a[0].faction.css);
    $('mk-foe').style.setProperty('--c', b[0].faction.css);
    $('crease-a').style.setProperty('--c', a[0].faction.css);
    $('crease-b').style.setProperty('--c', b[0].faction.css);
    $('toast').classList.add('hidden');
  }

  update(dt: number, p: {
    score: number[]; clock: number; phase: string; controlled: Drone; tactic: Tactic; foeTactic: Tactic;
    drones: Drone[]; tracking: boolean; chargeHint: number; sideReady: boolean; holding: boolean;
  }) {
    $('foe-tactic').textContent = `· 敵 ${TACTIC_LABEL[p.foeTactic]}`;
    if (this.toastTimer > 0) { this.toastTimer -= dt; if (this.toastTimer <= 0) $('toast').classList.add('hidden'); }
    $('btn-track').classList.toggle('on', p.tracking);
    $('score').textContent = `${p.score[0]} : ${p.score[1]}`;
    const t = Math.max(0, Math.ceil(p.clock));
    $('clock').textContent = p.clock < 0 ? '' : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    $('half').textContent = p.phase;
    $('tactic-label').textContent = TACTIC_LABEL[p.tactic];

    for (const [d, c] of this.cards) {
      setStability(c.bar, d);
      c.status.textContent = d.fallen ? `維修 ${Math.max(0, d.repair).toFixed(1)}` : '';
      c.el.classList.toggle('down', d.fallen);
      c.el.classList.toggle('me', d.controlled);
    }
    const me = p.controlled;
    $('me-name').textContent = me.name;
    setStability($('me-bal'), me);
    // wedge only while no dash is left; a stock badge when the faction holds two
    const charging = p.holding && !me.fallen;
    this.cooldown('btn-dash', me.canDash ? 0 : me.dashCd, me.dashCooldown + (me.powerLevel > 0 ? me.powerLevel : 0), me.fallen);
    $('dash-stock').textContent = me.maxDash > 1 && !charging && !p.sideReady ? ` ×${me.dashStock}` : '';
    $('btn-dash').classList.toggle('jammed', me.jammed > 0 || me.chargeBlock > 0);
    const dash = $('btn-dash');
    dash.style.setProperty('--ch', `${p.chargeHint * 100}%`);
    // the button tells you what a release will do: 蓄力 while held, 側閃 with the stick sideways
    dash.classList.toggle('charging', charging);
    dash.classList.toggle('full', p.chargeHint >= 1);
    dash.classList.toggle('side-ready', p.sideReady && !charging);
    $('dash-label').textContent = charging ? '蓄力' : p.sideReady ? '側閃' : '衝刺';
    $('side-pip').classList.toggle('off', !me.canSide || me.fallen);
    $('side-pip').textContent = me.maxSide > 1 ? `側閃×${me.sideStock}` : '側閃';
    this.cooldown('btn-skill', me.skillCd, me.skillCooldown, me.fallen);
    $('skill-name').textContent = me.faction.skillName;
    // ultimate: energy ring fills clockwise, small number = uses left, padlock at 0
    const ring = $('ring-ult');
    ring.style.setProperty('--e', `${me.ult * 3.6}deg`);
    ring.classList.toggle('full', me.ult >= 100);
    $('btn-ult').classList.toggle('active', me.ultTime > 0);
    $('btn-ult').classList.toggle('disabled', me.fallen);

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) $('banner').classList.add('hidden');
    }
    this.drawMinimap(p.drones);
  }

  /** Translucent wedge that unwinds counter-clockwise as the cooldown runs out. */
  private cooldown(id: string, left: number, total: number, disabled: boolean) {
    const btn = $(id);
    const frac = Math.max(0, Math.min(1, left / total));
    btn.style.setProperty('--p', `${frac * 360}deg`);
    btn.classList.toggle('cooling', frac > 0);
    btn.classList.toggle('disabled', disabled);
    const sec = btn.querySelector('.sec');
    if (sec) sec.textContent = frac > 0 ? left.toFixed(left < 1 ? 1 : 0) : '';
  }

  /** Persistent tutorial instruction under the scoreboard ('' hides it). */
  hint(text: string) {
    const el = $('hint');
    el.textContent = text;
    el.classList.toggle('hidden', !text);
  }

  toast(text: string, seconds = 2.5) {
    const el = $('toast');
    el.textContent = text;
    el.classList.remove('hidden');
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    this.toastTimer = seconds;
  }

  /** 10..1 in huge type: drops in from large, settles, and throws sparks; bigger from 5 down. */
  private bigToken = 0;
  private bigTimer = 0;

  /** Clears the big countdown / stage word at once. */
  bigClear() {
    this.bigToken++;
    clearTimeout(this.bigTimer);
    const box = $('bigcount');
    box.innerHTML = ''; box.classList.remove('hot');
  }

  /** "0": drops in like the others, then swells and fades out, leaving the screen clear. */
  bigZero() {
    this.bigClear();
    const box = $('bigcount');
    const num = document.createElement('b');
    num.textContent = '0';
    num.className = 'hot zero';
    num.style.setProperty('--k', '1.6');
    box.appendChild(num);
    const tok = this.bigToken;
    this.bigTimer = window.setTimeout(() => { if (tok === this.bigToken) box.innerHTML = ''; }, 1000);
  }

  /** Stage title (延長賽 …): shrinks in from huge, holds, then swells and fades away. */
  bigWord(text: string, sub = '', delay = 0) {
    const show = () => {
      this.bigClear();
      const box = $('bigcount');
      const w = document.createElement('div');
      w.className = 'word';
      w.innerHTML = `<b></b>${sub ? '<small></small>' : ''}`;
      w.querySelector('b')!.textContent = text;
      if (sub) w.querySelector('small')!.textContent = sub;
      box.appendChild(w);
      const tok = this.bigToken;
      this.bigTimer = window.setTimeout(() => { if (tok === this.bigToken) box.innerHTML = ''; }, 2700);
    };
    if (delay > 0) { const tok = ++this.bigToken; this.bigTimer = window.setTimeout(() => { if (tok === this.bigToken) show(); }, delay * 1000); }
    else show();
  }

  bigCount(n: number) {
    this.bigToken++;
    clearTimeout(this.bigTimer);
    const box = $('bigcount');
    box.innerHTML = '';
    const hot = n <= 5;
    const num = document.createElement('b');
    num.textContent = String(n);
    num.className = hot ? 'hot' : '';
    num.style.setProperty('--k', String(hot ? 1 + (5 - n) * 0.12 : 1));
    box.appendChild(num);
    const sparks = hot ? 18 + (5 - n) * 6 : 12;
    for (let i = 0; i < sparks; i++) {
      const sp = document.createElement('i');
      const a = (i / sparks) * Math.PI * 2 + Math.random() * 0.4;
      const r = (hot ? 110 + (5 - n) * 30 : 80) * (0.6 + Math.random() * 0.6);
      sp.style.setProperty('--dx', `${Math.cos(a) * r}px`);
      sp.style.setProperty('--dy', `${Math.sin(a) * r}px`);
      sp.style.animationDelay = `${0.16 + Math.random() * 0.05}s`;
      box.appendChild(sp);
    }
    box.classList.toggle('hot', hot);
    box.style.setProperty('--shake', `${hot ? (6 - n) * 2 : 0}px`);
  }

  /** Crease-time bar floating above each goal ring: how long its keeper can stay braced. */
  creaseMeters(cam: THREE.Camera, a: Drone[], b: Drone[]) {
    for (const [id, team, gx] of [['crease-a', a, -ARENA.goalX], ['crease-b', b, ARENA.goalX]] as const) {
      const el = $(id);
      const g = team.filter((d) => d.role === 'guard' && !d.fallen)
        .sort((x, y) => Math.abs(x.pos.x - gx) - Math.abs(y.pos.x - gx))[0];
      const v = this.v.set(gx, ARENA.goalY + ARENA.ringR + 1.3, 0).project(cam);
      const near = g && Math.abs(g.pos.x - gx) < CREASE.depth + 3;
      if (!near || v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) { el.style.display = 'none'; continue; }
      el.style.display = '';
      el.style.left = `${((v.x + 1) / 2) * innerWidth}px`;
      el.style.top = `${((1 - v.y) / 2) * innerHeight}px`;
      el.style.setProperty('--f', `${(g.creaseFuel / g.creaseMax) * 100}%`);
      el.classList.toggle('lock', g.creaseLock);
      el.classList.toggle('low', !g.creaseLock && g.creaseFuel < 1.5);
      (el.querySelector('span') as HTMLElement).textContent = g.creaseLock ? '超時' : g.braced ? `守門 ${g.creaseFuel.toFixed(1)}` : '';
    }
  }

  banner(text: string, sub = '', seconds = 1.6) {
    $('banner-text').textContent = text;
    $('banner-sub').textContent = sub;
    $('banner').classList.remove('hidden');
    this.bannerTimer = seconds;
  }

  /** Screen-edge tags that always show where both strikers are. */
  markers(cam: THREE.Camera, own: Drone, foe: Drone) {
    this.place($('mk-own'), cam, own, own.controlled);
    this.place($('mk-foe'), cam, foe, false);
  }

  private place(el: HTMLElement, cam: THREE.Camera, d: Drone, hide: boolean) {
    if (hide) { el.style.display = 'none'; return; }
    el.style.display = '';
    el.classList.toggle('down', d.fallen);
    const v = this.v.copy(d.pos);
    v.y += 2.2;
    v.project(cam);
    const behind = v.z > 1;
    let x = v.x, y = v.y;
    if (behind) { x = -x; y = -y; }
    const W = innerWidth, H = innerHeight, m = 0.86;
    const off = behind || Math.abs(x) > m || Math.abs(y) > m;
    if (off) {
      const k = m / Math.max(Math.abs(x), Math.abs(y), 1e-3);
      x *= k; y *= k;
    }
    el.classList.toggle('edge', off);
    el.style.left = `${((x + 1) / 2) * W}px`;
    el.style.top = `${Math.max(off ? 0 : 78, ((1 - y) / 2) * H)}px`; // stay clear of the scoreboard
    const arrow = el.querySelector('.arr') as HTMLElement;
    arrow.style.transform = `rotate(${Math.atan2(-y, x)}rad)`;
  }

  private drawMinimap(drones: Drone[]) {
    const c = this.miniCtx, W = this.mini.width, s = (W / 2 - 6) / ARENA.radius;
    c.clearRect(0, 0, W, W);
    c.save();
    c.translate(W / 2, W / 2);
    c.fillStyle = 'rgba(20,30,60,0.45)';
    c.strokeStyle = 'rgba(255,255,255,0.7)';
    c.lineWidth = 1.5;
    c.beginPath(); c.arc(0, 0, ARENA.radius * s, 0, Math.PI * 2); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(0, -ARENA.radius * s); c.lineTo(0, ARENA.radius * s); c.strokeStyle = 'rgba(255,255,255,0.25)'; c.stroke();
    for (const [x, col] of [[-ARENA.goalX, drones[0].faction.css], [ARENA.goalX, drones[3].faction.css]] as const) {
      c.strokeStyle = col; c.lineWidth = 3;
      c.beginPath(); c.moveTo(x * s, -ARENA.ringR * s); c.lineTo(x * s, ARENA.ringR * s); c.stroke();
    }
    for (const d of drones) {
      if (d.benched) continue;
      c.globalAlpha = d.fallen ? 0.35 : 1;
      c.fillStyle = d.faction.css;
      const r = d.role === 'striker' ? 5 : 3.5;
      c.beginPath(); c.arc(d.pos.x * s, d.pos.z * s, r, 0, Math.PI * 2); c.fill();
      if (d.role === 'striker') { c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke(); }
      if (d.controlled) { c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(d.pos.x * s, d.pos.z * s, r + 3, 0, Math.PI * 2); c.stroke(); }
    }
    c.restore();
    c.globalAlpha = 1;
  }
}
