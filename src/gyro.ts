import * as THREE from 'three';

/**
 * Turns the phone's real-world heading into camera yaw deltas.
 * Uses the full device orientation (not just alpha) so it works in landscape.
 */
export class Gyro {
  private enabled = false;
  private last: number | null = null;
  private pending = 0;
  private q = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private back = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  private screenQ = new THREE.Quaternion();
  private zee = new THREE.Vector3(0, 0, 1);
  private fwd = new THREE.Vector3();
  available = typeof DeviceOrientationEvent !== 'undefined';

  constructor() {
    addEventListener('deviceorientation', (e) => this.onOrient(e));
  }

  /** Must be called from a tap (iOS asks for permission). Resolves false if refused. */
  async enable(): Promise<boolean> {
    this.last = null;
    this.pending = 0;
    const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (typeof DOE.requestPermission === 'function') {
      try {
        if ((await DOE.requestPermission()) !== 'granted') return (this.enabled = false);
      } catch {
        return (this.enabled = false);
      }
    }
    return (this.enabled = true);
  }

  disable() { this.enabled = false; this.last = null; }

  /** Yaw change since the previous call, in radians (left turn positive). */
  consume() { const p = this.pending; this.pending = 0; return p; }

  private onOrient(e: DeviceOrientationEvent) {
    if (!this.enabled || e.alpha == null || e.beta == null || e.gamma == null) return;
    const d = THREE.MathUtils.DEG2RAD;
    this.euler.set(e.beta * d, e.alpha * d, -e.gamma * d, 'YXZ');
    this.q.setFromEuler(this.euler).multiply(this.back);
    const orient = (screen.orientation?.angle ?? 0) * d;
    this.q.multiply(this.screenQ.setFromAxisAngle(this.zee, -orient));
    this.fwd.set(0, 0, -1).applyQuaternion(this.q);
    if (Math.hypot(this.fwd.x, this.fwd.z) < 0.2) return; // phone flat: heading undefined
    const h = Math.atan2(this.fwd.x, this.fwd.z);
    if (this.last !== null) {
      const dh = Math.atan2(Math.sin(h - this.last), Math.cos(h - this.last));
      if (Math.abs(dh) < 0.5) this.pending += dh; // ignore glitches
    }
    this.last = h;
  }
}
