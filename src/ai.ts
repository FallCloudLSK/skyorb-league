import * as THREE from 'three';
import { ARENA, CREASE, Tactic } from './config';
import type { Control, Drone } from './drone';

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();

export interface TeamView {
  mates: Drone[];
  foes: Drone[];
  attackSign: 1 | -1; // +1 attacks the +x goal
  tactic: Tactic;
  /** What this side has learned about how the other side scores (defence adapts to it). */
  scout?: Scout;
  /** Own-goal caution for guards (0..1); defaults to the difficulty aim. The player's teammates always take full care. */
  care?: number;
}

// ---------------------------------------------------------------- scouting
/** How the opponent has been scoring: power = 蓄力射門, feint = 側閃, wait = keeper timed out, open = empty goal, direct = flew/dashed past. */
export type GoalKind = 'power' | 'feint' | 'wait' | 'open' | 'direct';
export const GOAL_KINDS: GoalKind[] = ['power', 'feint', 'wait', 'open', 'direct'];
export const GOAL_KIND_LABEL: Record<GoalKind, string> = {
  power: '蓄力射門', feint: '側閃假動作', wait: '等守門員禁區超時', open: '空門', direct: '直線突破',
};

/**
 * Each weight is 0..1: how much the defence leans toward stopping that kind of goal.
 * It grows with every goal of that kind and slowly fades, so repeating one trick gets harder
 * while switching tricks works. `learn` scales it by difficulty (easy adapts only a little).
 */
export class Scout {
  w: Record<GoalKind, number> = { power: 0, feint: 0, wait: 0, open: 0, direct: 0 };
  constructor(public learn = 1) {}
  /** Returns true the first time a kind becomes the defence's focus (for a HUD hint). */
  saw(k: GoalKind): boolean {
    if (this.learn <= 0) return false;
    const before = this.w[k];
    for (const g of GOAL_KINDS) if (g !== k) this.w[g] *= 0.85;
    this.w[k] = Math.min(1, before + 0.4 * this.learn);
    return before < 0.5 && this.w[k] >= 0.5;
  }
  /** Between matches the memory fades but does not vanish. */
  carryOver() { for (const g of GOAL_KINDS) this.w[g] *= 0.6; }
  get(k: GoalKind) { return this.w[k] * Math.min(1, this.learn * 1.5); }
}

/**
 * 烏龍球 guard: ramming the enemy striker from behind when it is lined up with our own ring pushes it
 * through for them. Returns how strongly this drone should avoid that (0 = not dangerous / easy AI).
 */
function ownGoalRisk(d: Drone, f: Drone, ownGoalX: number, aim: number): number {
  if (f.role !== 'striker' || f.fallen || aim < 0.7) return 0;
  const og = Math.sign(ownGoalX);
  const foeToGoal = (ownGoalX - f.pos.x) * og; // > 0: striker is still in front of our ring
  const reach = aim >= 0.95 ? 13 : 8;
  if (foeToGoal < -0.5 || foeToGoal > reach) return 0;
  if (Math.hypot(f.pos.y - ARENA.goalY, f.pos.z) > ARENA.ringR + (aim >= 0.95 ? 3 : 1.5)) return 0;
  // the hit would push it toward the ring: we are behind it (farther from our goal) and closing on it
  tmp.subVectors(f.pos, d.pos);
  const l = tmp.length();
  if (l < 0.01) return 0;
  const push = (tmp.x / l) * og; // 1 = shoving it straight at our ring
  if (push < 0.35) return 0;
  return aim >= 0.95 ? 1 : push > 0.6 && foeToGoal < 6 ? 0.8 : 0;
}

