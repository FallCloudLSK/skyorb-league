/** Keyboard + mouse + touch input, merged into one per-frame snapshot. */
export interface InputFrame {
  mx: number; // strafe -1..1 (right +)
  mz: number; // forward -1..1
  up: number; // -1..1
  camDelta: number; // radians to rotate the camera this frame
  dash: boolean;
  skill: boolean;
  ult: boolean;
  toStriker: boolean;
  toGuard: boolean;
  track: boolean;
  tactic: boolean;
  tacticPick: number; // 0 none, 1 attack, 2 balanced, 3 defend
  pause: boolean;
  camInputRecent: boolean;
}

export class Input {
  private keys = new Set<string>();
  private pressed = new Set<string>();
  private joy = { x: 0, y: 0, id: -1 };
  private camDrag = { id: -1, x: 0, moved: 0 };
  private camAccum = 0;
  private lastCamInput = -99;
  private touchUp = 0;
  private touchDown = 0;
  isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

  constructor(canvas: HTMLCanvasElement) {
    addEventListener('keydown', (e) => {
      if (['Tab', 'Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    // Camera drag (mouse or finger on empty screen); a short mouse click = dash.
    canvas.addEventListener('pointerdown', (e) => {
      if (this.camDrag.id !== -1) return;
      this.camDrag = { id: e.pointerId, x: e.clientX, moved: 0 };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.camDrag.id) return;
      const dx = e.clientX - this.camDrag.x;
      this.camDrag.x = e.clientX;
      this.camDrag.moved += Math.abs(dx);
      this.camAccum -= dx * 0.006;
      this.lastCamInput = performance.now();
    });
    const endDrag = (e: PointerEvent) => {
      if (e.pointerId !== this.camDrag.id) return;
      if (e.pointerType === 'mouse' && this.camDrag.moved < 6) this.pressed.add('MouseDash');
      this.camDrag.id = -1;
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.bindTouchUI();
  }

  private bindTouchUI() {
    const joyEl = document.getElementById('joy')!;
    const knob = document.getElementById('joy-knob')!;
    const setJoy = (e: PointerEvent) => {
      const r = joyEl.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      let x = (e.clientX - cx) / (r.width / 2), y = (e.clientY - cy) / (r.height / 2);
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      this.joy.x = x; this.joy.y = y;
      knob.style.transform = `translate(${x * 40}px, ${y * 40}px)`;
    };
    joyEl.addEventListener('pointerdown', (e) => { this.joy.id = e.pointerId; joyEl.setPointerCapture(e.pointerId); setJoy(e); });
    joyEl.addEventListener('pointermove', (e) => { if (e.pointerId === this.joy.id) setJoy(e); });
    const joyEnd = (e: PointerEvent) => {
      if (e.pointerId !== this.joy.id) return;
      this.joy = { x: 0, y: 0, id: -1 };
      knob.style.transform = '';
    };
    joyEl.addEventListener('pointerup', joyEnd);
    joyEl.addEventListener('pointercancel', joyEnd);

    const hold = (id: string, set: (v: number) => void) => {
      const el = document.getElementById(id)!;
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.setPointerCapture(e.pointerId); set(1); el.classList.add('on'); });
      const off = () => { set(0); el.classList.remove('on'); };
      el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off);
    };
    hold('btn-up', (v) => (this.touchUp = v));
    hold('btn-down', (v) => (this.touchDown = v));
    const tap = (id: string, code: string) => {
      document.getElementById(id)!.addEventListener('pointerdown', (e) => { e.preventDefault(); this.pressed.add(code); });
    };
    tap('btn-dash', 'TouchDash');
    tap('btn-skill', 'TouchSkill');
    tap('btn-ult', 'TouchUlt');
    tap('btn-striker', 'TouchStriker');
    tap('btn-guard', 'TouchGuard');
    tap('btn-track', 'TouchTrack');
    tap('btn-tactic', 'TouchTactic');
  }

  read(dt: number): InputFrame {
    const k = (c: string) => (this.keys.has(c) ? 1 : 0);
    const p = (...c: string[]) => c.some((x) => this.pressed.has(x));
    let mx = k('KeyD') - k('KeyA');
    let mz = k('KeyW') - k('KeyS');
    if (this.joy.id !== -1) { mx += this.joy.x; mz -= this.joy.y; }
    const l = Math.hypot(mx, mz);
    if (l > 1) { mx /= l; mz /= l; }
    const up = THREE_clamp(k('Space') + k('ArrowUp') + this.touchUp - k('ShiftLeft') - k('ShiftRight') - k('KeyC') - k('ArrowDown') - this.touchDown);
    const keyCam = (k('ArrowLeft') - k('ArrowRight')) * 2.2 * dt;
    if (keyCam) this.lastCamInput = performance.now();
    const camDelta = this.camAccum + keyCam;
    this.camAccum = 0;
    const frame: InputFrame = {
      mx, mz, up, camDelta,
      dash: p('KeyF', 'KeyJ', 'MouseDash', 'TouchDash'),
      skill: p('KeyQ', 'KeyK', 'TouchSkill'),
      ult: p('KeyR', 'KeyL', 'TouchUlt'),
      toStriker: p('KeyE', 'TouchStriker'),
      toGuard: p('Tab', 'TouchGuard'),
      track: p('KeyV', 'TouchTrack'),
      tactic: p('KeyT', 'TouchTactic'),
      tacticPick: p('Digit1') ? 1 : p('Digit2') ? 2 : p('Digit3') ? 3 : 0,
      pause: p('Escape', 'KeyP'),
      camInputRecent: performance.now() - this.lastCamInput < 1800,
    };
    this.pressed.clear();
    return frame;
  }
}

function THREE_clamp(v: number) { return Math.max(-1, Math.min(1, v)); }
