import * as THREE from 'three';
import { DRONE_R, Faction, MAX_BALANCE } from './config';

export type Role = 'striker' | 'guard';

/** What a pilot (player input or AI) asks the drone to do this frame. */
export interface Control {
  dir: THREE.Vector3; // desired horizontal direction (x,z), length 0..1
  up: number; // -1..1 vertical
  holdAlt: boolean; // true = no vertical input, hover in place
  dash: boolean;
  skill: boolean;
  ult: boolean;
  dashDir: THREE.Vector3 | null; // homing dash direction, overrides dir for the dash impulse
  hold: boolean; // dash button held: charging a power dash (蓄力衝刺)
  dashPower: number; // 0 = normal dash, up to 1 = fully charged
  side: boolean; // sidestep (側閃) along dir instead of dashing
}

export const emptyControl = (): Control => ({ dir: new THREE.Vector3(), up: 0, holdAlt: true, dash: false, skill: false, ult: false, dashDir: null, hold: false, dashPower: 0, side: false });

const toon = (color: number) => new THREE.MeshToonMaterial({ color });

export class Drone {
  readonly group = new THREE.Group();
  readonly body = new THREE.Group();
  private shell: THREE.Mesh;
  private cage: THREE.Object3D;
  private strikerMark: THREE.Object3D;
  private playerMark: THREE.Mesh;
  private dizzy: THREE.Group;
  private halo: THREE.Object3D | null = null;

  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  prevPos = new THREE.Vector3();
  yaw = 0;
  balance = 0;
  sinceHit = 99;
  fallen = false;
  repair = 0;
  invuln = 0;
  dashCd = 0;
  dashTime = 0;
  skillCd = 0;
  boost = 0;
  heavy = 0; // 胖貓壓頂 timer
  braced = false; // guarding right in front of our own ring
  shooting = false; // striker dashing at the enemy ring: super armour
  ult = 0; // ultimate energy 0..100
  ultTime = 0; // active ultimate timer
  dashStock = 1; // dashes ready (赤柴 holds 2)
  sideStock = 1; // sidesteps ready (翠鳥 holds 2)
  recover = 0; // after a power dash: sluggish and fragile for a moment (硬直)
  chargeBlock = 0; // charge was broken by a hit: can't recharge yet
  jammed = 0; // 羽刃擾流: can't charge, dashes are weak
  shaken = 0; // 汪汪咆哮: no crease brace
  shockUsed = false; // 橘喵 power dash shockwave fires once per dash
  charge = 0; // 0..1 while the dash button is held
  charging = false;
  power = 0; // power-dash timer
  powerLevel = 0; // charge used for the current power dash
  sideCd = 0;
  dodge = 0; // sidestep window: shrugs off most knocks
  sinceSide = 99;
  /** AI only: extra wait after a skill so the AI saves skills for the moment instead of using them on cooldown */
  aiSkillWait = 0;
  /** who knocked this drone recently (match time), to soften a gang-up by two or more */
  hitLog = new Map<Drone, number>();
  creaseFuel = 5; // seconds a guard may spend in its own goal crease
  creaseLock = false; // ran out: the crease shuts it out until refilled
  plan = ''; // AI attack plan
  planSide = 1;
  planT = 0;
  smooth = new THREE.Vector3(); // AI keeper's lagged read of the striker
  tumble = new THREE.Vector3();
  controlled = false;
  /** Left out of this match (practice / tutorial): hidden, never respawns. */
  benched = false;
  /** last enemy that knocked this drone, and when (game time), to spot 烏龍球 goals */
  knockedBy: Drone | null = null;
  knockedT = -9;
  seenBlock = 0; // chargeBlock as of the last step, to count broken charges
  knockedX = 0; // x direction of that knock (+1 = shoved toward +x)
  ai = emptyControl();