/** Writes steering toward `target` into control `c`. */
function steer(d: Drone, target: THREE.Vector3, c: Control, aim: number) {
  tmp.subVectors(target, d.pos);
  const dist = Math.hypot(tmp.x, tmp.z);
  // arrive: slow down near target, lead against current velocity
  const want = tmp2.set(tmp.x, 0, tmp.z);
  if (dist > 0.001) want.multiplyScalar(Math.min(1, dist / 3) / dist);
  want.x -= d.vel.x * 0.06 * aim;
  want.z -= d.vel.z * 0.06 * aim;
  if (want.lengthSq() > 1) want.normalize();
  c.dir.copy(want);
  const dy = target.y - d.pos.y;
  c.holdAlt = Math.abs(dy) < 0.25;
  c.up = THREE.MathUtils.clamp(dy * 0.8 - d.vel.y * 0.15, -1, 1);
  return dist;
}

function avoid(d: Drone, foes: Drone[], c: Control) {
  for (const f of foes) {
    if (f.fallen) continue;
    tmp.subVectors(f.pos, d.pos);
    const dist = tmp.length();
    if (dist < 4.5 && dist > 0.01) {
      const ahead = (tmp.x * c.dir.x + tmp.z * c.dir.z) / dist;
      if (ahead > 0.4) {
        // sidestep + climb over
        const side = (tmp.x * c.dir.z - tmp.z * c.dir.x) > 0 ? -1 : 1;
        const dx = c.dir.x, dz = c.dir.z;
        c.dir.x = dx - dz * side * 0.8;
        c.dir.z = dz + dx * side * 0.8;
        c.up = 0.8; c.holdAlt = false;
      }
    }
  }
  if (c.dir.lengthSq() > 1) c.dir.normalize();
}

function reset(c: Control) {
  c.dash = false; c.skill = false; c.side = false; c.hold = false; c.dashPower = 0; c.dashDir = null;
}

/** The guard sitting in (or right in front of) a goal crease, if any. */
export function keeperOf(foes: Drone[], goalX: number): Drone | null {
  let best: Drone | null = null, bd = 1e9;
  for (const f of foes) {
    if (f.fallen || f.role !== 'guard') continue;
    const dx = Math.abs(f.pos.x - goalX);
    if (dx < CREASE.depth + 2.5 && Math.hypot(f.pos.y - ARENA.goalY, f.pos.z) < CREASE.radius + 1.5 && dx < bd) { bd = dx; best = f; }
  }
  return best;
}

const PLANS = ['direct', 'charge', 'feint', 'wait'] as const;

function pickPlan(d: Drone, aim: number) {
  const w: Record<string, number> = { direct: 1, charge: 1, feint: 1, wait: 0.6 * aim };
  if (d.faction.id === 'cat') w.charge = 2.2;
  if (d.faction.id === 'bird') w.feint = 2.2;
  if (d.faction.id === 'shiba') w.feint = 1.6;
  if (aim < 0.7) w.direct += 1; // easy AI mostly flies straight in
  let r = Math.random() * PLANS.reduce((a, p) => a + w[p], 0);
  for (const p of PLANS) { r -= w[p]; if (r <= 0) { d.plan = p; break; } }
  d.planSide = Math.random() < 0.5 ? 1 : -1;
  d.planT = 0;
}

/**
 * Strikers pick one of four approaches per attack:
 * direct (fly straight in), charge (蓄力射門 from range), feint (側閃 past the keeper's lean),
 * wait (hover until the keeper's crease time runs out).
 */
