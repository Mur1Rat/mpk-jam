import { WorkletSynthesizer } from "spessasynth_lib";
import LIB from "./library.json";
import { FX, FX_BY_ID, createFx } from "./fx.js";

const $ = (s) => document.querySelector(s);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const kits = LIB.kits;
const keys = LIB.keys.map(([name, cat, bank, preset]) => ({ name, cat, bank, preset }));
const numbered = (list, i) => `${i + 1}. ${list[i].name}`;

// ---------------------------------------------------------------- settings
const store = (() => { try { return window.localStorage; } catch { return null; } })();
const S = Object.assign({
  kit: 0, keys: 0, drumCh: 10, keysCh: 1, drumCC: 73, keysCC: 77, learned: false,
  drumVol: 100, keysVol: 95, mode: "step", endless: true,
  fxSide: [0, 0, 0, 0, 0, 0],
}, (() => { try { return JSON.parse(store?.getItem("mpkjam2") || "{}"); } catch { return {}; } })());
delete S.fx;
const save = () => { try { store?.setItem("mpkjam2", JSON.stringify(S)); } catch {} };

// ---------------------------------------------------------------- audio
let ctx = null, synth = null, fx = null, ready = false, starting = null;
const padChannel = new Array(16).fill(1), padNote = new Array(16).fill(36), padOneShot = new Array(16).fill(true);
const KEYS_CH = 0;

function startAudio() {
  if (!starting) starting = boot();
  return starting;
}

async function boot() {
  setStatus("Loading sound engine…", "wait");
  ctx = new AudioContext({ latencyHint: "interactive" });
  try {
    await ctx.audioWorklet.addModule("processor.js");
  } catch {
    try {
      const blob = new Blob([window.PROCESSOR_SRC || ""], { type: "text/javascript" });
      await ctx.audioWorklet.addModule(URL.createObjectURL(blob));
    } catch {
      await ctx.audioWorklet.addModule("data:text/javascript;base64," + btoa(unescape(encodeURIComponent(window.PROCESSOR_SRC || ""))));
    }
  }
  synth = new WorkletSynthesizer(ctx);
  fx = createFx(ctx);
  synth.connect(fx.input);
  fx.output.connect(ctx.destination);
  setupViz();
  fx.onMidi((part, cc, val) => {
    if (!ready) return;
    if (part === "keys") synth.controllerChange(KEYS_CH, cc, val);
    else new Set(padChannel).forEach((c) => synth.controllerChange(c, cc, val));
  });
  await synth.isReady;

  window.SF2_PARTS = window.SF2_PARTS || [];
  for (let i = 1; i <= 3; i++) {
    setStatus(`Loading sounds… ${i}/3`, "wait");
    await new Promise((res, rej) => {
      const sc = document.createElement("script");
      sc.src = `sounds-${i}.js`;
      sc.onload = res; sc.onerror = () => rej(new Error("sounds-" + i));
      document.head.appendChild(sc);
    });
  }
  const bin = atob(window.SF2_PARTS.join(""));
  window.SF2_PARTS = null;
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  await synth.soundBankManager.addSoundBank(u8.buffer, "main");
  synth.addNewChannel();
  synth.addNewChannel();
  await new Promise((r) => setTimeout(r, 300));
  ready = true;
  applyAllFx();
  applyKit(S.kit);
  applyKeys(S.keys);
  $("#start").hidden = true;
  setStatus("Sound ready", "ok");
}

const chan = (i) => synth?.midiChannels?.[i];

function paintVol() {
  for (const id of ["drumVol", "keysVol"]) { const el = $("#" + id); el.style.setProperty("--p", (el.value / 127) * 100 + "%"); }
}
function setVolume() {
  paintVol();
  if (!ready) return;
  // K3 side B: balance between keys and pads (64 = even)
  const bal = typeof fxVal !== "undefined" ? fxVal.balance : 64;
  const keysMul = Math.min(1, (127 - bal) / 63), padsMul = Math.min(1, bal / 64);
  synth.controllerChange(KEYS_CH, 7, Math.round(S.keysVol * keysMul));
  for (let c = 1; c < 18; c++) synth.controllerChange(c, 7, Math.round(S.drumVol * padsMul));
}

// Changing a sound never sends "all notes off": held / latched / arpeggiated notes keep playing
// and the next notes simply use the new sound.
function applyKit(i) {
  S.kit = (i + kits.length) % kits.length; save();
  const kit = kits[S.kit];
  const map = new Map();
  kit.pads.forEach(([bank, preset, note], p) => {
    const key = bank + ":" + preset;
    if (!map.has(key)) map.set(key, map.size + 1);
    padChannel[p] = map.get(key);
    padNote[p] = note;
    padOneShot[p] = bank === 128 && !kit.noteOff;
  });
  if (ready) {
    for (const [key, ch] of map) {
      const [bank, preset] = key.split(":").map(Number);
      chan(ch)?.setDrums(bank === 128);
      if (bank !== 128) synth.controllerChange(ch, 0, bank);
      synth.programChange(ch, preset);
    }
    setVolume();
    fx?.resend("pads");
  }
  wheels.drums.set(S.kit);
  renderPads();
}

function applyKeys(i) {
  S.keys = (i + keys.length) % keys.length; save();
  const k = keys[S.keys];
  if (ready) {
    chan(KEYS_CH)?.setDrums(false);
    synth.controllerChange(KEYS_CH, 0, k.bank);
    synth.programChange(KEYS_CH, k.preset);
    setVolume();
    fx?.resend("keys");
  }
  wheels.keys.set(S.keys);
}

// Every started note is remembered with the exact channel/note it used, so the release always matches
// even if the kit, the octave or the on-screen keyboard changed while it was held.
const padHeld = new Array(16).fill(null), padSafety = new Array(16).fill(0);
function padOn(p, vel = 110) {
  if (p < 0 || p > 15) return;
  flashPad(p);
  if (!ready) return;
  const ch = padChannel[p], note = padNote[p], oneShot = padOneShot[p];
  synth.noteOn(ch, note, vel);
  padHeld[p] = { ch, note, oneShot };
  // one-shot drums are never released by the pad; send a late release anyway so nothing can ring forever
  clearTimeout(padSafety[p]);
  if (oneShot) padSafety[p] = setTimeout(() => synth.noteOff(ch, note), 8000);
}
function padOff(p) {
  if (!ready || p < 0 || p > 15) return;
  const h = padHeld[p]; if (!h) return;
  padHeld[p] = null;
  if (!h.oneShot) synth.noteOff(h.ch, h.note);
}
const keyCount = new Map();                     // note -> how many sources hold it (MPK, mouse, PC keys)
function keyOn(n, vel = 100) {
  if (n < 0 || n > 127) return;
  if (ready) synth.noteOn(KEYS_CH, n, vel);
  keyCount.set(n, (keyCount.get(n) || 0) + 1);
  markKey(n, true);
}
function keyOff(n, fromMpk = false) {
  if (n < 0 || n > 127) return;
  const c = (keyCount.get(n) || 0) - 1;
  if (c > 0 && !fromMpk) { keyCount.set(n, c); return; }   // the MPK's own note-off always releases
  keyCount.delete(n);
  if (ready) synth.noteOff(KEYS_CH, n);
  markKey(n, false);
}
// Panic: release everything (MPK unplugged, window lost focus with keys down, or Esc).
function allNotesOff(hard = false) {
  ptrNotes.clear(); pcNotes.clear();
  for (const n of [...keyCount.keys()]) { keyCount.delete(n); markKey(n, false); if (ready) synth.noteOff(KEYS_CH, n); }
  padHeld.fill(null);
  if (!ready) return;
  synth.controllerChange(KEYS_CH, 64, 0);       // sustain pedal up
  try { synth.stopAll(hard); } catch {
    for (let c = 0; c < 16; c++) { synth.controllerChange(c, 123, 0); if (hard) synth.controllerChange(c, 120, 0); }
  }
}
const ptrNotes = new Map(), pcNotes = new Map();

