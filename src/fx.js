// MPK Jam — effects for the six free knobs (K1 K2 K3 K5 K6 K7).
// Master effects are a Web Audio chain after the synth. "Keys …" / "Pads …" effects are MIDI
// controllers sent to the synth channels, so they only touch that part.
// Every effect has a neutral value: at that value it does nothing, so unassigned effects stay silent.

export const FX = [
  // id, name, group, neutral
  ["none", "— None —", "", 0],
  ["lowpass", "Low-pass filter", "Master", 127],
  ["highpass", "High-pass filter", "Master", 0],
  ["resonance", "Filter resonance", "Master", 0],
  ["reverb", "Reverb", "Master", 0],
  ["delay", "Delay", "Master", 0],
  ["delayTime", "Delay time", "Master", 50],
  ["feedback", "Delay feedback", "Master", 45],
  ["drive", "Distortion", "Master", 0],
  ["crush", "Bitcrusher", "Master", 0],
  ["chorus", "Chorus", "Master", 0],
  ["phaser", "Phaser", "Master", 0],
  ["tremolo", "Tremolo", "Master", 0],
  ["autopan", "Auto-pan", "Master", 0],
  ["rate", "Modulation speed", "Master", 40],
  ["master", "Master volume", "Master", 110],
  ["balance", "Keys / Pads balance", "Master", 64],
  ["keysBright", "Keys brightness", "Keys", 64],
  ["keysReso", "Keys resonance", "Keys", 64],
  ["keysAttack", "Keys attack", "Keys", 64],
  ["keysRelease", "Keys release", "Keys", 64],
  ["keysVibrato", "Keys vibrato", "Keys", 0],
  ["keysReverb", "Keys reverb send", "Keys", 40],
  ["keysChorus", "Keys chorus send", "Keys", 0],
  ["padsReverb", "Pads reverb send", "Pads", 40],
  ["padsBright", "Pads brightness", "Pads", 64],
].map(([id, name, group, neutral]) => ({ id, name, group, neutral }));
export const FX_BY_ID = Object.fromEntries(FX.map((f) => [f.id, f]));

// MIDI controller effects: [target part, CC number]
const MIDI_FX = {
  keysBright: ["keys", 74], keysReso: ["keys", 71], keysAttack: ["keys", 73], keysRelease: ["keys", 72],
  keysVibrato: ["keys", 1], keysReverb: ["keys", 91], keysChorus: ["keys", 93],
  padsReverb: ["pads", 91], padsBright: ["pads", 74],
};