export function thinkStriker(d: Drone, v: TeamView, aim: number, dt: number) {
  const c = d.ai;
  reset(c);
  c.ult = wantUlt(d, v);
  const s = v.attackSign;
  const gx = ARENA.goalX * s;
  const toRing = (gx - d.pos.x) * s;
  const behind = toRing < 0.5;
  const lateral = Math.hypot(d.pos.y - ARENA.goalY, d.pos.z);
  const ringC = new THREE.Vector3(gx, ARENA.goalY, 0);
  d.planT += dt;
  if (!d.plan || toRing > 17 || behind) pickPlan(d, aim);
  const keeper = keeperOf(v.foes, gx);
  const keeperIn = !!keeper && Math.abs(keeper.pos.x - gx) < CREASE.depth && !keeper.creaseLock && keeper.creaseFuel > 0.6;
  const target = new THREE.Vector3();
  const shoot = () => {
    if (d.dashTime > 0) return; // 赤柴: wait for the first dash to end, then re-aim with the second
    c.dash = true;
    c.dashDir = ringC.clone().sub(d.pos).normalize();
  };
  let committing = false;

  if (behind) {
    // came out the back or got knocked behind: loop round the side
    target.set(gx - s * 8, ARENA.goalY, d.pos.z >= 0 ? 7 : -7);
  } else if (d.plan === 'charge' && d.canCharge) {
    target.set(gx - s * 9.5, ARENA.goalY, 0);
    if (toRing < 11.5 && lateral < 1.3) {
      target.set(gx - s * 9, ARENA.goalY, 0);
      // a guard closing in will break the charge: fire early if nearly full, otherwise give up and feint
      const closing = v.foes.some((f) => !f.fallen && f.role === 'guard' && f.pos.distanceTo(d.pos) < 5.5
        && f.vel.clone().sub(d.vel).dot(d.pos.clone().sub(f.pos)) > 2);
      const full = d.charge >= (d.faction.id === 'cat' ? 0.7 : 0.9);
      if (!full && !(closing && d.faction.id !== 'cat')) c.hold = true;
      else if (d.charging && d.charge > 0.55) { shoot(); c.dashPower = d.charge; d.plan = 'direct'; }
      else { d.plan = d.canSide ? 'feint' : 'direct'; }
      committing = true;
    }
  } else if (d.plan === 'charge' && !d.canCharge && d.chargeBlock > 0) {
    d.plan = 'direct';
    target.set(gx - s * 6, ARENA.goalY, 0);
  } else if (d.plan === 'feint' && d.canSide && d.canDash) {
    const zLine = d.planSide * 1.7;
    target.set(gx - s * 5.5, ARENA.goalY, zLine);
    if (toRing < 7.5 && Math.abs(d.pos.z - zLine) < 0.9 && Math.abs(d.pos.y - ARENA.goalY) < 1) {
      c.side = true;
      d.plan = 'strike'; // next frames: cut back to centre and shoot
    }
  } else if (d.plan === 'wait' && keeperIn && d.planT < 6) {
    target.set(gx - s * 8.5, ARENA.goalY, d.planSide * 3);
    // keeper getting low on crease time: line up so we can pounce the moment it leaves
    if (keeper && keeper.creaseFuel < 1.2) target.z = d.planSide * 1.2;
  } else {
    if (d.plan === 'wait') d.plan = d.planT >= 6 ? 'charge' : 'direct';
    // direct / strike: line up in front, then commit through the ring
    target.set(gx - s * 6, ARENA.goalY, 0);
    if ((toRing < 7 && lateral < 1.0) || d.plan === 'strike') {
      target.set(gx + s * 4, ARENA.goalY, 0);
      committing = true;
      const facingGoal = d.vel.x * s > 2 || d.plan === 'strike';
      if (facingGoal && aim > 0.62 && (d.plan !== 'strike' || d.sinceSide > 0.12)) shoot();
      if (d.plan === 'strike' && d.sinceSide > 0.8) d.plan = 'direct';
    }
  }
  const sideDir = c.side ? new THREE.Vector3(0, 0, -d.planSide) : null;
  steer(d, target, c, aim);
  if (sideDir) c.dir.copy(sideDir);
  if (!behind && !committing && !c.side) avoid(d, v.foes, c);
  useSkillAI(d, v, aim, keeper);
}