// ---------------------------------------------------------------- wheel picker
// A vertical list where the selected item always sits in the middle row.
// While browsing (knob, arrows, mouse wheel) it scrolls live; the sound changes when browsing stops.
const COMMIT_MS = 380;
// Phone (touch screen, small side ≤ 600 px) gets the compact landscape layout; everything else the desktop one.
const isMobile = () => matchMedia("(pointer: coarse)").matches && Math.min(innerWidth, innerHeight) <= 600;
const allWheels = [];
function detectLayout() {
  const m = isMobile(), root = document.documentElement;
  root.classList.toggle("mobile", m);
  // which side the iPhone's notch is on in landscape (90 = turned left → notch on the left)
  const ang = (screen.orientation && typeof screen.orientation.angle === "number") ? screen.orientation.angle : (window.orientation || 0);
  root.classList.toggle("notch-left", ang === 90);
  root.classList.toggle("notch-right", ang === 270 || ang === -90);
  allWheels.forEach((w) => w.redraw());
  try { FX_PAIRS.forEach((_, i) => drawSlot(i)); } catch {}       // FX knobs use a different shape on phones
}
function makeWheel(el, list, accent, onCommit) {
  let ROW = 46, VISIBLE = 5;                       // desktop: 5 rows visible
  const HALF = 3;                                  // rows rendered on each side (one extra for the slide)
  function geom() {
    if (document.documentElement.classList.contains("mobile")) {
      VISIBLE = 5; ROW = Math.max(24, Math.floor(el.clientHeight / 5));
    } else { VISIBLE = 5; ROW = 46; }
    el.style.setProperty("--row", ROW + "px");
    el.style.setProperty("--lens", ROW * Math.floor(VISIBLE / 2) + "px");
  }
  const n = list.length;
  el.innerHTML = `<div class="track"></div><div class="lens"></div>`;
  const track = el.querySelector(".track");
  let shown = 0, committed = -1, timer = null;

  // Circular: row i-3 .. i+3 around the current item, so the list wraps end <-> start.
  function render(i) {
    let html = "";
    for (let k = -HALF; k <= HALF; k++) {
      const j = (((i + k) % n) + n) % n;
      const it = list[j];
      html += `<div class="row${k === 0 ? " cur" : ""}${j === 0 ? " first" : ""}" data-i="${j}" data-k="${k}"><i>${j + 1}</i><b>${esc(it.name)}</b><em>${esc(it.cat)}</em></div>`;
    }
    track.innerHTML = html;
  }

  function draw(i, dir) {
    geom();
    render(i);
    shown = i;
    el.classList.toggle("pending", shown !== committed);
    const base = (Math.floor(VISIBLE / 2) - HALF) * ROW;     // centre row sits in the middle slot
    if (dir) {
      track.style.transition = "none";
      track.style.transform = `translateY(${base + Math.sign(dir) * ROW}px)`;
      void track.offsetHeight;
      track.style.transition = "transform .12s ease-out";
    } else track.style.transition = "none";
    track.style.transform = `translateY(${base}px)`;
  }

  // Wrapping from the last item to the first (or back) needs a few extra clicks, so you notice it.
  const RESIST = 4;
  let push = 0, pushTimer = null;
  function resist(d) {
    const atEdge = (d > 0 && shown === n - 1) || (d < 0 && shown === 0);
    if (!atEdge) { push = 0; el.classList.remove("edge"); return true; }
    push += Math.sign(d);
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { push = 0; el.classList.remove("edge"); }, 700);
    el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump", "edge");
    el.dataset.edge = d > 0 ? "End of list · keep turning to wrap to the start" : "Start of list · keep turning to wrap to the end";
    if (Math.abs(push) >= RESIST) { push = 0; el.classList.remove("edge"); return true; }
    return false;
  }

  const api = {
    redraw() { draw(shown, 0); },
    get index() { return shown; },
    set(i) { committed = i; clearTimeout(timer); draw(i, 0); },
    browse(i, dir = 0) {
      i = ((i % n) + n) % n;
      draw(i, dir);
      clearTimeout(timer);
      timer = setTimeout(() => { if (shown !== committed) onCommit(shown); }, COMMIT_MS);
    },
    step(d) {
      const dir = Math.sign(d);
      for (let k = 0; k < Math.abs(d); k++) {
        if (!resist(dir)) return;
        api.browse(shown + dir, dir);
      }
    },
  };

  // touch: swipe up/down to scroll the list
  let swipe = null, swiped = false;
  el.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    swipe = { y: e.clientY, acc: 0 }; swiped = false;
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointermove", (e) => {
    if (!swipe) return;
    swipe.acc += swipe.y - e.clientY; swipe.y = e.clientY;
    const unit = ROW * 0.7;
    while (swipe.acc > unit) { swipe.acc -= unit; api.step(1); swiped = true; }
    while (swipe.acc < -unit) { swipe.acc += unit; api.step(-1); swiped = true; }
  });
  const endSwipe = () => { swipe = null; };
  el.addEventListener("pointerup", endSwipe);
  el.addEventListener("pointercancel", endSwipe);
  el.style.touchAction = "none";

  track.addEventListener("click", (e) => {
    if (swiped) { swiped = false; return; }
    const r = e.target.closest(".row");
    if (!r) return;
    startAudio();
    const k = +r.dataset.k;
    if (k === 0) return;
    api.step(k);
  });
  let wheelAcc = 0;
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    wheelAcc += e.deltaY;
    while (wheelAcc > 40) { wheelAcc -= 40; api.step(1); }
    while (wheelAcc < -40) { wheelAcc += 40; api.step(-1); }
  }, { passive: false });
  allWheels.push(api);
  return api;
}

detectLayout();
let layoutTimer = 0;
window.addEventListener("resize", () => { clearTimeout(layoutTimer); layoutTimer = setTimeout(detectLayout, 120); });
window.addEventListener("orientationchange", () => { clearTimeout(layoutTimer); layoutTimer = setTimeout(detectLayout, 200); });
const wheels = {
  drums: makeWheel($("#kitWheel"), kits, "red", (i) => applyKit(i)),
  keys: makeWheel($("#keysWheel"), keys, "blue", (i) => applyKeys(i)),
};

