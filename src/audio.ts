/** Tiny WebAudio synth so the prototype has feedback without any sound files. */
let ctx: AudioContext | null = null;

export function unlockAudio() {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
}

function tone(freq: number, dur: number, type: OscillatorType, vol: number, when = 0, slide = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + when;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

export const sfx = {
  hit(power: number) { tone(140 + power * 6, 0.12, 'triangle', Math.min(0.35, 0.06 + power * 0.012), 0, -80); },
  dash() { tone(300, 0.15, 'sawtooth', 0.05, 0, 400); },
  skill() { tone(520, 0.1, 'square', 0.06); tone(780, 0.14, 'square', 0.05, 0.08); },
  fall() { tone(500, 0.5, 'triangle', 0.15, 0, -420); },
  respawn() { tone(400, 0.1, 'sine', 0.1); tone(600, 0.12, 'sine', 0.1, 0.1); },
  goal() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, 'square', 0.08, i * 0.11)); },
  whistle() { tone(1900, 0.35, 'sine', 0.12); tone(2100, 0.25, 'sine', 0.08, 0.05); },
  beep(high = false) { tone(high ? 880 : 440, 0.15, 'sine', 0.1); },
};