/** Faction skills, used for their effect rather than on a timer. */
function useSkillAI(d: Drone, v: TeamView, aim: number, theirKeeper: Drone | null) {
  const c = d.ai;
  if (d.skillCd > 0 || aim < 0.6 || d.aiSkillWait > 0) return;
  const near = (r: number) => v.foes.filter((f) => !f.fallen && f.pos.distanceTo(d.pos) < r);
  const id = d.faction.id;
  if (id === 'hamster') c.skill = d.balance > 55 || v.mates.some((m) => !m.fallen && m !== d && m.balance > 55 && m.pos.distanceTo(d.pos) < 8);
  else if (id === 'cat') c.skill = v.foes.some((f) => !f.fallen && f.pos.distanceTo(d.pos) < 3.5 && f.vel.clone().sub(d.vel).dot(f.pos.clone().sub(d.pos)) < -14);
  else if (id === 'shiba') {
    // roar: strip a braced keeper in front of our striker, or break charges around us
    const keeperHit = d.role === 'striker' && theirKeeper && theirKeeper.braced && theirKeeper.pos.distanceTo(d.pos) < 6;
    c.skill = !!keeperHit || near(6.5).some((f) => f.charging) || near(6.5).length >= 2;
  } else if (id === 'bird') {
    const fwd = c.dir.lengthSq() > 0.01 ? c.dir.clone().normalize() : d.facing();
    const ahead = v.foes.filter((f) => {
      if (f.fallen) return false;
      const to = f.pos.clone().sub(d.pos);
      const l = to.length();
      return l < 3 || (l < 8.5 && to.setY(0).normalize().dot(fwd) > 0.4);
    });
    c.skill = ahead.some((f) => f.charging || f.power > 0 || f.braced) || ahead.length >= 2;
  }
}

/** Their striker is within `margin` of the halfway line on our side, or already in our half. */
function foeApproaching(v: TeamView, margin: number) {
  const fs = v.foes.find((f) => f.role === 'striker')!;
  return !fs.fallen && fs.pos.x * v.attackSign < margin;
}

type GuardJob = 'keeper' | 'sweeper' | 'escort' | 'clear' | 'screen' | 'hunt';

function guardJob(d: Drone, v: TeamView): GuardJob {
  const other = v.mates.find((m) => m.role === 'guard' && m !== d)!;
  // never leave the ring empty: if the other guard is down, this one keeps goal
  if (other.fallen && v.tactic !== 'defend') return foeApproaching(v, 10) ? 'keeper' : d.slot === 1 ? 'keeper' : 'sweeper';
  switch (v.tactic) {
    case 'balanced': return d.slot === 1 ? 'keeper' : 'escort';
    // the second guard drops back early, before their striker reaches midfield
    case 'attack': return d.slot === 1 ? 'clear' : foeApproaching(v, 8) ? 'keeper' : 'screen';
    // one guard hunts their striker, the other sweeps in front of our ring and takes goal when it comes
    case 'press': return d.slot === 1 ? 'hunt' : foeApproaching(v, 6) ? 'keeper' : 'sweeper';
    case 'defend': {
      // two guards take turns in the crease: whoever has more crease time keeps goal
      if (other.fallen) return 'keeper';
      const mine = d.creaseLock ? -1 : d.creaseFuel, theirs = other.creaseLock ? -1 : other.creaseFuel;
      return mine > theirs + 0.3 || (Math.abs(mine - theirs) <= 0.3 && d.slot === 1) ? 'keeper' : 'sweeper';
    }
  }
}