// ---------------------------------------------------------------- MIDI
let midi = null, mpkOut = null, knobsRelative = false, setupDone = false;

// iPhone MIDI browsers add Web MIDI through their own add-on, which can arrive a moment after the page
// loads, can hang on the SysEx request and may hand back port lists that are not real Maps.
// So: wait for the API, give each request a time limit, and read port lists in any shape.
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
function portList(m, owner) {
  if (!m) return [];
  try {
    // older Web MIDI (used by some iPhone MIDI browsers): inputs() / outputs() are functions returning an array
    if (typeof m === "function") return portList(m.call(owner));
    if (Array.isArray(m)) return m;
    // "Web MIDI Browser" (iOS): a Map look-alike whose values() is not a real JS iterator, but forEach works
    if (typeof m.forEach === "function") { const a = []; m.forEach((v) => a.push(v)); return a; }
    if (typeof m.values === "function") {
      const it = m.values();
      if (it && typeof it[Symbol.iterator] === "function") return [...it];
      const a = []; for (let r = it.next(); r && !r.done; r = it.next()) a.push(r.value); return a;
    }
    return Object.values(m);
  } catch { return []; }
}
async function startMidi() {
  for (let t = 0; !navigator.requestMIDIAccess && t < 30; t++) await new Promise((r) => setTimeout(r, 100));
  if (!navigator.requestMIDIAccess) { setMidiState("This browser has no MIDI support (use Chrome or Edge)", false); return; }
  setMidiState("Connecting to MIDI…", false);
  try { midi = await withTimeout(navigator.requestMIDIAccess({ sysex: true }), 4000); }
  catch {
    try { midi = await withTimeout(navigator.requestMIDIAccess(), 6000); }
    catch (e) { setMidiState(e && e.message === "timeout" ? "MIDI did not answer — reload the page" : "MIDI permission denied", false); return; }
  }
  try { midi.onstatechange = bindMidi; } catch {}
  try { midi.addEventListener?.("statechange", bindMidi); } catch {}
  bindMidi();
  // some add-ons fill the port list a little later
  setTimeout(bindMidi, 800); setTimeout(bindMidi, 2500);
}
let hadInput = false, midiPoll = 0, midiShape = "";
// a message can arrive through onmidimessage and addEventListener both; handle it once
let lastMsg = null;
function onMidiOnce(e) { if (e === lastMsg) return; lastMsg = e; onMidi(e); }
function bindMidi() {
  try {
    const ins = portList(midi.inputs, midi), outs = portList(midi.outputs, midi);
    midiShape = `inputs:${typeof midi.inputs}${midi.inputs && midi.inputs.constructor ? "/" + midi.inputs.constructor.name : ""} n=${ins.length}`;
    const found = [];
    for (const input of ins) {
      if (input._mpkBound !== onMidi) {
        input.onmidimessage = onMidiOnce;
        try { input.addEventListener?.("midimessage", onMidiOnce); } catch {}
        try { input._mpkBound = onMidi; } catch {}
        try { input.open?.(); } catch {}
      }
      found.push(input.name || "MIDI input");
    }
    const live = ins.some((i) => i.state !== "disconnected");
    if (hadInput && !live) allNotesOff(false);         // MPK unplugged: let everything fade out
    hadInput = live;
    const mpk = found.find((n) => /mpk/i.test(n));
    setMidiState(mpk || (found.length ? found.join(", ") : `No MIDI device (${midiShape})`), !!found.length);
    $("#midiState").title = midiShape;
    // keep looking every 2 s while nothing is found (some add-ons never send a "connected" event)
    clearTimeout(midiPoll);
    if (!found.length) midiPoll = setTimeout(bindMidi, 2000);
    const out = outs.find((o) => /mpk/i.test(o.name || "")) || null;
    if (out !== mpkOut) { mpkOut = out; setupDone = false; knobsRelative = false; setupTries = 0; }
    if (mpkOut && !setupDone) setupKnobs();
    updateKnobState();
  } catch (e) {
    setMidiState("MIDI error: " + (e && e.message || e), false);
  }
}

// ---- One-time knob setup (MPK mini mk3). Reads the MPK's live "RAM" settings and writes them back
// with only K4 and K8 switched to relative mode, so they turn endlessly. Nothing else is changed and
// nothing is sent while you play. Stored programs 1-8 are untouched; unplugging the MPK resets it.
// Byte layout from github.com/tsmetana/mpk3-settings.
let setupTries = 0;
const SCREEN_TITLE = "MPKJam by Murat";       // 15 characters, fits the screen without scrolling
function putText(buf, off, text) { for (let i = 0; i < 16; i++) buf[off + i] = i < text.length ? text.charCodeAt(i) & 0x7f : 32; }
let sysexBlocked = false, lastProgram = null;
// Demo: put any text (16 characters max) on the MPK screen. Sends the same live settings again with only
// the program name changed, so the knobs stay endless. Note: the MPK may reset latch/arp when it gets this.
function sendScreenText() {
  const el = $("#oledText"), msg = $("#oledMsg");
  const text = el.value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").replace(/İ/g, "I")
    .replace(/[^\x20-\x7e]/g, "?").slice(0, 16);
  if (!mpkOut) { msg.textContent = "MPK is not connected."; return; }
  if (!lastProgram) { msg.textContent = "MPK settings not read yet — try again in a few seconds."; rearmKnobs(); return; }
  const b = lastProgram.slice();
  putText(b, 8, text);
  try { mpkOut.send(b); lastProgram = b; msg.textContent = `Sent: "${text}"`; }
  catch { msg.textContent = "Could not send — the browser blocks MIDI SysEx access."; }
}
function setupKnobs() {
  if (!mpkOut || setupDone || setupTries > 6) { updateKnobState(); return; }
  setupTries++;
  try { mpkOut.send([0xf0, 0x47, 0x7f, 0x49, 0x66, 0x00, 0x01, 0x00, 0xf7]); sysexBlocked = false; }
  catch { sysexBlocked = true; updateKnobState(); return; }   // no sysex permission
  updateKnobState();
  setTimeout(() => { if (!setupDone) setupKnobs(); }, 1200);
}
// Re-arm the setup (e.g. the MPK was replugged and forgot relative mode).
function rearmKnobs() { setupDone = false; knobsRelative = false; setupTries = 0; setupKnobs(); }
function onSysex(d) {
  if (d.length < 240 || d[1] !== 0x47 || d[3] !== 0x49 || d[4] !== 0x67 || setupDone) return;
  setupDone = true;
  const k4 = 152, k8 = 232;                      // "mode" byte of knob 4 and knob 8 (0 = absolute, 1 = relative)
  if (!S.learned && d[k4 + 1] && d[k8 + 1] && d[k4 + 1] !== d[k8 + 1]) { S.drumCC = d[k4 + 1]; S.keysCC = d[k8 + 1]; save(); renderSettings(); updateHint(); }
  const b = Array.from(d);
  b[2] = 0x7f; b[4] = 0x64; b[5] = 0x01; b[6] = 0x76; b[7] = 0x00;
  b[k4] = 1; b[k8] = 1;
  FX_KNOBS.forEach((k, i) => {                    // free knobs: endless too, named after their effect
    const m = 92 + 20 * (k - 1);
    if (d[m + 1]) knobCC[k] = d[m + 1];
    b[m] = 1;
    putText(b, m + 4, (FX_SHORT[FX_PAIRS[i][0]] + "/" + FX_SHORT[FX_PAIRS[i][1]]).slice(0, 16));
  });
  putText(b, 8, SCREEN_TITLE);               // program name shown on the MPK screen (fixed)
  putText(b, k4 + 4, "Drum Kit");          // K4 name
  putText(b, k8 + 4, "Keys Sound");         // K8 name
  lastProgram = b.slice();
  try { mpkOut.send(b); knobsRelative = true; } catch { sysexBlocked = true; }
  updateHint(); updateKnobState();
}

