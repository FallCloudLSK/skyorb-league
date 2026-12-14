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
  private altCharge = false; // finger pulled right off the altitude slider: charging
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
    // Floating joystick: the whole lower-left of the screen is the stick's touch area, so a left thumb that
    // lands a little off the drawn stick still steers instead of turning the camera. A touch near the drawn
    // stick uses it where it is; a touch further away moves the stick under the thumb until it lifts.
    const zone = document.getElementById('joy-zone')!;
    const joyEl = document.getElementById('joy')!;
    const knob = document.getElementById('joy-knob')!;
    let cx = 0, cy = 0, rad = 60;
    const setJoy = (e: PointerEvent) => {
      let x = (e.clientX - cx) / rad, y = (e.clientY - cy) / rad;
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      this.joy.x = x; this.joy.y = y;
      knob.style.transform = `translate(${x * rad * 0.62}px, ${y * rad * 0.62}px)`;
    };
    zone.addEventListener('pointerdown', (e) => {
      if (this.joy.id !== -1) return;
      e.preventDefault();
      joyEl.style.transform = '';
      const r = joyEl.getBoundingClientRect();
      rad = r.width / 2;
      cx = r.left + rad; cy = r.top + rad;
      if (Math.hypot(e.clientX - cx, e.clientY - cy) > rad * 1.5) {
        // float: keep the stick fully on screen
        const nx = Math.max(rad + 4, Math.min(innerWidth - rad - 4, e.clientX));
        const ny = Math.max(rad + 4, Math.min(innerHeight - rad - 4, e.clientY));
        joyEl.style.transform = `translate(${nx - cx}px, ${ny - cy}px)`;
        cx = nx; cy = ny;
      }
      this.joy.id = e.pointerId;
      capture(zone, e);
      joyEl.classList.add('on');
      setJoy(e);
    });
    zone.addEventListener('pointermove', (e) => { if (e.pointerId === this.joy.id) setJoy(e); });
    const joyEnd = (e: PointerEvent) => {
      if (e.pointerId !== this.joy.id) return;
      this.joy = { x: 0, y: 0, id: -1 };
      knob.style.transform = '';
      joyEl.style.transform = '';
      joyEl.classList.remove('on');
    };
    zone.addEventListener('pointerup', joyEnd);
    zone.addEventListener('pointercancel', joyEnd);

    // altitude slider: finger position above/below the middle sets climb/descent; springs back on release.
    // Pulling the finger out to the right arms a charge (same as holding dash) while altitude keeps working:
    // let go to fire it, slide back onto the slider to cancel it.
    const alt = document.getElementById('alt')!;
    const altKnob = document.getElementById('alt-knob')!;
    let altId = -1;
    const setAlt = (e: PointerEvent) => {
      const r = alt.getBoundingClientRect();
      let v = ((r.top + r.height / 2) - e.clientY) / (r.height / 2 - 14);
      v = Math.max(-1, Math.min(1, v));
      if (Math.abs(v) < 0.12) v = 0; // small dead zone around the middle
      this.touchAlt = v;
      const out = e.clientX - r.right; // how far the finger is past the slider's right edge
      if (!this.altCharge && out > ALT_ARM) { this.altCharge = true; alt.classList.add('armed'); }
      else if (this.altCharge && out < ALT_DISARM) { this.altCharge = false; alt.classList.remove('armed'); this.pressed.add('DashCancel'); }
      const sx = Math.max(0, Math.min(ALT_ARM + 10, out + r.width / 2 - 6));
      altKnob.style.transform = `translate(${sx}px, ${-v * (r.height / 2 - 22)}px)`;
    };
    alt.addEventListener('pointerdown', (e) => { e.preventDefault(); altId = e.pointerId; capture(alt, e); alt.classList.add('on'); setAlt(e); });
    alt.addEventListener('pointermove', (e) => { if (e.pointerId === altId) setAlt(e); });
    const altEnd = (e: PointerEvent) => {
      if (e.pointerId !== altId) return;
      if (this.altCharge) this.pressed.add('DashUp');
      altId = -1; this.touchAlt = 0; this.altCharge = false;
      altKnob.style.transform = ''; alt.classList.remove('on', 'armed');
    };
    alt.addEventListener('pointerup', altEnd);
    alt.addEventListener('pointercancel', (e) => { if (e.pointerId === altId) this.altCharge = false; altEnd(e); });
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
      dashHeld: !!(k('KeyF') || k('KeyJ') || this.touchDash || this.altCharge || (this.camDrag.id !== -1 && this.camDrag.mouse && this.camDrag.moved < 6)),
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

/** px past the slider's right edge that arms a charge, and the point (closer in) that cancels it */
const ALT_ARM = 34, ALT_DISARM = 10;

function capture(el: Element, e: PointerEvent) {
  try { el.setPointerCapture(e.pointerId); } catch { /* synthetic or already-released pointer */ }
}

function THREE_clamp(v: number) { return Math.max(-1, Math.min(1, v)); }
