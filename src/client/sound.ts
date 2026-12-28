/**
 * Pops, synthesised. No audio files: the sound is built from noise and a short
 * sine, which keeps the bundle tiny and lets the pitch track how taut the
 * bubble was. Browsers refuse to start audio before a gesture, so the context
 * is created lazily on the first tap.
 */

let ctx: AudioContext | null = null;
let muted = false;

const audio = () => {
  if (!ctx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
};

export const setMuted = (value: boolean) => {
  muted = value;
};

export const isMuted = () => muted;

const noiseBuffer = (c: AudioContext, seconds: number) => {
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * seconds), c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    // decaying white noise — the film tearing
    data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  }
  return buf;
};

/**
 * A pop. `tension` (0-1) is how full the bubble was: a taut bubble snaps
 * higher and tighter, a slack one gives a duller flap.
 */
export const playPop = (tension: number) => {
  if (muted) return;
  const c = audio();
  if (!c) return;

  const t = c.currentTime;
  const tn = Math.min(1, Math.max(0, tension));

  const noise = c.createBufferSource();
  noise.buffer = noiseBuffer(c, 0.06);

  const band = c.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = 1100 + tn * 1900;
  band.Q.value = 1.1 + tn * 1.4;

  const crack = c.createGain();
  crack.gain.setValueAtTime(0.0001, t);
  crack.gain.exponentialRampToValueAtTime(0.32 + tn * 0.2, t + 0.004);
  crack.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);

  noise.connect(band).connect(crack).connect(c.destination);

  // the hollow 'thock' of the air leaving
  const thock = c.createOscillator();
  thock.type = 'sine';
  thock.frequency.setValueAtTime(260 + tn * 230, t);
  thock.frequency.exponentialRampToValueAtTime(90 + tn * 50, t + 0.09);

  const body = c.createGain();
  body.gain.setValueAtTime(0.0001, t);
  body.gain.exponentialRampToValueAtTime(0.2 + tn * 0.1, t + 0.006);
  body.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);

  thock.connect(body).connect(c.destination);

  /*
   * The crinkle tail. This is the bit that makes it bubble wrap rather than a
   * UI click: after the snap you hear the slack film pucker up, quiet and
   * high and gone in a tenth of a second.
   */
  const crinkle = c.createBufferSource();
  crinkle.buffer = noiseBuffer(c, 0.12);

  const high = c.createBiquadFilter();
  high.type = 'highpass';
  high.frequency.value = 3200;

  const tail = c.createGain();
  tail.gain.setValueAtTime(0.0001, t + 0.03);
  tail.gain.exponentialRampToValueAtTime(0.06 + tn * 0.05, t + 0.05);
  tail.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);

  crinkle.connect(high).connect(tail).connect(c.destination);

  noise.start(t);
  crinkle.start(t + 0.03);
  thock.start(t);
  thock.stop(t + 0.12);
};

/** A burst: lower, louder, wetter. Something has gone wrong. */
export const playBurst = () => {
  if (muted) return;
  const c = audio();
  if (!c) return;

  const t = c.currentTime;

  const noise = c.createBufferSource();
  noise.buffer = noiseBuffer(c, 0.3);

  const band = c.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.setValueAtTime(900, t);
  band.frequency.exponentialRampToValueAtTime(180, t + 0.26);
  band.Q.value = 0.8;

  const gain = c.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.5, t + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);

  noise.connect(band).connect(gain).connect(c.destination);

  const drop = c.createOscillator();
  drop.type = 'triangle';
  drop.frequency.setValueAtTime(220, t);
  drop.frequency.exponentialRampToValueAtTime(48, t + 0.24);

  const dropGain = c.createGain();
  dropGain.gain.setValueAtTime(0.0001, t);
  dropGain.gain.exponentialRampToValueAtTime(0.3, t + 0.01);
  dropGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);

  drop.connect(dropGain).connect(c.destination);

  noise.start(t);
  drop.start(t);
  drop.stop(t + 0.28);
};

/** A clean sheet cleared: a short rising figure, not a fanfare. */
export const playClear = () => {
  if (muted) return;
  const c = audio();
  if (!c) return;

  const t = c.currentTime;
  [0, 0.09, 0.18].forEach((offset, i) => {
    const osc = c.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = [523.25, 659.25, 783.99][i]!;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t + offset);
    g.gain.exponentialRampToValueAtTime(0.16, t + offset + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.34);
    osc.connect(g).connect(c.destination);
    osc.start(t + offset);
    osc.stop(t + offset + 0.36);
  });
};

/** A short tick in the hand, where the device allows it. */
export const buzz = (ms: number) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // vibration is a nicety; never let it break a pop
  }
};