function onMidi(e) {
  const d = e.data, st = d[0] & 0xf0, ch = (d[0] & 0x0f) + 1;
  if (d[0] === 0xf0) return onSysex(d);
  if (d[0] > 0xf0) return;
  if (st === 0xb0) {
    const cc = d[1], v = d[2];
    $("#lastcc").textContent = `CC ${cc} = ${v} (channel ${ch})`;
    if (learnTarget) {
      if (cc !== 1 && cc !== 64) { S[learnTarget] = cc; S.learned = true; learnTarget = null; save(); renderSettings(); updateHint(); }
      return;
    }
    if (cc === S.drumCC) return knob("drums", v);
    if (cc === S.keysCC) return knob("keys", v);
    const slot = FX_KNOBS.findIndex((k) => knobCC[k] === cc);
    if (slot >= 0) return fxKnob(slot, v);
  }
  if (ch === S.drumCh) {
    if (st === 0x90 && d[2] > 0) padOn(d[1] - 36, d[2]);
    else if (st === 0x80 || (st === 0x90 && d[2] === 0)) padOff(d[1] - 36);
    return;
  }
  if (ch === S.keysCh || st === 0xe0 || st === 0xb0) {
    if (st === 0x90 && d[2] > 0) keyOn(d[1], d[2]);
    else if (st === 0x80 || (st === 0x90 && d[2] === 0)) keyOff(d[1], true);
    else if (ready && st === 0xe0) synth.pitchWheel(KEYS_CH, (d[2] << 7) | d[1]);
    else if (ready && st === 0xb0) synth.controllerChange(KEYS_CH, d[1], d[2]);
  }
}

// Knobs. Endless (relative) mode: each click is +1 / -1, no limits, the list wraps around.
// Without it the MPK sends 0..127 and stops at the ends, so browsing stops there too.
function relDelta(v) {                // two's complement (1..63 = +, 65..127 = -) or 64-offset (65 = +1, 63 = -1)
  if (v === 64 || v === 0) return 0;
  if (v >= 48 && v <= 80) return v - 64;
  return v < 64 ? v : v - 128;
}
const lastKnob = { drums: -1, keys: -1 }, accum = { drums: 0, keys: 0 };
const STEP = 3;
// Knob speed: list rows per knob click. Below 1 = slower and more controlled (0.5 = one row per two clicks).
const KNOB_SPEED = 0.55, relAcc = { drums: 0, keys: 0 };
// The knob's data tells which mode the MPK is really in, so a lost flag heals itself:
//  - an absolute knob never sends the same value twice in a row and passes through mid values (9..55, 73..119)
//  - a relative knob repeats small values (1, 1, 1 or 127, 127 or 65, 65)
const prevVal = { drums: -1, keys: -1 }, sameCount = { drums: 0, keys: 0 }, absHits = { drums: 0, keys: 0 };
function detectMode(which, v) {
  sameCount[which] = v === prevVal[which] ? sameCount[which] + 1 : 0;
  prevVal[which] = v;
  const small = v <= 8 || v >= 120 || (v >= 56 && v <= 72);
  if (!knobsRelative && small && sameCount[which] >= 2) { knobsRelative = true; updateHint(); updateKnobState(); }
  if (!small) absHits[which]++; else absHits[which] = 0;
  if (knobsRelative && absHits[which] >= 3) { absHits[which] = 0; lastKnob[which] = v; rearmKnobs(); updateHint(); }
}
function knob(which, v) {
  const w = wheels[which];
  const n = which === "drums" ? kits.length : keys.length;
  detectMode(which, v);
  if (knobsRelative) {
    const d = relDelta(v);
    if (!d) return;
    if (Math.sign(d) !== Math.sign(relAcc[which])) relAcc[which] = 0;    // direction change: respond at once
    relAcc[which] += Math.sign(d) * Math.min(3, Math.abs(d)) * KNOB_SPEED;
    const steps = Math.trunc(relAcc[which]);
    if (steps) { relAcc[which] -= steps; w.step(steps); }
    return;
  }
  const last = lastKnob[which];
  lastKnob[which] = v;
  if (last < 0) return;
  accum[which] += v - last;
  let d = 0;
  while (accum[which] >= STEP) { accum[which] -= STEP; d++; }
  while (accum[which] <= -STEP) { accum[which] += STEP; d--; }
  if (d) w.step(d);
}

// ---------------------------------------------------------------- pads & keyboard
// Both pad banks are always shown: Bank A on top, Bank B below. The MPK doesn't report its Bank A/B
// button, so the bank you last played a pad from is shown as active and the other one as inactive.
let padBank = 0;
function renderPads() {
  const k = kits[S.kit];
  const bank = (b) => {
    const order = [4, 5, 6, 7, 0, 1, 2, 3].map((i) => b * 8 + i);   // top row 5-8, bottom row 1-4, as on the MPK
    return `<div class="bank" data-b="${b}"><div class="bl">Bank ${b ? "B" : "A"}</div><div class="grid">${order.map((p) =>
      `<button class="pad" data-p="${p}"><span>${(p % 8) + 1}</span>${esc(k.pads[p][3])}</button>`).join("")}</div></div>`;
  };
  $("#pads").innerHTML = bank(0) + bank(1);
  markBank();
  $("#pads").querySelectorAll(".pad").forEach((b) => {
    b.addEventListener("pointerdown", async () => { await startAudio(); padOn(+b.dataset.p); });
    b.addEventListener("pointerup", () => padOff(+b.dataset.p));
  });
}
function markBank() {
  $("#pads").querySelectorAll(".bank").forEach((el) => el.classList.toggle("on", +el.dataset.b === padBank));
}
function flashPad(p) {
  const b = p >= 8 ? 1 : 0;
  if (b !== padBank) { padBank = b; markBank(); }
  const el = $(`.pad[data-p="${p}"]`);
  if (!el) return;
  el.classList.remove("hit"); void el.offsetWidth; el.classList.add("hit");
}