  constructor(
    readonly faction: Faction,
    readonly team: 0 | 1,
    readonly role: Role,
    readonly slot: number,
  ) {
    this.buildAnimal();
    const shellMat = new THREE.MeshStandardMaterial({
      color: faction.color, emissive: faction.color, emissiveIntensity: 0.35,
      transparent: true, opacity: 0.2, depthWrite: false, roughness: 0.2,
    });
    this.shell = new THREE.Mesh(new THREE.SphereGeometry(DRONE_R, 32, 20), shellMat);
    this.cage = this.buildCage();
    this.group.add(this.body, this.shell, this.cage);

    // Striker: golden star floating above. Player: white arrow.
    const star = new THREE.Group();
    const crownMat = new THREE.MeshBasicMaterial({ color: 0xffffff }); // white reads against every team colour
    star.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.38), crownMat));
    star.position.y = DRONE_R + 0.6;
    this.strikerMark = star;
    star.visible = role === 'striker';
    if (role === 'striker') {
      // gold halo + a team-coloured light pillar so strikers read from across the arena
      const halo = new THREE.Group();
      const ring = new THREE.Mesh(new THREE.TorusGeometry(DRONE_R * 1.3, 0.07, 8, 40), crownMat);
      ring.rotation.x = Math.PI / 2;
      halo.add(ring);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 7, 10, 1, true),
        new THREE.MeshBasicMaterial({ color: faction.color, transparent: true, opacity: 0.28, depthWrite: false }));
      beam.position.y = DRONE_R + 4.6;
      halo.add(beam);
      this.halo = halo;
      this.group.add(halo);
    }
    this.playerMark = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.4, 3), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.playerMark.rotation.x = Math.PI;
    this.playerMark.position.y = DRONE_R + (role === 'striker' ? 1.3 : 0.6);
    this.group.add(star, this.playerMark);

    this.dizzy = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const s = new THREE.Mesh(new THREE.OctahedronGeometry(0.09), new THREE.MeshBasicMaterial({ color: 0xffe066 }));
      const a = (i / 3) * Math.PI * 2;
      s.position.set(Math.cos(a) * 0.45, 0, Math.sin(a) * 0.45);
      this.dizzy.add(s);
    }
    this.dizzy.position.y = 0.75;
    this.dizzy.visible = false;
    this.group.add(this.dizzy);
  }

  // ---- derived stats -------------------------------------------------------
  get stats() { return this.faction.stats; }
  get maxSpeed() { return (7 + this.stats.speed * 1.1) * (this.boost > 0 ? 1.45 : 1); }
  get accelRate() { return (10 + this.stats.accel * 2.4) * (this.boost > 0 ? 1.35 : 1); }
  get drag() { return 0.9 + this.stats.agility * 0.12; }
  get mass() {
    // 翠鳥's charged shot slips past instead of ramming: no extra mass
    const pw = this.power > 0 && this.faction.id !== 'bird' ? 1 + this.powerLevel * 0.6 : 1;
    return (0.8 + this.stats.push * 0.1) * Math.max(this.heavy > 0 ? 1.4 : 1, this.shooting ? 1.4 : 1) * (this.braced ? 3 : 1) * pw;
  }
  get imbalanceMul() { return 1.45 - this.stats.stability * 0.09; }
  get dashCooldown() { return this.faction.id === 'shiba' ? 2.4 : 1.6; }
  get sideCooldown() { return this.faction.id === 'bird' ? 1.1 : this.faction.id === 'cat' ? 1.6 : 1.2; }
  get maxDash() { return this.faction.id === 'shiba' ? 2 : 1; }
  get maxSide() { return this.faction.id === 'bird' ? 2 : 1; }
  get canDash() { return this.dashStock > 0; }
  get canSide() { return this.sideStock > 0; }
  get canCharge() { return this.canDash && this.chargeBlock <= 0 && this.jammed <= 0; }
  get chargeTime() { return this.faction.id === 'cat' ? 0.6 : 0.85; }
  get creaseMax() { return this.faction.id === 'hamster' ? 7 : 5; }
  get skillCooldown() { return 9 * (1.3 - this.stats.energy * 0.06); }
  get name() { return `${this.faction.short}${this.role === 'striker' ? '射手' : '護衛' + this.slot}`; }

  facing(out = new THREE.Vector3()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }

  addImbalance(amount: number) {
    if (this.fallen || this.invuln > 0 || amount <= 0) return;
    this.balance = Math.min(MAX_BALANCE, this.balance + amount * this.imbalanceMul * (this.heavy > 0 ? 0.35 : 1) * (this.braced ? 0.4 : 1) * (this.shooting ? 0.5 : 1)
      * (this.dodge > 0 ? 0.15 : 1) * (this.charging && this.faction.id !== 'cat' ? 1.5 : 1)
      * (this.recover > 0 ? 1.4 : 1) * (this.power > 0 && this.faction.id === 'bird' ? 0.3 : 1)
      * (this.faction.id === 'shiba' && this.ultTime > 0 ? 0.5 : 1));
    // a real knock breaks a charge (橘喵 is too heavy to be interrupted)
    if (this.charging && amount > 2.5 && this.faction.id !== 'cat') { this.charge = 0; this.chargeBlock = 0.6; this.charging = false; }
    if (this.faction.id === 'cat' && this.ultTime > 0) this.balance = Math.min(this.balance, MAX_BALANCE - 5); // 九命貓魂
    this.sinceHit = 0;
  }

  resetFull() {
    this.balance = 0; this.fallen = false; this.repair = 0; this.invuln = 0;
    this.hitLog.clear(); this.aiSkillWait = 0;
    this.dashCd = 0; this.dashTime = 0; this.skillCd = 0; this.boost = 0; this.heavy = 0;
    this.charge = 0; this.charging = false; this.power = 0; this.sideCd = 0; this.dodge = 0;
    this.dashStock = this.maxDash; this.sideStock = this.maxSide; this.recover = 0; this.chargeBlock = 0; this.jammed = 0; this.shaken = 0;
    this.creaseFuel = this.creaseMax; this.creaseLock = false;
    this.vel.set(0, 0, 0); this.sinceHit = 99;
    this.body.rotation.set(0, 0, 0);
  }

  // ---- visuals ---------------------------------------------------------------
  syncVisual(dt: number, t: number) {
    this.group.position.copy(this.pos);
    const flying = !this.fallen;
    this.shell.visible = flying;
    this.cage.visible = flying;
    this.dizzy.visible = this.fallen;
    this.playerMark.visible = this.controlled;
    this.strikerMark.visible = this.role === 'striker';
    if (flying) {
      const sp = Math.hypot(this.vel.x, this.vel.z);
      if (sp > 0.6) {
        const target = Math.atan2(this.vel.x, this.vel.z);
        let d = target - this.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        this.yaw += d * Math.min(1, dt * 8);
      }
      this.body.rotation.set(Math.min(0.35, sp * 0.02), this.yaw, 0);
      this.cage.rotation.y += dt * (1.2 + sp * 0.15);
      // flicker when invulnerable, pulse with imbalance
      const m = this.shell.material as THREE.MeshStandardMaterial;
      m.opacity = this.invuln > 0 ? (Math.sin(t * 30) > 0 ? 0.35 : 0.08) : 0.16 + (this.balance / MAX_BALANCE) * 0.25;
      m.emissiveIntensity = 0.3 + (this.balance / MAX_BALANCE) * 0.9 + (this.boost > 0 ? 0.6 : 0) + (this.ultTime > 0 ? 0.9 : 0)
        + (this.charging ? this.charge * (1.2 + Math.sin(t * 25) * 0.4) : 0) + (this.power > 0 ? 1.2 : 0);
      if (this.dodge > 0) m.opacity = 0.05;
    } else {
      this.body.rotation.x += this.tumble.x * dt;
      this.body.rotation.z += this.tumble.z * dt;
      this.tumble.multiplyScalar(Math.exp(-dt * 1.5));
      this.dizzy.rotation.y += dt * 4;
    }
    this.strikerMark.rotation.y += dt * 2;
    this.playerMark.position.y = DRONE_R + (this.role === 'striker' ? 1.3 : 0.6) + Math.sin(t * 5) * 0.06;
    if (this.halo) { this.halo.visible = flying; this.halo.rotation.y += dt; }
    const fat = (this.heavy > 0 ? 1.3 : 1) * (this.charging ? 1 - this.charge * 0.1 : 1);
    this.group.scale.setScalar(THREE.MathUtils.lerp(this.group.scale.x, fat, Math.min(1, dt * 10)));
  }

  private buildCage(): THREE.Object3D {
    const g = new THREE.Group();
    const mat = new THREE.LineBasicMaterial({ color: this.faction.color, transparent: true, opacity: 0.75 });
    const ringMat = new THREE.MeshBasicMaterial({ color: this.faction.color });
    const id = this.faction.id;
    if (id === 'hamster') {
      // gear-wheel rings
      for (const rot of [0, Math.PI / 2]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(DRONE_R * 1.02, 0.035, 6, 24), ringMat);
        ring.rotation.y = rot;
        g.add(ring);
      }
    } else {
      const detail = id === 'cat' ? 1 : 0;
      const geo = id === 'shiba' ? new THREE.DodecahedronGeometry(DRONE_R * 1.03) : new THREE.IcosahedronGeometry(DRONE_R * 1.02, detail);
      g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), mat));
    }
    // equatorial bumper ring (real drone-soccer cages have one)
    const eq = new THREE.Mesh(new THREE.TorusGeometry(DRONE_R * 1.04, 0.05, 6, 32), ringMat);
    eq.rotation.x = Math.PI / 2;
    g.add(eq);
    return g;
  }

  private buildAnimal() {
    const f = this.faction;
    const fur = toon(f.fur);
    const white = toon(0xfff6ea);
    const black = new THREE.MeshBasicMaterial({ color: 0x1b1b1f });
    const pink = toon(0xff9fb0);
    const b = this.body;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.52, 20, 16), fur);
    if (f.id === 'cat') head.scale.set(1.18, 0.98, 1.12); // a proper chonk
    b.add(head);
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z); m.scale.set(sx, sy, sz); b.add(m); return m;
    };
    const eye = new THREE.SphereGeometry(0.075, 10, 8);
    add(eye, black, -0.18, 0.1, 0.46);
    add(eye, black, 0.18, 0.1, 0.46);
    const shine = new THREE.SphereGeometry(0.025, 6, 6);
    const shineMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    add(shine, shineMat, -0.16, 0.13, 0.53);
    add(shine, shineMat, 0.2, 0.13, 0.53);

    if (f.id === 'cat') {
      const ear = new THREE.ConeGeometry(0.15, 0.3, 4);
      add(ear, fur, -0.3, 0.45, 0).rotation.z = 0.4;
      add(ear, fur, 0.3, 0.45, 0).rotation.z = -0.4;
      add(new THREE.SphereGeometry(0.2, 12, 10), white, 0, -0.1, 0.38, 1.2, 0.8, 0.7);
      add(new THREE.SphereGeometry(0.045, 8, 6), pink, 0, -0.02, 0.52);
      // stripes
      const stripe = new THREE.BoxGeometry(0.06, 0.02, 0.3);
      for (const x of [-0.1, 0, 0.1]) add(stripe, toon(0xc8661f), x, 0.5, 0.05);
    } else if (f.id === 'shiba') {
      const ear = new THREE.ConeGeometry(0.17, 0.3, 3);
      add(ear, fur, -0.3, 0.44, -0.02).rotation.z = 0.35;
      add(ear, fur, 0.3, 0.44, -0.02).rotation.z = -0.35;
      add(new THREE.SphereGeometry(0.24, 12, 10), white, 0, -0.14, 0.36, 1.1, 0.8, 0.9);
      add(new THREE.SphereGeometry(0.06, 8, 6), black, 0, -0.05, 0.56);
      const brow = new THREE.SphereGeometry(0.04, 6, 6);
      add(brow, white, -0.17, 0.24, 0.44);
      add(brow, white, 0.17, 0.24, 0.44);
    } else if (f.id === 'hamster') {
      const ear = new THREE.SphereGeometry(0.13, 10, 8);
      add(ear, fur, -0.32, 0.4, 0, 1, 1, 0.5);
      add(ear, fur, 0.32, 0.4, 0, 1, 1, 0.5);
      add(new THREE.SphereGeometry(0.08, 8, 6), pink, -0.32, 0.4, 0.05, 1, 1, 0.4);
      add(new THREE.SphereGeometry(0.08, 8, 6), pink, 0.32, 0.4, 0.05, 1, 1, 0.4);
      const cheek = new THREE.SphereGeometry(0.17, 10, 8);
      add(cheek, white, -0.3, -0.15, 0.25);
      add(cheek, white, 0.3, -0.15, 0.25);
      add(new THREE.SphereGeometry(0.04, 8, 6), pink, 0, -0.02, 0.52);
    } else {
      // bird: beak, crest, wings
      const beak = add(new THREE.ConeGeometry(0.1, 0.28, 8), toon(0xffa62b), 0, -0.04, 0.6);
      beak.rotation.x = Math.PI / 2;
      const crest = new THREE.ConeGeometry(0.06, 0.25, 6);
      add(crest, toon(0x1d7fa3), 0, 0.58, 0.05).rotation.x = -0.3;
      add(crest, toon(0x1d7fa3), 0, 0.55, -0.1).rotation.x = -0.6;
      const wing = new THREE.SphereGeometry(0.22, 10, 8);
      add(wing, toon(0x1d7fa3), -0.48, -0.05, -0.05, 0.35, 0.8, 1);
      add(wing, toon(0x1d7fa3), 0.48, -0.05, -0.05, 0.35, 0.8, 1);
      add(new THREE.SphereGeometry(0.25, 12, 10), toon(0xffd9a8), 0, -0.22, 0.28, 1, 0.8, 0.8);
    }
  }
}

