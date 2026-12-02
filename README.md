# MPK Jam

**Plug in a MIDI controller, open a web page, play.** No DAW, no plugins, no setup.

The pads play drums, the keys play an instrument, and the knobs pick sounds and shape effects. Everything runs in the browser.

![MPK Jam on desktop](docs/desktop.png)

## Controllers

MPK Jam works with **any MIDI input**: keyboards, pad controllers and knob boxes.

- **Tested on:** Akai MPK Mini MK3. This is the controller it was designed around.
- **Other controllers:** these should work out of the box, as long as they send notes and CCs.
  - The MIDI channels can be changed in Settings.
  - The two sound-picker knobs can be assigned with **Learn**.
- **MPK Mini MK3 only:** a few extras use the MPK's own SysEx.
  - Endless knobs.
  - App name and knob labels on the MPK screen.

If your controller doesn't fit, the code is open to adding support for it. A new mapping or device profile is welcome.

## Features

- 🥁 **28 drum kits** on the pads (MIDI channel 10).
- 🎹 **71 instrument sounds** on the keys (MIDI channel 1): pianos, organs, strings, synths and more.
- 🎛 **Sound pickers on knobs:** switch kits and sounds while you play, and notes never cut off.
- ✨ **12 effects** on six knobs, with two per knob: filter, reverb, delay, distortion, chorus and more.
- 📈 **Output view:** spectrum, waveform and level meters.
- 📱 **Phone mode:** a landscape layout with big touch-friendly FX cards.

### Default knob map (MPK Mini MK3)

```
 K1 Low-pass / High-pass    (CC 70)    K2 Reverb / Delay      (CC 71)
 K3 Volume / Balance        (CC 72)    K4 ► Drum kit          (CC 73)
 K5 Distortion / Bitcrush   (CC 74)    K6 Chorus / Phaser     (CC 75)
 K7 Resonance / Delay time  (CC 76)    K8 ► Keys sound        (CC 77)
```

On other controllers, send these CC numbers or use Learn for the two sound knobs.

<p align="center"><img src="docs/phone.png" alt="MPK Jam on a phone" width="640"></p>

## Run it

Requires [Node.js](https://nodejs.org).

```bash
npm install
npm run build
```

The build makes two versions:

- **`dist/site`:** upload to any static host, for example Netlify or GitHub Pages.
- **`dist/offline/index.html`:** double-click to run from disk, with no internet needed.

Open the page in **Chrome or Edge** (desktop or Android), connect your controller, and tap **▶ Start playing**.

> On iPhone, use a browser app with Web MIDI support. Turn the silent switch off, because it mutes web audio.

## Credits

- **Sounds:** [GeneralUser GS](https://schristiancollins.com) by S. Christian Collins. See `assets/GeneralUser-GS-LICENSE.txt`.
- **Synth:** [SpessaSynth](https://github.com/spessasus/SpessaSynth) (Apache-2.0).
- **MPK SysEx layout:** [tsmetana/mpk3-settings](https://github.com/tsmetana/mpk3-settings).

Designed and built by **Murat**.
