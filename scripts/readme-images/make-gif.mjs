// Turns the PNG frames capture.ps1 -Gif recorded into docs/images/demo.gif.
//
//   npm install --prefix <scratch> gifenc pngjs
//   $env:NODE_PATH = "<scratch>\node_modules"
//   node scripts/readme-images/make-gif.mjs <frames dir> <start ms> <end ms> docs/images/demo.gif [width]
//
// <start>/<end> are the "gif" times the demo-gif self-test reports. Frames are named
// by capture time, scaled down, deduplicated, and share one palette.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(path.join(process.env.NODE_PATH ?? process.cwd(), "x.js"));
const { GIFEncoder, quantize, applyPalette } = require("gifenc");
const { PNG } = require("pngjs");

const [dir, startArg, endArg, out, widthArg] = process.argv.slice(2);
const start = Number(startArg) - 300;
const end = Number(endArg);
const width = Number(widthArg ?? 960);

const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".png"))
  .map((f) => ({ f, t: Number(path.basename(f, ".png")) }))
  .filter((x) => x.t >= start && x.t <= end)
  .sort((a, b) => a.t - b.t)
  // About 6 frames a second is plenty for UI and keeps the file small.
  .reduce((kept, x) => (kept.length && x.t - kept[kept.length - 1].t < 160 ? kept : [...kept, x]), []);

function scale(png) {
  const s = png.width / width;
  const w = width;
  const h = Math.round(png.height / s);
  const outBuf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * s), y1 = Math.max(y0 + 1, Math.floor((y + 1) * s));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * s), x1 = Math.max(x0 + 1, Math.floor((x + 1) * s));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * png.width + xx) * 4;
          r += png.data[i]; g += png.data[i + 1]; b += png.data[i + 2]; n++;
        }
      const o = (y * w + x) * 4;
      outBuf[o] = r / n; outBuf[o + 1] = g / n; outBuf[o + 2] = b / n; outBuf[o + 3] = 255;
    }
  }
  return { w, h, data: outBuf };
}

const frames = [];
for (const [i, x] of files.entries()) {
  const img = scale(PNG.sync.read(fs.readFileSync(path.join(dir, x.f))));
  const next = files[i + 1]?.t ?? x.t + 1500;
  const delay = Math.max(20, next - x.t);
  const prev = frames[frames.length - 1];
  if (prev && Buffer.compare(Buffer.from(prev.data.buffer), Buffer.from(img.data.buffer)) === 0) prev.delay += delay;
  else frames.push({ ...img, delay });
}
// Hold the last frame a little before looping.
frames[frames.length - 1].delay += 1200;

// One palette from a sample of frames.
const sample = frames.filter((_, i) => i % Math.max(1, Math.floor(frames.length / 12)) === 0);
const joined = new Uint8ClampedArray(sample.reduce((n, f) => n + f.data.length, 0));
let off = 0;
for (const f of sample) { joined.set(f.data, off); off += f.data.length; }
const palette = quantize(joined, 256);

const gif = GIFEncoder();
for (const f of frames) gif.writeFrame(applyPalette(f.data, palette), f.w, f.h, { palette, delay: f.delay });
gif.finish();
fs.writeFileSync(out, gif.bytes());
console.log(`${frames.length} frames (${files.length} captured), ${(fs.statSync(out).size / 1e6).toFixed(2)} MB -> ${out}`);