// The on-screen keyboard shows the same 25 notes as the MPK. When the MPK's Oct -/+ is used the incoming
// notes move out of range, and the picture shifts with them (the label shows the octave).
let kbStart = 48;
const KB_LEN = 25, PC_KEYS = "awsedftgyhujkolp";
const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const noteName = (n) => NOTE[n % 12] + (Math.floor(n / 12) - 1);
const downNotes = new Set();
function renderKeyboard() {
  const black = [1, 3, 6, 8, 10];
  let w = "", b = "", wi = 0;
  for (let n = kbStart; n < kbStart + KB_LEN; n++) {
    if (black.includes(n % 12)) b += `<button class="bk" data-n="${n}" style="left:calc(${wi} * var(--kw) - var(--bw) / 2)"></button>`;
    else { w += `<button class="wk" data-n="${n}">${n % 12 === 0 ? `<s>${noteName(n)}</s>` : ""}</button>`; wi++; }
  }
  $("#kb").innerHTML = w + b;
  $("#kb").style.setProperty("--whites", wi);
  const oct = (kbStart - 48) / 12;
  $("#octLabel").textContent = `K8 · ${noteName(kbStart)}–${noteName(kbStart + KB_LEN - 1)} · Octave ${oct > 0 ? "+" + oct : oct}`;
  $("#kb").querySelectorAll("button").forEach((el) => {
    el.addEventListener("pointerdown", async (e) => {
      const n = +el.dataset.n;
      if (ptrNotes.has(e.pointerId)) keyOff(ptrNotes.get(e.pointerId));
      ptrNotes.set(e.pointerId, n);
      await startAudio();
      if (ptrNotes.get(e.pointerId) === n) keyOn(n, 100);    // still held after the audio woke up
    });
  });
  downNotes.forEach((n) => $(`#kb [data-n="${n}"]`)?.classList.add("down"));
  miniWindow();
}
// Thin overview of the whole 88-key range under the keyboard: shows every note you play (dimmer) and
// a frame around the part the big keyboard and the MPK are on right now.
const MINI_LO = 21, MINI_HI = 108;
function renderMini() {
  const black = [1, 3, 6, 8, 10];
  let whites = 0;
  for (let n = MINI_LO; n <= MINI_HI; n++) if (!black.includes(n % 12)) whites++;
  let w = "", b = "", wi = 0;
  for (let n = MINI_LO; n <= MINI_HI; n++) {
    if (black.includes(n % 12)) b += `<i class="mb" data-n="${n}" style="left:${(wi / whites) * 100}%"></i>`;
    else { w += `<i class="mw" data-n="${n}">${n % 12 === 0 ? `<s>${noteName(n)}</s>` : ""}</i>`; wi++; }
  }
  const m = $("#kbmini");
  m.style.setProperty("--mwhites", whites);
  m.innerHTML = w + b + `<div class="mwin"></div>`;
}
function miniWindow() {
  const m = $("#kbmini"); if (!m) return;
  const first = m.querySelector(`[data-n="${Math.max(MINI_LO, kbStart)}"]`);
  const last = m.querySelector(`[data-n="${Math.min(MINI_HI, kbStart + KB_LEN - 1)}"]`);
  const win = m.querySelector(".mwin");
  if (!first || !last) { win.style.display = "none"; return; }
  win.style.display = "";
  win.style.left = first.offsetLeft + "px";
  win.style.width = last.offsetLeft + last.offsetWidth - first.offsetLeft + "px";
}
window.addEventListener("resize", miniWindow);
function followOctave(n) {
  let start = kbStart;
  while (n < start) start -= 12;
  while (n > start + KB_LEN - 1) start += 12;
  if (start !== kbStart) { kbStart = Math.max(0, Math.min(108, start)); renderKeyboard(); }
}
function markKey(n, on) {
  if (on) { downNotes.add(n); followOctave(n); } else downNotes.delete(n);
  $(`#kb [data-n="${n}"]`)?.classList.toggle("down", on);
  $(`#kbmini [data-n="${n}"]`)?.classList.toggle("down", on);
}

// ---------------------------------------------------------------- settings UI
let learnTarget = null;
function renderSettings() {
  $("#drumCh").value = S.drumCh; $("#keysCh").value = S.keysCh;
  $("#drumCC").textContent = learnTarget === "drumCC" ? "→ turn a knob…" : "CC " + S.drumCC;
  $("#keysCC").textContent = learnTarget === "keysCC" ? "→ turn a knob…" : "CC " + S.keysCC;
  $("#drumVol").value = S.drumVol; $("#keysVol").value = S.keysVol; paintVol();
}
function setStatus(t, cls) { const el = $("#audioState"); el.textContent = t; el.className = "st " + (cls || ""); }
function setMidiState(t, ok) { const el = $("#midiState"); el.textContent = t; el.className = "st " + (ok ? "ok" : "bad"); }
function updateKnobState() {}
function updateHint() {}

$("#start").addEventListener("click", startAudio);
$("#kitPrev").addEventListener("click", () => wheels.drums.step(-1));
$("#kitNext").addEventListener("click", () => wheels.drums.step(1));
$("#keysPrev").addEventListener("click", () => wheels.keys.step(-1));
$("#keysNext").addEventListener("click", () => wheels.keys.step(1));
function openSettings(on) { $("#settings").hidden = !on; if (on) renderSettings(); else learnTarget = null; }
$("#gear").addEventListener("click", () => openSettings($("#settings").hidden));
$("#closeSettings").addEventListener("click", () => openSettings(false));
$("#settings").addEventListener("click", (e) => { if (e.target.id === "settings") openSettings(false); });
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#settings").hidden) openSettings(false); });
$("#oledText").addEventListener("keydown", (e) => { if (e.key === "Enter") sendScreenText(); });
$("#oledSend").addEventListener("click", sendScreenText);
$("#drumCh").addEventListener("change", (e) => { S.drumCh = +e.target.value; save(); });
$("#keysCh").addEventListener("change", (e) => { S.keysCh = +e.target.value; save(); });
$("#learnDrum").addEventListener("click", () => { learnTarget = "drumCC"; renderSettings(); });
$("#learnKeys").addEventListener("click", () => { learnTarget = "keysCC"; renderSettings(); });
$("#resetCC").addEventListener("click", () => { S.drumCC = 73; S.keysCC = 77; S.learned = false; learnTarget = null; save(); renderSettings(); rearmKnobs(); });
$("#drumVol").addEventListener("input", (e) => { S.drumVol = +e.target.value; save(); setVolume(); });
$("#keysVol").addEventListener("input", (e) => { S.keysVol = +e.target.value; save(); setVolume(); });

