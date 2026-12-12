import * as THREE from 'three';
import { ARENA, MAX_BALANCE, Tactic, TACTIC_LABEL } from './config';
import type { Drone } from './drone';

const $ = (id: string) => document.getElementById(id)!;

export class Hud {
  private cards = new Map<Drone, { bar: HTMLElement; status: HTMLElement; el: HTMLElement }>();
  private bannerTimer = 0;
  private mini = $('minimap') as HTMLCanvasElement;
  private miniCtx = this.mini.getContext('2d')!;

  show(on: boolean) { $('hud').classList.toggle('hidden', !on); }

  setTeams(a: Drone[], b: Drone[]) {
    this.cards.clear();
    const build = (box: HTMLElement, team: Drone[]) => {
      box.innerHTML = '';
      for (const d of team) {
        const el = document.createElement('div');
        el.className = 'card';
        el.style.setProperty('--c', d.faction.css);
        el.innerHTML = `<span class="role">${d.role === 'striker' ? '★' : '盾'}</span><span class="nm">${d.name}</span><div class="bar"><i></i></div><span class="st"></span>`;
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
    $('skill-name').textContent = a[0].faction.skillName;
    $('mk-own').style.setProperty('--c', a[0].faction.css);
    $('mk-foe').style.setProperty('--c', b[0].faction.css);
  }

  update(dt: number, p: {
    score: number[]; clock: number; half: number; golden: boolean; controlled: Drone; tactic: Tactic; drones: Drone[]; tracking: boolean;
  }) {
    $('btn-track').classList.toggle('on', p.tracking);
    $('score').textContent = `${p.score[0]} : ${p.score[1]}`;
    const t = Math.max(0, Math.ceil(p.clock));
    $('clock').textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    $('half').textContent = p.golden ? '黃金進球' : p.half === 1 ? '上半場' : '下半場';
    $('tactic-label').textContent = TACTIC_LABEL[p.tactic];

    for (const [d, c] of this.cards) {
      c.bar.style.width = `${(d.balance / MAX_BALANCE) * 100}%`;
      c.bar.classList.toggle('danger', d.balance > 70);
      c.status.textContent = d.fallen ? `維修 ${Math.max(0, d.repair).toFixed(1)}` : '';
      c.el.classList.toggle('down', d.fallen);
      c.el.classList.toggle('me', d.controlled);
    }
    const me = p.controlled;
    $('me-name').textContent = me.name;
    ($('me-bal') as HTMLElement).style.width = `${(me.balance / MAX_BALANCE) * 100}%`;
    ($('me-bal') as HTMLElement).classList.toggle('danger', me.balance > 70);
    this.cooldown('cd-dash', me.dashCd / 1.6);
    this.cooldown('cd-skill', me.skillCd / me.skillCooldown);
    $('btn-skill').textContent = me.faction.skillName.slice(0, 2);

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) $('banner').classList.add('hidden');
    }
    this.drawMinimap(p.drones);
  }

  private v = new THREE.Vector3();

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
    const W = innerWidth, H = innerHeight, m = 0.9;
    const off = behind || Math.abs(x) > m || Math.abs(y) > m;
    if (off) {
      const k = m / Math.max(Math.abs(x), Math.abs(y), 1e-3);
      x *= k; y *= k;
    }
    el.classList.toggle('edge', off);
    el.style.left = `${((x + 1) / 2) * W}px`;
    el.style.top = `${((1 - y) / 2) * H}px`;
    const arrow = el.querySelector('.arr') as HTMLElement;
    arrow.style.transform = `rotate(${Math.atan2(-y, x)}rad)`;
  }

  private cooldown(id: string, frac: number) {
    const el = $(id) as HTMLElement;
    el.style.setProperty('--p', `${Math.max(0, Math.min(1, frac)) * 100}%`);
    el.classList.toggle('ready', frac <= 0);
  }

  banner(text: string, sub = '', seconds = 1.6) {
    $('banner-text').textContent = text;
    $('banner-sub').textContent = sub;
    $('banner').classList.remove('hidden');
    this.bannerTimer = seconds;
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
      c.globalAlpha = d.fallen ? 0.35 : 1;
      c.fillStyle = d.faction.css;
      const r = d.role === 'striker' ? 5 : 3.5;
      c.beginPath(); c.arc(d.pos.x * s, d.pos.z * s, r, 0, Math.PI * 2); c.fill();
      if (d.role === 'striker') { c.strokeStyle = '#ffe066'; c.lineWidth = 1.5; c.stroke(); }
      if (d.controlled) { c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(d.pos.x * s, d.pos.z * s, r + 3, 0, Math.PI * 2); c.stroke(); }
    }
    c.restore();
    c.globalAlpha = 1;
  }
}
