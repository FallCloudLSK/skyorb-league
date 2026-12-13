/**
 * Move effects: charge-up aura, dash / power-shot / sidestep trails, and the repair hologram
 * that stands at a fallen drone's respawn point while it is being fixed.
 */
import * as THREE from 'three';
import { DRONE_R } from './config';
import type { Drone } from './drone';

// ---------------------------------------------------------------- trails
/** dash = cyan-white streak, power = gold-to-red flame, side = violet after-image */
export const TRAIL_COLORS = { dash: new THREE.Color(0x8ff3ff), power: new THREE.Color(0xffb020), side: new THREE.Color(0xc07cff) };
const MAX_PTS = 900;

export class Trails {
  readonly points: THREE.Points;
  private pos = new Float32Array(MAX_PTS * 3);
  private col = new Float32Array(MAX_PTS * 3);
  private life = new Float32Array(MAX_PTS); // remaining seconds
  private max = new Float32Array(MAX_PTS);
  private size = new Float32Array(MAX_PTS);
  private alpha = new Float32Array(MAX_PTS);
  private sizeAttr = new Float32Array(MAX_PTS);
  private next = 0;
  private last = new Map<Drone, THREE.Vector3>();
  private tmp = new THREE.Vector3();

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    g.setAttribute('psize', new THREE.BufferAttribute(this.sizeAttr, 1));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexColors: true,
      uniforms: { scale: { value: 400 } },
      vertexShader: `attribute float alpha; attribute float psize; varying vec3 vC; varying float vA; uniform float scale;
        void main() { vC = color; vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = psize * scale / -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying vec3 vC; varying float vA;
        void main() { vec2 p = gl_PointCoord - 0.5; float d = length(p); if (d > 0.5) discard;
          float a = smoothstep(0.5, 0.0, d); gl_FragColor = vec4(vC * (0.6 + a), a * vA); }`,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
  }

  setViewport(h: number) { (this.points.material as THREE.ShaderMaterial).uniforms.scale.value = h * 0.6; }

  private emit(p: THREE.Vector3, c: THREE.Color, life: number, size: number) {
    const i = this.next;
    this.next = (this.next + 1) % MAX_PTS;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.col.set([c.r, c.g, c.b], i * 3);
    this.life[i] = life; this.max[i] = life; this.size[i] = size;
  }

  /** Called every step for every flying drone: lays points along the path while a move is active. */
  track(d: Drone) {
    const prev = this.last.get(d);
    const kind = d.fallen ? null : d.power > 0 ? 'power' : d.dodge > 0 ? 'side' : d.dashTime > 0 ? 'dash' : null;
    if (!kind || !prev) { this.last.set(d, (prev ?? new THREE.Vector3()).copy(d.pos)); return; }
    const c = TRAIL_COLORS[kind];
    const dist = prev.distanceTo(d.pos);
    const n = Math.min(12, Math.ceil(dist / 0.22));
    for (let k = 1; k <= n; k++) {
      this.tmp.lerpVectors(prev, d.pos, k / n);
      if (kind === 'power') {
        // a hotter core plus an orange-red outer flame, bigger with more charge
        const lv = 1 + d.powerLevel;
        this.emit(this.tmp, c, 0.45, 0.9 * lv);
        this.tmp.x += (Math.random() - 0.5) * 0.5; this.tmp.y += (Math.random() - 0.5) * 0.5; this.tmp.z += (Math.random() - 0.5) * 0.5;
        this.emit(this.tmp, FLAME, 0.6, 0.7 * lv);
      } else if (kind === 'side') this.emit(this.tmp, c, 0.35, 1.1);
      else this.emit(this.tmp, c, 0.3, 0.7);
    }
    prev.copy(d.pos);
  }

  forget(d: Drone) { this.last.delete(d); }

  update(dt: number) {
    for (let i = 0; i < MAX_PTS; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.life[i] -= dt;
      const k = Math.max(0, this.life[i] / this.max[i]);
      this.alpha[i] = k * 0.9;
      this.sizeAttr[i] = this.size[i] * (0.4 + k * 0.6);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
    g.attributes.alpha.needsUpdate = true;
    g.attributes.psize.needsUpdate = true;
  }
}
const FLAME = new THREE.Color(0xff4a1a);

// ---------------------------------------------------------------- charge aura
/** Rings that shrink into the drone and sparks drawn inward while it charges; flashes white when full. */
export class ChargeAura {
  readonly group = new THREE.Group();
  private rings: THREE.Mesh[] = [];
  private sparks: THREE.Points;
  private sparkSeed: Float32Array;
  private t = 0;