// release a mouse/touch note wherever the pointer goes up, even if the key was redrawn meanwhile
const ptrUp = (e) => { if (ptrNotes.has(e.pointerId)) { const n = ptrNotes.get(e.pointerId); ptrNotes.delete(e.pointerId); keyOff(n); } };
window.addEventListener("pointerup", ptrUp);
window.addEventListener("pointercancel", ptrUp);
window.addEventListener("blur", () => { for (const n of pcNotes.values()) keyOff(n); pcNotes.clear(); for (const e of [...ptrNotes.keys()]) ptrUp({ pointerId: e }); });
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#settings").hidden) allNotesOff(true); });
window.addEventListener("keydown", async (e) => {
  if (e.target.closest("select, input") || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code.startsWith("Numpad")) {                       // numpad 7 8 9 / 4 5 6 flip K1 K2 K3 / K5 K6 K7
    const i = NUMPAD.indexOf(e.code);
    if (i >= 0) { e.preventDefault(); flipFx(i, 1 - S.fxSide[i]); }
    return;
  }
  const k = e.key.toLowerCase();
  if (e.key === "ArrowLeft") { e.preventDefault(); return wheels.drums.step(-1); }
  if (e.key === "ArrowRight") { e.preventDefault(); return wheels.drums.step(1); }
  if (e.key === "ArrowUp") { e.preventDefault(); return wheels.keys.step(-1); }
  if (e.key === "ArrowDown") { e.preventDefault(); return wheels.keys.step(1); }
  if (k >= "1" && k <= "8") { await startAudio(); return padOn(padBank * 8 + (+k - 1)); }
  const i = PC_KEYS.indexOf(k);
  if (i >= 0 && !pcNotes.has(k)) {
    const n = kbStart + 12 + i;
    pcNotes.set(k, n);
    await startAudio();
    if (pcNotes.get(k) === n) keyOn(n, 100);
  }
});
window.addEventListener("keyup", (e) => {
  if (e.code.startsWith("Numpad")) return;
  const k = e.key.toLowerCase();
  if (k >= "1" && k <= "8") return padOff(padBank * 8 + (+k - 1));
  const i = PC_KEYS.indexOf(k);
  if (i >= 0 && pcNotes.has(k)) { const n = pcNotes.get(k); pcNotes.delete(k); keyOff(n); }
});

// ---------------------------------------------------------------- effects (K1 K2 K3 K5 K6 K7)
const FX_KNOBS = [1, 2, 3, 5, 6, 7];
const knobCC = { 1: 70, 2: 71, 3: 72, 5: 74, 6: 75, 7: 76 };   // MPK mini 3 defaults; replaced by the device's own
// Each knob has two fixed effects (side A and side B), like the pad banks. Click the card or press
// numpad 7 8 9 / 4 5 6 to flip it; the knob then moves the other effect. Both values stay on screen.
const FX_PAIRS = [
  ["lowpass", "highpass"],     // K1
  ["reverb", "delay"],         // K2
  ["master", "balance"],       // K3
  ["drive", "crush"],          // K5
  ["chorus", "phaser"],        // K6
  ["resonance", "delayTime"],  // K7
];
const FX_SHORT = { lowpass: "LowPass", highpass: "HighPass", reverb: "Reverb", delay: "Delay", master: "Volume", balance: "Balance",
  drive: "Distort", crush: "Crush", chorus: "Chorus", phaser: "Phaser", resonance: "Reso", delayTime: "DlyTime" };
const FX_LABEL = { lowpass: "Low-pass", highpass: "High-pass", reverb: "Reverb", delay: "Delay", master: "Volume", balance: "Balance",
  drive: "Distortion", crush: "Bitcrush", chorus: "Chorus", phaser: "Phaser", resonance: "Resonance", delayTime: "Delay time" };
const NUMPAD = ["Numpad7", "Numpad8", "Numpad9", "Numpad4", "Numpad5", "Numpad6"];
if (!Array.isArray(S.fxSide) || S.fxSide.length !== 6) S.fxSide = [0, 0, 0, 0, 0, 0];
const fxVal = {};
FX_PAIRS.flat().forEach((id) => { fxVal[id] = FX_BY_ID[id].neutral; });
const activeId = (i) => FX_PAIRS[i][S.fxSide[i]];
const pct = (id) => id === "balance" ? (fxVal[id] === 64 ? "Even" : fxVal[id] < 64 ? `K ${Math.round((64 - fxVal[id]) / 64 * 100)}%` : `P ${Math.round((fxVal[id] - 64) / 63 * 100)}%`)
  : Math.round(fxVal[id] / 127 * 100) + "%";