export function thinkGuard(d: Drone, v: TeamView, aim: number, dt: number) {
  const c = d.ai;
  reset(c);
  c.ult = wantUlt(d, v);
  const s = v.attackSign;
  const ownGoalX = -ARENA.goalX * s;
  const theirGoal = ARENA.goalX * s;
  const foeStriker = v.foes.find((f) => f.role === 'striker')!;
  const myStriker = v.mates.find((m) => m.role === 'striker')!;
  const job = guardJob(d, v);
  const sc = v.scout;
  const k = (g: GoalKind) => sc?.get(g) ?? 0;
  const target = new THREE.Vector3();
  let chase: Drone | null = null;
  let lead = 0.25;

  // lagged read of where their striker is lining up (a keeper can be wrong-footed by a feint)
  const want = foeStriker.fallen ? tmp.set(0, ARENA.goalY, 0) : tmp.copy(foeStriker.pos);
  // a keeper that has been beaten by feints reads the striker faster
  d.smooth.lerp(want, 1 - Math.exp(-dt * (4 + 3 * aim) * (1 + 1.6 * k('feint'))));
  // a keeper that has been waited out steps in later, keeping crease time for the real shot
  // a defence beaten by straight fly-ins (直線突破) reacts earlier and plugs the lane in front of the ring
  const kd = k('direct');
  const threat = !foeStriker.fallen && Math.abs(foeStriker.pos.x - ownGoalX) < 18 - 7 * k('wait') + 5 * kd;

  if (job === 'keeper' || job === 'sweeper') {
    // step out with a little crease time to spare, come back once it has refilled a bit
    const inside = d.braced;
    const canKeep = job === 'keeper' && !d.creaseLock && d.creaseFuel > (inside ? 0.9 : 2 - k('wait'));
    if (canKeep && threat) {
      // in the crease: braced, shading toward the striker's line
      const spot = new THREE.Vector3(ownGoalX + s * 1.0,
        ARENA.goalY + THREE.MathUtils.clamp((d.smooth.y - ARENA.goalY) * 0.7, -1.0, 1.0),
        THREE.MathUtils.clamp(d.smooth.z * 0.7, -1.0, 1.0));
      // beaten by feints: hold the centre instead of leaning out
      spot.z *= 1 - 0.6 * k('feint');
      if (foeStriker.pos.distanceTo(spot) < 2.6) chase = foeStriker;
      else target.copy(spot);
    } else {
      // just outside the crease (saving crease time) or screening further out
      const out = job === 'keeper' ? CREASE.depth + 1.4 : 6.5 + 2.5 * kd;
      target.set(ownGoalX + s * out, ARENA.goalY, THREE.MathUtils.clamp(d.smooth.z * 0.6, -2.5, 2.5));
      // sit on the striker's line to the ring: between it and the goal, at its height
      if (kd > 0 && !foeStriker.fallen && job === 'sweeper') {
        const f = THREE.MathUtils.clamp((out) / Math.max(1, Math.abs(foeStriker.pos.x - ownGoalX)), 0, 1) * kd;
        target.y += (foeStriker.pos.y - ARENA.goalY) * f;
        target.z = THREE.MathUtils.lerp(target.z, foeStriker.pos.z * f, kd);
      }
      if (!foeStriker.fallen && foeStriker.pos.distanceTo(d.pos) < (job === 'sweeper' ? 5 + 3 * kd : 4 + 1.5 * kd)) chase = foeStriker;
    }
  } else if (job === 'hunt') {
    if (!foeStriker.fallen) { chase = foeStriker; lead = d.slot === 2 ? 0.6 : 0.2; }
    else target.set(ownGoalX + s * 8, ARENA.goalY, 0);
  } else {
    // escort / clear / screen: hit whichever enemy is closest to our striker
    let best = 1e9;
    for (const f of v.foes) {
      if (f.fallen) continue;
      const dd = f.pos.distanceTo(myStriker.pos);
      if (dd < best) { best = dd; chase = f; }
    }
    if (myStriker.fallen && !foeStriker.fallen) chase = foeStriker;
    // our striker closing on their ring: knock their keeper out of the way
    if (job !== 'screen' && !myStriker.fallen && Math.abs(myStriker.pos.x - theirGoal) < 14) {
      const keeper = keeperOf(v.foes, theirGoal);
      if (keeper) chase = keeper;
    }
    // their striker is in our half: drop the escort job and hunt it
    if (job !== 'clear' && !foeStriker.fallen && foeStriker.pos.x * s < 6 * kd) chase = foeStriker;
    if (!chase) target.set(0, ARENA.goalY, 0);
  }
  // anyone winding up a charge nearby is the priority: hit it before it fires
  const inCrease = job === 'keeper' && d.braced;
  let counter = false;
  if (aim > 0.55) {
    const pw = k('power');
    const charger = v.foes.find((f) => !f.fallen && f.charging && f.pos.distanceTo(d.pos) < (inCrease ? 0 : (job === 'keeper' || job === 'sweeper' ? 6 : 10) * (1 + 0.6 * pw)));
    if (charger) { chase = charger; lead = 0.1; }
    // a keeper facing a charging striker winds up too and meets the shot head-on (蓄力對撞);
    // after conceding charged shots it does this sooner and at lower difficulty
    if (inCrease && !foeStriker.fallen && (foeStriker.charging || foeStriker.power > 0) && d.canCharge && aim > 0.75 - 0.2 * pw) {
      const dd = foeStriker.pos.distanceTo(d.pos);
      if (foeStriker.power > 0 && dd < 7 + 2 * pw && d.charging) {
        c.dash = true; c.dashPower = d.charge; c.dashDir = foeStriker.pos.clone().sub(d.pos).normalize();
      } else if (dd < 13 + 5 * pw) c.hold = true;
      counter = true;
    }
  }
  if (chase) target.copy(chase.pos).addScaledVector(chase.vel, lead);
  // 烏龍球: don't shove their striker through our own ring from behind; get goal-side of it instead
  const risk = chase ? ownGoalRisk(d, chase, ownGoalX, v.care ?? aim) : 0;
  if (risk > 0 && chase) {
    const og = Math.sign(ownGoalX);
    const side = d.pos.z >= chase.pos.z ? 1 : -1;
    target.set(chase.pos.x + og * 2.6, ARENA.goalY, chase.pos.z + side * 2.4 * risk);
    counter = true; // no ram this frame
    c.hold = false; c.dash = false;
  }
  const dist = steer(d, target, c, aim);
  if (risk > 0 && chase) {
    // swing wide around it: push the steering sideways while we are still behind it
    tmp.subVectors(chase.pos, d.pos);
    if (tmp.length() < 4) { c.dir.z += Math.sign(d.pos.z - chase.pos.z || 1) * 0.9; c.dir.x -= Math.sign(ownGoalX) * 0.2; if (c.dir.lengthSq() > 1) c.dir.normalize(); }
  }
  if (chase && aim > 0.55 && !counter) {
    tmp.subVectors(chase.pos, d.pos).normalize();
    const closing = tmp.x * d.vel.x + tmp.z * d.vel.z;
    // a clearing guard winds up a charged ram on the enemy keeper
    if (job === 'clear' && chase.role === 'guard' && d.canCharge && !chase.charging && aim > 0.75) {
      if (dist < 9 && dist > 4 && d.charge < 0.7) c.hold = true;
      else if (d.charging) { c.dash = true; c.dashPower = d.charge; c.dashDir = chase.pos.clone().sub(d.pos).normalize(); }
    } else if (dist < 5.5 && closing > 3) c.dash = true;
  }
  useSkillAI(d, v, aim, keeperOf(v.foes, theirGoal));
}

function wantUlt(d: Drone, v: TeamView): boolean {
  if (d.ult < 100) return false;
  const near = v.foes.filter((f) => !f.fallen && f.pos.distanceTo(d.pos) < 9).length;
  switch (d.faction.id) {
    case 'cat': return d.balance > 55;
    case 'bird': return near >= 2 || (d.role === 'striker' && v.foes.some((f) => f.braced && f.pos.distanceTo(d.pos) < 9));
    case 'shiba': return near >= 1 && (d.role === 'striker' ? Math.abs(d.pos.x - ARENA.goalX * v.attackSign) < 14 : true);
    case 'hamster': return v.mates.some((m) => m.fallen) || v.mates.reduce((a, m) => a + m.balance, 0) > 150;
  }
}
