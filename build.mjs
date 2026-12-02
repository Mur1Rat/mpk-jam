// Build MPK Jam into two folders:
//   dist/site     → upload to Netlify / any static host (open over https)
//   dist/offline  → double-click index.html, works from disk (file://)
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, rmSync } from "node:fs";

const SITE = "dist/site", OFF = "dist/offline";
rmSync("dist", { recursive: true, force: true });
mkdirSync(SITE, { recursive: true }); mkdirSync(OFF, { recursive: true });

// 1. app code
await build({ entryPoints: ["src/app.js"], bundle: true, format: "iife", minify: true, target: "es2020", outfile: `${SITE}/app.js` });
copyFileSync(`${SITE}/app.js`, `${OFF}/app.js`);

// 2. audio engine (SpessaSynth worklet). Offline pages can't load worklet files from disk, so that copy is inlined.
const proc = "node_modules/spessasynth_lib/dist/spessasynth_processor.min.js";
copyFileSync(proc, `${SITE}/processor.js`);
writeFileSync(`${OFF}/processor-src.js`, "window.PROCESSOR_SRC=" + JSON.stringify(readFileSync(proc, "utf8")) + ";");

// 3. sound bank: GeneralUser GS split into 3 base64 script files (static hosts and file:// both load these)
const b64 = readFileSync("assets/GeneralUser-GS.sf2").toString("base64");
const n = 3, size = Math.ceil(b64.length / n / 4) * 4;
for (let i = 0; i < n; i++) {
  const js = `(window.SF2_PARTS=window.SF2_PARTS||[]).push("${b64.slice(i * size, (i + 1) * size)}");`;
  writeFileSync(`${SITE}/sounds-${i + 1}.js`, js); writeFileSync(`${OFF}/sounds-${i + 1}.js`, js);
}
for (const d of [SITE, OFF]) copyFileSync("assets/GeneralUser-GS-LICENSE.txt", `${d}/GeneralUser-GS-LICENSE.txt`);

// 4. pages (version tag on app.js so browsers don't keep an old copy)
const v = Date.now(), tpl = readFileSync("src/index.html", "utf8");
writeFileSync(`${SITE}/index.html`, tpl.replace("<!--SCRIPTS-->", `<script src="app.js?v=${v}"></script>`));
writeFileSync(`${OFF}/index.html`, tpl.replace("<!--SCRIPTS-->", `<script src="processor-src.js"></script>\n<script src="app.js?v=${v}"></script>`));
console.log("Built dist/site and dist/offline");