const ARC = 270, R = 30;
function arcPath(frac) {
  const a0 = (-ARC / 2 - 90) * Math.PI / 180, a1 = a0 + (ARC * frac) * Math.PI / 180;
  const p = (a) => `${36 + R * Math.cos(a)} ${36 + R * Math.sin(a)}`;
  return `M ${p(a0)} A ${R} ${R} 0 ${ARC * frac > 180 ? 1 : 0} 1 ${p(a1)}`;
}
function renderFx() {
  // each card = two halves (A on top, B below). The active half is big and in front; the other is
  // squeezed into a thin strip. Both names and both knobs are always visible.
  $("#fxKnobs").innerHTML = FX_KNOBS.map((k, i) => `
    <div class="fxk" data-i="${i}" title="Click or press numpad ${NUMPAD[i].slice(-1)} to switch A / B">
      <div class="fxtop"><b>K${k}</b><kbd>${NUMPAD[i].slice(-1)}</kbd></div>
      ${FX_PAIRS[i].map((id, side) => `
      <div class="fxh" data-side="${side}" data-id="${id}">
        <div class="fxhh"><i>${side ? "B" : "A"}</i><b>${FX_LABEL[id]}</b>
          <button class="fxreset" title="Reset ${FX_LABEL[id]}" aria-label="Reset ${FX_LABEL[id]}">↺</button></div>
        <svg class="dial" viewBox="0 0 72 72" aria-hidden="true">
          <path class="track" d="${arcPath(1)}"/><path class="fill" d=""/><line class="needle" x1="36" y1="36" x2="36" y2="12"/>
        </svg>
        <span class="fxv"></span>
      </div>`).join("")}
    </div>`).join("");
  $("#fxKnobs").querySelectorAll(".fxk").forEach((el) => {
    const i = +el.dataset.i;
    el.addEventListener("click", (e) => {
      // phone: the whole card is one big A/B switch
      if (document.documentElement.classList.contains("mobile")) { flipFx(i, 1 - S.fxSide[i]); return; }
      if (e.target.closest(".fxreset") || e.target.closest(".fxh.on .dial")) return;
      const half = e.target.closest(".fxh");
      flipFx(i, half && !half.classList.contains("on") ? +half.dataset.side : 1 - S.fxSide[i]);
    });
    el.querySelectorAll(".fxh").forEach((h) => {
      const id = h.dataset.id, dial = h.querySelector(".dial");
      h.querySelector(".fxreset").addEventListener("click", () => setFx(id, FX_BY_ID[id].neutral));
      let drag = null;
      dial.addEventListener("pointerdown", (e) => {
        if (!h.classList.contains("on") || document.documentElement.classList.contains("mobile")) return;          // the thin one is switched to by a click instead
        drag = { y: e.clientY, v: fxVal[id] }; dial.setPointerCapture(e.pointerId);
      });
      dial.addEventListener("pointermove", (e) => { if (drag) setFx(id, drag.v + (drag.y - e.clientY) * 0.8); });
      dial.addEventListener("pointerup", () => { drag = null; });
      dial.addEventListener("wheel", (e) => { if (!h.classList.contains("on")) return; e.preventDefault(); setFx(id, fxVal[id] + (e.deltaY < 0 ? 4 : -4)); }, { passive: false });
      dial.addEventListener("dblclick", () => setFx(id, FX_BY_ID[id].neutral));
    });
    drawSlot(i);
  });
}
function flipFx(i, side) {
  if (S.fxSide[i] === side) return;
  S.fxSide[i] = side; save();
  drawSlot(i, true);
}
// The passive knob is not just squashed: its ring opens up into a shallow, blunt arc (t = 0 ring … 1 flat).
// Switching sides morphs one into the other.
const lerp = (a, b, t) => a + (b - a) * t;
function dialGeom(t) {
  if (document.documentElement.classList.contains("mobile")) {
    // phone: the passive knob opens all the way into a near-straight line
    const sweep = lerp(270, 10, t), r = lerp(30, 320, t), top = lerp(6, 3, t);
    return { sweep, r, cx: 36, cy: top + r, vbY: lerp(0, 0, t), vbH: lerp(72, 8, t) };
  }
  // passive: a 160° arc (open at the bottom, like a knob with its lower part cut off)
  const sweep = lerp(270, 140, t), r = lerp(30, 34, t), top = lerp(6, 6, t);
  return { sweep, r, cx: 36, cy: top + r, vbY: lerp(0, 3, t), vbH: lerp(72, 34, t) };
}
function arcD(g, frac) {
  const a0 = (-90 - g.sweep / 2) * Math.PI / 180, a1 = a0 + g.sweep * frac * Math.PI / 180;
  const p = (a) => `${(g.cx + g.r * Math.cos(a)).toFixed(2)} ${(g.cy + g.r * Math.sin(a)).toFixed(2)}`;
  return `M ${p(a0)} A ${g.r.toFixed(2)} ${g.r.toFixed(2)} 0 ${g.sweep * frac > 180 ? 1 : 0} 1 ${p(a1)}`;
}
function paintHalf(h, t) {
  const id = h.dataset.id, f = fxVal[id] / 127, g = dialGeom(t), svg = h.querySelector(".dial");
  svg.setAttribute("viewBox", `0 ${g.vbY.toFixed(2)} 72 ${g.vbH.toFixed(2)}`);
  h.querySelector(".track").setAttribute("d", arcD(g, 1));
  h.querySelector(".fill").setAttribute("d", f > 0.004 ? arcD(g, f) : "");
  const n = h.querySelector(".needle");
  n.setAttribute("transform", `rotate(${-ARC / 2 + ARC * f} 36 36)`);
  n.style.opacity = Math.max(0, 1 - t * 2.5);
  svg.style.setProperty("--sw", lerp(6, 4.5, t));
}
function drawSlot(i, animate = false) {
  const el = $(`#fxKnobs .fxk[data-i="${i}"]`); if (!el) return;
  const act = activeId(i), halves = [...el.querySelectorAll(".fxh")];
  // the active effect always sits on top; on a switch the two halves slide past each other (FLIP)
  const before = animate ? halves.map((h) => h.getBoundingClientRect().top) : null;
  halves.forEach((h) => { const on = h.dataset.id === act; h.classList.toggle("on", on); h.style.order = on ? 0 : 1; });
  if (animate) halves.forEach((h, k) => {
    const dy = before[k] - h.getBoundingClientRect().top;
    if (!dy) return;
    h.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 280, easing: "cubic-bezier(.3,.7,.2,1)" });
  });
  halves.forEach((h) => {
    const id = h.dataset.id, on = id === act, target = on ? 0 : 1;
    h.querySelector(".fxv").textContent = pct(id);
    if (h._t === undefined || !animate) { if (!h._anim) { h._t = target; paintHalf(h, target); } return; }
    const from = h._t, t0 = performance.now();
    cancelAnimationFrame(h._anim);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 260), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      h._t = lerp(from, target, e); paintHalf(h, h._t);
      h._anim = k < 1 ? requestAnimationFrame(step) : 0;
    };
    h._anim = requestAnimationFrame(step);
  });
}
function setFx(id, v) {
  v = Math.max(0, Math.min(127, Math.round(v)));
  fxVal[id] = v;
  if (id === "balance") setVolume(); else fx?.set(id, v);
  const i = FX_PAIRS.findIndex((p) => p.includes(id));
  if (i >= 0) drawSlot(i);
}
const setSlot = (i, v) => setFx(activeId(i), v);
$("#fxResetAll").addEventListener("click", () => FX_PAIRS.flat().forEach((id) => setFx(id, FX_BY_ID[id].neutral)));
// The MPK knob only says which way it turned, so the on-screen value (and any reset) is never overwritten.
const FX_STEP = 2, lastRaw = new Array(6).fill(null);
function fxKnob(i, v) {
  if (knobsRelative) {
    const d = relDelta(v);
    if (d) setSlot(i, fxVal[activeId(i)] + Math.sign(d) * Math.min(4, Math.abs(d)) * FX_STEP);
    return;
  }
  // knob still absolute (setup not done yet): follow the change, not the position
  if (lastRaw[i] !== null && Math.abs(v - lastRaw[i]) < 20) setSlot(i, fxVal[activeId(i)] + (v - lastRaw[i]));
  lastRaw[i] = v;
}
function applyAllFx() { FX_PAIRS.flat().forEach((id) => { if (id !== "balance") fx?.set(id, fxVal[id]); }); }