export function createFx(ctx) {
  const input = ctx.createGain(), output = ctx.createGain();
  const v = Object.fromEntries(FX.map((f) => [f.id, f.neutral]));
  const n01 = (x) => x / 127;
  const smooth = (param, val) => param.setTargetAtTime(val, ctx.currentTime, 0.03);

  // modulation source shared by chorus, phaser, tremolo and auto-pan
  const lfo = ctx.createOscillator(); lfo.type = "sine"; lfo.start();

  const drive = ctx.createWaveShaper(); drive.oversample = "2x";
  const crush = ctx.createWaveShaper();
  const hp = ctx.createBiquadFilter(); hp.type = "highpass";
  const lp = ctx.createBiquadFilter(); lp.type = "lowpass";

  // phaser: dry + 4 swept all-pass stages
  const phIn = ctx.createGain(), phOut = ctx.createGain(), phWet = ctx.createGain(); phWet.gain.value = 0;
  const phDepth = ctx.createGain(); phDepth.gain.value = 600;
  let last = phIn;
  for (let i = 0; i < 4; i++) {
    const ap = ctx.createBiquadFilter(); ap.type = "allpass"; ap.frequency.value = 700 + i * 350; ap.Q.value = 0.7;
    lfo.connect(phDepth); phDepth.connect(ap.frequency);
    last.connect(ap); last = ap;
  }
  phIn.connect(phOut); last.connect(phWet); phWet.connect(phOut);

  // chorus: dry + slowly wobbling short delay
  const chIn = ctx.createGain(), chOut = ctx.createGain(), chWet = ctx.createGain(); chWet.gain.value = 0;
  const chDelay = ctx.createDelay(0.1); chDelay.delayTime.value = 0.018;
  const chDepth = ctx.createGain(); chDepth.gain.value = 0.004;
  lfo.connect(chDepth); chDepth.connect(chDelay.delayTime);
  chIn.connect(chOut); chIn.connect(chDelay); chDelay.connect(chWet); chWet.connect(chOut);

  // tremolo and auto-pan
  const trem = ctx.createGain(), tremDepth = ctx.createGain(); tremDepth.gain.value = 0;
  lfo.connect(tremDepth); tremDepth.connect(trem.gain);
  const pan = ctx.createStereoPanner(), panDepth = ctx.createGain(); panDepth.gain.value = 0;
  lfo.connect(panDepth); panDepth.connect(pan.pan);

  const post = ctx.createGain(), master = ctx.createGain();

  // delay and reverb are sends, so they add a tail without thinning the dry sound
  const dSend = ctx.createGain(); dSend.gain.value = 0;
  const dly = ctx.createDelay(2), fb = ctx.createGain(), dTone = ctx.createBiquadFilter();
  dTone.type = "lowpass"; dTone.frequency.value = 5000;
  dSend.connect(dly); dly.connect(dTone); dTone.connect(fb); fb.connect(dly); dTone.connect(master);
  const rSend = ctx.createGain(); rSend.gain.value = 0;
  const conv = ctx.createConvolver(); conv.buffer = impulse(ctx, 2.8, 2.6);
  rSend.connect(conv); conv.connect(master);

  input.connect(drive); drive.connect(crush); crush.connect(hp); hp.connect(lp); lp.connect(phIn);
  phOut.connect(chIn); chOut.connect(trem); trem.connect(pan); pan.connect(post);
  post.connect(master); master.connect(output);
  // reverb and delay are only wired in while in use (a sleeping convolver costs CPU for nothing);
  // they are unplugged a few seconds after being turned off so their tail can ring out
  const sendOn = new Map([[rSend, false], [dSend, false]]), sendOff = new Map();
  function useSend(node, on) {
    clearTimeout(sendOff.get(node));
    if (on && !sendOn.get(node)) { post.connect(node); sendOn.set(node, true); }
    else if (!on && sendOn.get(node)) sendOff.set(node, setTimeout(() => { post.disconnect(node); sendOn.set(node, false); }, 6000));
  }

  const apply = {
    lowpass: (x) => smooth(lp.frequency, 60 * Math.pow(20000 / 60, n01(x))),
    highpass: (x) => smooth(hp.frequency, 10 * Math.pow(6000 / 10, n01(x))),
    resonance: (x) => { const q = 0.7 + n01(x) * 14; smooth(lp.Q, q); smooth(hp.Q, q); },
    reverb: (x) => { useSend(rSend, x > 0); smooth(rSend.gain, n01(x) * 0.9); },
    delay: (x) => { useSend(dSend, x > 0); smooth(dSend.gain, n01(x) * 0.7); },
    delayTime: (x) => smooth(dly.delayTime, 0.05 + n01(x) * 0.95),
    feedback: (x) => smooth(fb.gain, n01(x) * 0.85),
    drive: (x) => { drive.curve = x ? driveCurve(1 + n01(x) * 60) : null; },
    crush: (x) => { crush.curve = x ? crushCurve(Math.round(16 - n01(x) * 14)) : null; },
    chorus: (x) => smooth(chWet.gain, n01(x) * 0.8),
    phaser: (x) => smooth(phWet.gain, n01(x) * 0.9),
    tremolo: (x) => { smooth(tremDepth.gain, n01(x) * 0.5); smooth(trem.gain, 1 - n01(x) * 0.5); },
    autopan: (x) => smooth(panDepth.gain, n01(x)),
    rate: (x) => smooth(lfo.frequency, 0.08 * Math.pow(10 / 0.08, n01(x))),
    master: (x) => smooth(master.gain, Math.pow(n01(x) / (110 / 127), 2)),
  };
  for (const id in apply) apply[id](v[id]);

  let midiOut = null;   // (part, cc, value) => void — set by the app
  return {
    input, output,
    value: (id) => v[id],
    set(id, x) {
      x = Math.max(0, Math.min(127, Math.round(x)));
      v[id] = x;
      if (apply[id]) apply[id](x);
      else if (MIDI_FX[id] && midiOut) midiOut(MIDI_FX[id][0], MIDI_FX[id][1], x);
    },
    reset(id) { if (id !== "none") this.set(id, FX_BY_ID[id].neutral); },
    onMidi(fn) { midiOut = fn; },
    // MIDI effects must be re-sent after a sound change (program change can reset controllers)
    resend(part) { for (const id in MIDI_FX) if (MIDI_FX[id][0] === part && v[id] !== FX_BY_ID[id].neutral && midiOut) midiOut(part, MIDI_FX[id][1], v[id]); },
  };
}

function driveCurve(k) {
  const n = 2048, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i * 2) / n - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)) / (1 + k * 0.02); }
  return c;
}
function crushCurve(bits) {
  const n = 4096, c = new Float32Array(n), steps = Math.pow(2, bits) / 2;
  for (let i = 0; i < n; i++) { const x = (i * 2) / n - 1; c[i] = Math.round(x * steps) / steps; }
  return c;
}
function impulse(ctx, seconds, decay) {
  const len = Math.floor(ctx.sampleRate * seconds), b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return b;
}