/** Cheap per-frame physics for a flying or fallen drone (no ring/drone collisions here). */
export function integrate(d: Drone, c: Control, dt: number, speedMul: number) {
  d.prevPos.copy(d.pos);
  d.invuln = Math.max(0, d.invuln - dt);
  // dash / sidestep stocks recharge one at a time
  if (d.dashStock < d.maxDash) { d.dashCd -= dt; if (d.dashCd <= 0) { d.dashStock++; d.dashCd = d.dashStock < d.maxDash ? d.dashCooldown : 0; } }
  if (d.sideStock < d.maxSide) { d.sideCd -= dt; if (d.sideCd <= 0) { d.sideStock++; d.sideCd = d.sideStock < d.maxSide ? d.sideCooldown : 0; } }
  const wasPower = d.power > 0;
  d.dashTime = Math.max(0, d.dashTime - dt);
  d.skillCd = Math.max(0, d.skillCd - dt);
  d.aiSkillWait = Math.max(0, d.aiSkillWait - dt);
  d.boost = Math.max(0, d.boost - dt);
  d.heavy = Math.max(0, d.heavy - dt);
  d.ultTime = Math.max(0, d.ultTime - dt);
  d.power = Math.max(0, d.power - dt);
  if (wasPower && d.power <= 0) d.recover = 0.55; // 硬直 after a charged dash
  d.recover = Math.max(0, d.recover - dt);
  d.chargeBlock = Math.max(0, d.chargeBlock - dt);
  d.jammed = Math.max(0, d.jammed - dt);
  d.shaken = Math.max(0, d.shaken - dt);
  d.dodge = Math.max(0, d.dodge - dt);
  d.sinceSide += dt;
  d.sinceHit += dt;

  if (d.fallen) {
    d.vel.y -= 22 * dt;
    d.vel.x *= Math.exp(-dt * 1.5);
    d.vel.z *= Math.exp(-dt * 1.5);
    d.pos.addScaledVector(d.vel, dt);
    const floor = DRONE_R * 0.6;
    if (d.pos.y < floor) { d.pos.y = floor; d.vel.y = Math.abs(d.vel.y) > 3 ? -d.vel.y * 0.3 : 0; }
    d.repair -= dt;
    return;
  }

  if (d.sinceHit > 1.2) d.balance = Math.max(0, d.balance - 10 * dt);

  const acc = d.accelRate * speedMul * (d.recover > 0 ? 0.35 : 1);
  d.vel.x += c.dir.x * acc * dt;
  d.vel.z += c.dir.z * acc * dt;
  if (c.holdAlt) d.vel.y *= Math.exp(-dt * 5);
  else d.vel.y += c.up * acc * 0.75 * dt;

  // drag, then cap horizontal speed (dash may exceed for a moment)
  const k = Math.exp(-d.drag * dt * (c.dir.lengthSq() < 0.01 ? 1.6 : 0.6));
  d.vel.x *= k; d.vel.z *= k;
  d.vel.y *= Math.exp(-dt * 1.2);
  const cap = d.maxSpeed * speedMul * (d.dashTime > 0 ? 1.9 + d.powerLevel * (d.power > 0 ? 0.6 : 0) : 1) * (d.charging ? 0.5 : 1);
  const hs = Math.hypot(d.vel.x, d.vel.z);
  if (hs > cap) { const s = cap / hs; d.vel.x *= s; d.vel.z *= s; }
  const vcap = 9 * speedMul;
  d.vel.y = THREE.MathUtils.clamp(d.vel.y, -vcap, vcap);

  const id = d.faction.id;
  if (c.side && d.canSide && c.dir.lengthSq() > 0.01) {
    // 側閃: a quick hop sideways that shrugs off knocks; its own cooldown, so a feint can lead into a dash
    const dir = c.dir.clone().setY(0).normalize();
    const along = d.vel.x * dir.x + d.vel.z * dir.z;
    if (id === 'bird') {
      // 迴旋側閃: an arc that keeps (and adds to) forward speed
      const fwd = new THREE.Vector3(d.vel.x, 0, d.vel.z);
      const sp = fwd.length();
      d.vel.addScaledVector(dir, 10 - Math.min(0, along));
      if (sp > 1) d.vel.addScaledVector(fwd.divideScalar(sp), 3);
    } else d.vel.addScaledVector(dir, (id === 'cat' ? 8 : 11) - Math.min(0, along));
    if (d.sideStock === d.maxSide) d.sideCd = d.sideCooldown;
    d.sideStock--;
    d.dodge = id === 'bird' ? 0.45 : id === 'cat' ? 0.25 : 0.35; d.sinceSide = 0;
  } else if (c.dash && d.canDash) {
    const dir = c.dashDir ? c.dashDir.clone() : c.dir.lengthSq() > 0.01 ? c.dir.clone().setY(0).normalize() : d.facing();
    const p = THREE.MathUtils.clamp(c.dashPower, 0, 1) * (id === 'cat' ? 1.25 : 1) * (d.jammed > 0 ? 0 : 1);
    const base = id === 'shiba' ? 11.5 : 13; // 赤柴 dashes are shorter but come in pairs
    d.vel.addScaledVector(dir, base * (1 + p * (id === 'bird' ? 0.9 : 0.7)) * (d.jammed > 0 ? 0.6 : 1));
    if (d.dashStock === d.maxDash) d.dashCd = d.dashCooldown;
    d.dashStock--;
    if (p > 0) d.dashCd += p * 1.0; // a charged dash takes longer to come back
    d.dashTime = (id === 'shiba' ? 0.32 : 0.4) + p * 0.35;
    d.powerLevel = p; d.power = p > 0 ? d.dashTime : 0; d.shockUsed = false;
  }
  d.pos.addScaledVector(d.vel, dt);
}
