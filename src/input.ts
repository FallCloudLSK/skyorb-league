/** Keyboard + mouse + touch input, merged into one per-frame snapshot. */
export interface InputFrame {
  mx: number; // strafe -1..1 (right +)
  mz: number; // forward -1..1
  up: number; // -1..1
  camDelta: number; // radians to rotate the camera this frame
  dashHeld: boolean; // dash fires on release; holding charges a power dash
  dashCancel: boolean; // a mouse press turned into a camera drag
  dashUp: boolean; // the dash button/key was released this frame
  skill: boolean;
  ult: boolean;
  toStriker: boolean;
  toGuard: boolean;
  track: boolean;
  tactic: boolean;
  tacticPick: number; // 0 none, 1 attack, 2 balanced, 3 defend, 4 press
  pause: boolean;
  camInputRecent: boolean;
}

export class Input {
  private keys = new Set<string>();
  private pressed = new Set<string>();
  private joy = { x: 0, y: 0, id: -1 };
  private camDrag = { id: -1, x: 0, moved: 0, mouse: false };
  private touchDash = false;
  private camAccum = 0;
  private lastCamInput = -99;
  private touchAlt = 0; // altitude slider -1..1
  isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

  constructor(canvas: HTMLCanvasElement) {
    addEventListener('keydown', (e) => {
      // typing in the nickname / feedback boxes must not drive the drone or be swallowed
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (['Tab', 'Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'KeyF' || e.code === 'KeyJ') this.pressed.add('DashUp');
    });
    addEventListener('blur', () => this.keys.clear());

    // Camera drag (mouse or finger on empty screen); a short mouse click = dash.
    canvas.addEventListener('pointerdown', (e) => {
      if (this.camDrag.id !== -1) return;
      this.camDrag = { id: e.pointerId, x: e.clientX, moved: 0, mouse: e.pointerType === 'mouse' && e.button === 0 };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.camDrag.id) return;
      const dx = e.clientX - this.camDrag.x;
      this.camDrag.x = e.clientX;
      if (this.camDrag.mouse && this.camDrag.moved < 6 && this.camDrag.moved + Math.abs(dx) >= 6) this.pressed.add('DashCancel');
      this.camDrag.moved += Math.abs(dx);
      this.camAccum -= dx * 0.006;
      this.lastCamInput = performance.now();
    });
    const endDrag = (e: PointerEvent) => {
      if (e.pointerId !== this.camDrag.id) return;
      if (this.camDrag.mouse && this.camDrag.moved < 6) this.pressed.add('DashUp');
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

    // altitude slider: finger position above/below the middle sets climb/descent; springs back on release
    const alt = document.getElementById('alt')!;
    const altKnob = document.getElementById('alt-knob')!;
    let altId = -1;
    const setAlt = (e: PointerEvent) => {
      const r = alt.getBoundingClientRect();
      let v = ((r.top + r.height / 2) - e.clientY) / (r.height / 2 - 14);
      v = Math.max(-1, Math.min(1, v));
      if (Math.abs(v) < 0.12) v = 0; // small dead zone around the middle
      this.touchAlt = v;
      altKnob.style.transform = `translateY(${-v * (r.height / 2 - 22)}px)`;
    };
    alt.addEventListener('pointerdown', (e) => { e.preventDefault(); altId = e.pointerId; capture(alt, e); alt.classList.add('on'); setAlt(e); });
    alt.addEventListener('pointermove', (e) => { if (e.pointerId === altId) setAlt(e); });
    const altEnd = (e: PointerEvent) => {
      if (e.pointerId !== altId) return;
      altId = -1; this.touchAlt = 0; altKnob.style.transform = ''; alt.classList.remove('on');
    };
    alt.addEventListener('pointerup', altEnd);
    alt.addEventListener('pointercancel', altEnd);
    const tap = (id: string, code: string) => {
      document.getElementById(id)!.addEventListener('pointerdown', (e) => { e.preventDefault(); this.pressed.add(code); });
    };
    const dash = document.getElementById('btn-dash')!;
    dash.addEventListener('pointerdown', (e) => { e.preventDefault(); capture(dash, e); this.touchDash = true; });
    const dashOff = () => { if (this.touchDash) this.pressed.add('DashUp'); this.touchDash = false; };
    dash.addEventListener('pointerup', dashOff);
    dash.addEventListener('pointercancel', dashOff);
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
    const up = THREE_clamp(k('Space') + k('ArrowUp') + this.touchAlt - k('ShiftLeft') - k('ShiftRight') - k('KeyC') - k('ArrowDown'));
    const keyCam = (k('ArrowLeft') - k('ArrowRight')) * 2.2 * dt;
    if (keyCam) this.lastCamInput = performance.now();
    const camDelta = this.camAccum + keyCam;
    this.camAccum = 0;
    const frame: InputFrame = {
      mx, mz, up, camDelta,
      dashHeld: !!(k('KeyF') || k('KeyJ') || this.touchDash || (this.camDrag.id !== -1 && this.camDrag.mouse && this.camDrag.moved < 6)),
      dashCancel: p('DashCancel'),
      dashUp: p('DashUp'),
      skill: p('KeyQ', 'KeyK', 'TouchSkill'),
      ult: p('KeyR', 'KeyL', 'TouchUlt'),
      toStriker: p('KeyE', 'TouchStriker'),
      toGuard: p('Tab', 'TouchGuard'),
      track: p('KeyV', 'TouchTrack'),
      tactic: p('KeyT', 'TouchTactic'),
      tacticPick: p('Digit1') ? 1 : p('Digit2') ? 2 : p('Digit3') ? 3 : p('Digit4') ? 4 : 0,
      pause: p('Escape', 'KeyP'),
      camInputRecent: performance.now() - this.lastCamInput < 1800,
    };
    this.pressed.clear();
    return frame;
  }
}

function capture(el: Element, e: PointerEvent) {
  try { el.setPointerCapture(e.pointerId); } catch { /* synthetic or already-released pointer */ }
}

function THREE_clamp(v: number) { return Math.max(-1, Math.min(1, v)); }
