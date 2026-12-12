import * as THREE from 'three';
import { ARENA, Tactic } from './config';
import type { Control, Drone } from './drone';

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();

export interface TeamView {
  mates: Drone[];
  foes: Drone[];
  attackSign: 1 | -1; // +1 attacks the +x goal
  tactic: Tactic;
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

export function thinkStriker(d: Drone, v: TeamView, aim: number) {
  const c = d.ai;
  c.dash = false; c.skill = false; c.ult = wantUlt(d, v);
  const s = v.attackSign;
  const gx = ARENA.goalX * s;
  const behind = (d.pos.x - gx) * s > -0.5;
  const lateral = Math.hypot(d.pos.y - ARENA.goalY, d.pos.z);
  const target = new THREE.Vector3();
  if (behind) {
    // came out the back or got knocked behind: loop round the side
    target.set(gx - s * 8, ARENA.goalY, d.pos.z >= 0 ? 7 : -7);
  } else if ((d.pos.x - gx) * s > -7 && lateral < 1.0) {
    target.set(gx + s * 4, ARENA.goalY, 0); // commit through the ring
    const facingGoal = d.vel.x * s > 2;
    if (facingGoal && aim > 0.7) c.dash = true;
    if (facingGoal && d.faction.id === 'shiba' && (d.pos.x - gx) * s < -4) c.skill = true;
  } else {
    target.set(gx - s * 6, ARENA.goalY, 0); // line up in front
  }
  const dist = steer(d, target, c, aim);
  if (!behind) avoid(d, v.foes, c);
  if (d.faction.id === 'bird' && dist > 14) c.skill = true;
  if (d.faction.id === 'hamster' && d.balance > 55) c.skill = true;
  if (d.faction.id === 'cat' && v.foes.some((f) => !f.fallen && f.pos.distanceTo(d.pos) < 3.5 && f.vel.clone().sub(d.vel).dot(f.pos.clone().sub(d.pos)) < -20)) c.skill = true;
}

export function thinkGuard(d: Drone, v: TeamView, aim: number) {
  const c = d.ai;
  c.dash = false; c.skill = false; c.ult = wantUlt(d, v);
  const s = v.attackSign;
  const ownGoalX = -ARENA.goalX * s;
  const foeStriker = v.foes.find((f) => f.role === 'striker')!;
  const myStriker = v.mates.find((m) => m.role === 'striker')!;
  const defend = v.tactic === 'defend' || (v.tactic === 'balanced' && d.slot === 1);
  const target = new THREE.Vector3();
  let chase: Drone | null = null;

  if (defend) {
    // keeper: sit on our ring and mirror their striker's line; lunge only when it is right there
    const keeperSpot = new THREE.Vector3(ownGoalX + s * (d.slot === 2 ? 6 : 1.0), ARENA.goalY, 0);
    if (!foeStriker.fallen && foeStriker.pos.distanceTo(keeperSpot) < 3.2) chase = foeStriker;
    else {
      target.copy(keeperSpot);
      if (!foeStriker.fallen) {
        target.z = THREE.MathUtils.clamp(foeStriker.pos.z * 0.25, -0.6, 0.6);
        target.y = ARENA.goalY + THREE.MathUtils.clamp((foeStriker.pos.y - ARENA.goalY) * 0.25, -0.6, 0.6);
      }
    }
  } else {
    // escort: hit whichever enemy is closest to our striker, else hunt their striker
    let best = 1e9;
    for (const f of v.foes) {
      if (f.fallen) continue;
      const dd = f.pos.distanceTo(myStriker.pos);
      if (dd < best) { best = dd; chase = f; }
    }
    if (myStriker.fallen && !foeStriker.fallen) chase = foeStriker;
    // our striker closing on their ring: knock their keeper out of the way
    const theirGoal = ARENA.goalX * s;
    if (!myStriker.fallen && Math.abs(myStriker.pos.x - theirGoal) < 14) {
      const keeper = v.foes.filter((f) => !f.fallen && f.role === 'guard')
        .sort((a, b) => Math.abs(a.pos.x - theirGoal) - Math.abs(b.pos.x - theirGoal))[0];
      if (keeper && Math.abs(keeper.pos.x - theirGoal) < 4) chase = keeper;
    }
    // their striker is in our half: drop the escort job and hunt it
    if (!foeStriker.fallen && foeStriker.pos.x * s < 0) chase = foeStriker;
    if (!chase) target.set(0, ARENA.goalY, 0);
  }
  if (chase) target.copy(chase.pos).addScaledVector(chase.vel, 0.25);
  const dist = steer(d, target, c, aim);
  if (chase && dist < 5.5 && aim > 0.55) {
    tmp.subVectors(chase.pos, d.pos).normalize();
    if (tmp.x * d.vel.x + tmp.z * d.vel.z > 3) c.dash = true;
  }
  if (d.faction.id === 'cat' && chase && dist < 4) c.skill = true;
  if (d.faction.id === 'hamster' && v.mates.some((m) => !m.fallen && m.balance > 50 && m.pos.distanceTo(d.pos) < 8)) c.skill = true;
  if (d.faction.id === 'bird' && dist > 16) c.skill = true;
  if (d.faction.id === 'shiba' && chase && dist > 6 && dist < 9) c.skill = true;
}

function wantUlt(d: Drone, v: TeamView): boolean {
  if (d.ult < 100 || d.ultUses <= 0) return false;
  const near = v.foes.filter((f) => !f.fallen && f.pos.distanceTo(d.pos) < 9).length;
  switch (d.faction.id) {
    case 'cat': return d.balance > 55;
    case 'bird': return near >= 2;
    case 'shiba': return d.role === 'striker' ? Math.abs(d.pos.x - ARENA.goalX * v.attackSign) < 22 : near >= 1;
    case 'hamster': return v.mates.some((m) => m.fallen) || v.mates.reduce((a, m) => a + m.balance, 0) > 150;
  }
}