// ---------------------------------------------------------------- output visuals (spectrum, waveform, L/R level)
let anMain = null, anL = null, anR = null;
function setupViz() {
  anMain = ctx.createAnalyser(); anMain.fftSize = 2048; anMain.smoothingTimeConstant = 0.78;
  anL = ctx.createAnalyser(); anR = ctx.createAnalyser(); anL.fftSize = anR.fftSize = 1024;
  const split = ctx.createChannelSplitter(2);
  fx.output.connect(anMain); fx.output.connect(split); split.connect(anL, 0); split.connect(anR, 1);
  requestAnimationFrame(drawViz);
}
// canvas sizes are measured only when they change (no layout read every frame)
const cvSize = new Map(), cvCtx = new Map();
const cvObs = typeof ResizeObserver !== "undefined" ? new ResizeObserver((es) => {
  for (const e of es) cvSize.set(e.target, [e.contentRect.width, e.contentRect.height]);
  vizDirty = true;
}) : null;
function fitCanvas(c) {
  if (!cvCtx.has(c)) { cvCtx.set(c, c.getContext("2d")); cvObs?.observe(c); const r = c.getBoundingClientRect(); cvSize.set(c, [r.width, r.height]); }
  const [cw, ch] = cvSize.get(c), dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cw * dpr)), h = Math.max(1, Math.round(ch * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return cvCtx.get(c);
}
let vizDirty = true, quietFrames = 0, lastPeakText = "";
const BARS = 56, peaks = new Float32Array(BARS), lvl = { L: 0, R: 0, pL: 0, pR: 0 };
let waveGain = 1, fbuf = null, tbuf = null, lbuf = null, peakDb = -Infinity, peakAt = 0;
function rms(an) {
  an.getFloatTimeDomainData(lbuf);
  let s2 = 0, pk = 0;
  for (let i = 0; i < lbuf.length; i++) { const x = lbuf[i]; s2 += x * x; if (Math.abs(x) > pk) pk = Math.abs(x); }
  return [Math.sqrt(s2 / lbuf.length), pk];
}
const dbNorm = (a) => Math.max(0, Math.min(1, (20 * Math.log10(a + 1e-9) + 60) / 60));   // -60..0 dB → 0..1
// pink that slowly drifts in hue (magenta ↔ hot pink ↔ rose)
// one flat accent colour (yellow), like red = pads, blue = keys, green = FX
const OUT = "#d8c47a";                                          // flat, muted pale yellow
const band = new Float32Array(BARS);
function drawViz(now) {
  requestAnimationFrame(drawViz);
  if (!anMain || document.hidden) return;
  // when nothing is sounding and everything has settled, stop redrawing until sound comes back
  anL.getFloatTimeDomainData(lbuf ||= new Float32Array(anL.fftSize));
  let loud = 0; for (let i = 0; i < lbuf.length; i += 8) loud = Math.max(loud, Math.abs(lbuf[i]));
  quietFrames = loud > 1e-4 ? 0 : quietFrames + 1;
  if (quietFrames > 120 && !vizDirty) return;
  vizDirty = false;
  fbuf ||= new Float32Array(anMain.frequencyBinCount); tbuf ||= new Float32Array(2048); lbuf ||= new Float32Array(anL.fftSize);

  // frequency bands (log spaced), shared by the 2D bars and the 3D sphere
  anMain.getFloatFrequencyData(fbuf);
  const ny = ctx.sampleRate / 2;
  let sum = 0;
  for (let b = 0; b < BARS; b++) {
    const f0 = 30 * Math.pow(18000 / 30, b / BARS), f1 = 30 * Math.pow(18000 / 30, (b + 1) / BARS);
    const i0 = Math.floor(f0 / ny * fbuf.length), i1 = Math.max(i0 + 1, Math.ceil(f1 / ny * fbuf.length));
    let m = -140; for (let i = i0; i < i1 && i < fbuf.length; i++) if (fbuf[i] > m) m = fbuf[i];
    band[b] = Math.max(0, Math.min(1, (m + 88) / 66));
    peaks[b] = Math.max(band[b], peaks[b] - 0.012);
    sum += band[b];
  }

  draw2d(now);
  drawMeters(now);
}
function draw2d(now) {
  // spectrum bars
  let c = fitCanvas($("#vSpec")), W = c.canvas.width, H = c.canvas.height;
  c.clearRect(0, 0, W, H);
  const gap = Math.max(1, W / BARS * 0.22), bw = W / BARS - gap;
  c.strokeStyle = "#ffffff0d"; c.lineWidth = 1;
  for (let g = 1; g < 4; g++) { const y = Math.round(H * g / 4) + 0.5; c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); }
  for (let b = 0; b < BARS; b++) {
    const x = b * (bw + gap) + gap / 2, h = band[b] * H;
    c.fillStyle = OUT; c.fillRect(x, H - h, bw, h);
    c.fillStyle = "#f2f2f0"; c.fillRect(x, H - peaks[b] * H - 2, bw, 2);
  }
  // waveform
  c = fitCanvas($("#vWave")); W = c.canvas.width; H = c.canvas.height;
  c.clearRect(0, 0, W, H);
  anMain.getFloatTimeDomainData(tbuf);
  let start = 0; for (let i = 1; i < 1024; i++) if (tbuf[i - 1] < 0 && tbuf[i] >= 0) { start = i; break; }
  c.strokeStyle = "#ffffff14"; c.lineWidth = 1; c.beginPath(); c.moveTo(0, H / 2 + 0.5); c.lineTo(W, H / 2 + 0.5); c.stroke();
  const N = 1024;
  let mx = 0.02; for (let i = 0; i < N; i++) mx = Math.max(mx, Math.abs(tbuf[start + i]));
  waveGain += (Math.min(6, 0.9 / mx) - waveGain) * 0.08;
  c.strokeStyle = OUT; c.lineWidth = Math.max(1.5, W / 380);
  c.beginPath();
  for (let i = 0; i < N; i++) {
    const x = (i / (N - 1)) * W, y = H / 2 - Math.max(-1, Math.min(1, tbuf[start + i] * waveGain)) * H * 0.45;
    i ? c.lineTo(x, y) : c.moveTo(x, y);
  }
  c.stroke();
}
function drawMeters(now) {
  // vertical L / R meters on the left, peak hold
  const c = fitCanvas($("#vMeter")), W = c.canvas.width, H = c.canvas.height, dpr = window.devicePixelRatio || 1;
  c.clearRect(0, 0, W, H);
  const [rL, pL] = rms(anL), [rR, pR] = rms(anR);
  lvl.L = Math.max(dbNorm(rL * 1.6), lvl.L * 0.9); lvl.R = Math.max(dbNorm(rR * 1.6), lvl.R * 0.9);
  lvl.pL = Math.max(dbNorm(pL), lvl.pL - 0.006); lvl.pR = Math.max(dbNorm(pR), lvl.pR - 0.006);
  const lab = 14 * dpr, mh = H - lab, gap = 3 * dpr, bw = (W - gap) / 2;
  c.font = `600 ${10 * dpr}px Inter, sans-serif`; c.textAlign = "center"; c.textBaseline = "bottom";
  [["L", lvl.L, lvl.pL], ["R", lvl.R, lvl.pR]].forEach(([n, v, pk], k) => {
    const x = k * (bw + gap);
    c.fillStyle = "#1a1a1e"; c.fillRect(x, 0, bw, mh);
    c.fillStyle = OUT; c.fillRect(x, mh * (1 - v), bw, mh * v);
    c.fillStyle = "#fff"; c.fillRect(x, mh * (1 - pk), bw, 2 * dpr);
    c.fillStyle = "#9a9aa3"; c.fillText(n, x + bw / 2, H);
  });
  const pkDb = 20 * Math.log10(Math.max(pL, pR) + 1e-9);
  if (pkDb > peakDb || now - peakAt > 1500) { peakDb = pkDb; peakAt = now; }
  const txt = peakDb < -80 ? "−∞ dB" : `peak ${peakDb.toFixed(1)} dB`;
  if (txt !== lastPeakText) {
    lastPeakText = txt;
    const el = $("#vPeak"); el.textContent = txt; el.style.color = peakDb > -1 ? "var(--red)" : "";
  }
}


// ---------------------------------------------------------------- boot
for (let c = 1; c <= 16; c++) { $("#drumCh").add(new Option(c, c)); $("#keysCh").add(new Option(c, c)); }
wheels.drums.set(S.kit);
wheels.keys.set(S.keys);
renderPads();
renderFx();
renderMini();
renderKeyboard();
renderSettings();
updateHint();
setStatus("Click anywhere to start", "wait");
startMidi();