  constructor(color: number) {
    for (let i = 0; i < 3; i++) {
      const r = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 6, 40),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      r.rotation.x = Math.PI / 2;
      this.rings.push(r);
      this.group.add(r);
    }
    const n = 24;
    this.sparkSeed = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) this.sparkSeed.set([Math.random() * Math.PI * 2, Math.random() * 2 - 1, Math.random()], i * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.sparks = new THREE.Points(g, new THREE.PointsMaterial({
      color: 0xffffff, size: 0.16, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.group.add(this.sparks);
    this.group.visible = false;
  }

  update(d: Drone, dt: number) {
    const on = d.charging && !d.fallen && d.charge > 0.02;
    this.group.visible = on;
    if (!on) return;
    this.t += dt;
    this.group.position.copy(d.pos);
    const full = d.charge >= 0.999;
    const speed = 1.2 + d.charge * 2.2;
    this.rings.forEach((r, i) => {
      const ph = (this.t * speed + i / 3) % 1; // 0 = outer, 1 = at the shell
      const rad = DRONE_R * (2.6 - ph * 1.5);
      r.scale.setScalar(rad);
      r.position.y = (i - 1) * 0.35 * (1 - ph);
      const m = r.material as THREE.MeshBasicMaterial;
      m.opacity = Math.sin(ph * Math.PI) * (0.35 + d.charge * 0.6);
      m.color.set(full ? 0xffffff : d.faction.color);
    });
    const a = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < a.count; i++) {
      const ang = this.sparkSeed[i * 3], y = this.sparkSeed[i * 3 + 1], off = this.sparkSeed[i * 3 + 2];
      const ph = (this.t * speed * 1.3 + off) % 1;
      const r = DRONE_R * (2.4 - ph * 1.4);
      a.setXYZ(i, Math.cos(ang + this.t) * r, y * r * 0.6, Math.sin(ang + this.t) * r);
    }
    a.needsUpdate = true;
    const sm = this.sparks.material as THREE.PointsMaterial;
    sm.opacity = 0.4 + d.charge * 0.6;
    sm.size = full ? 0.26 + Math.sin(this.t * 30) * 0.06 : 0.16;
  }
}

// ---------------------------------------------------------------- repair hologram
const holoVert = `varying vec3 vW; varying vec3 vN; varying vec3 vV;
  void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
    vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`;
const holoFrag = `uniform vec3 color; uniform float time; uniform float fill; uniform float baseY; uniform float height;
  varying vec3 vW; varying vec3 vN; varying vec3 vV;
  void main() {
    float lines = step(0.55, fract(vW.y * 9.0 - time * 1.5));          // moving scan lines
    float rim = pow(1.0 - abs(dot(normalize(vN), vV)), 2.0);              // bright outline
    float h = (vW.y - baseY) / height;                                   // 0 bottom .. 1 top
    float done = step(h, fill);                                          // repaired part, from the bottom up
    float sweep = smoothstep(0.06, 0.0, abs(h - fill));                  // bright line at the repair front
    float a = (0.10 + lines * 0.22 + rim * 0.5) * (0.35 + done * 0.65) + sweep * 0.8;
    a *= 0.85 + 0.15 * sin(time * 40.0);                                 // flicker
    gl_FragColor = vec4(mix(color, vec3(1.0), sweep * 0.7 + rim * 0.2), a);
  }`;

export class RepairHolo {
  readonly group = new THREE.Group();
  private mat: THREE.ShaderMaterial;
  private base: THREE.Mesh;

  constructor(d: Drone) {
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { color: { value: new THREE.Color(d.faction.color) }, time: { value: 0 }, fill: { value: 0 }, baseY: { value: 0 }, height: { value: DRONE_R * 2 } },
      vertexShader: holoVert, fragmentShader: holoFrag,
    });
    const body = d.body.clone(true);
    body.rotation.set(0, d.team === 0 ? Math.PI / 2 : -Math.PI / 2, 0);
    body.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = this.mat; });
    const shell = new THREE.Mesh(new THREE.SphereGeometry(DRONE_R, 28, 18), this.mat);
    this.group.add(body, shell);
    // projector pad under the hologram
    this.base = new THREE.Mesh(new THREE.RingGeometry(DRONE_R * 0.7, DRONE_R * 1.15, 40),
      new THREE.MeshBasicMaterial({ color: d.faction.color, transparent: true, opacity: 0.5, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.base.rotation.x = -Math.PI / 2;
    this.base.position.y = -DRONE_R * 1.15;
    this.group.add(this.base);
    this.group.visible = false;
  }

  /** progress 0..1 (repair done); visible only while repairing. */
  update(at: THREE.Vector3, visible: boolean, progress: number, t: number) {
    this.group.visible = visible;
    if (!visible) return;
    this.group.position.copy(at);
    this.group.position.y += Math.sin(t * 2) * 0.08;
    const u = this.mat.uniforms;
    u.time.value = t; u.fill.value = progress; u.baseY.value = this.group.position.y - DRONE_R; u.height.value = DRONE_R * 2;
    this.group.rotation.y += 0.01;
    this.base.scale.setScalar(1 + Math.sin(t * 6) * 0.05);
  }
}
