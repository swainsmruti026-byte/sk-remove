#!/usr/bin/env node
/**
 * Development helper: builds small test assets in storage/test-assets/ so you
 * can try the studio (or the local test engine) without downloading anything.
 *
 *   node scripts/dev-assets.js
 *
 * Creates:
 *   sample-image.png / .jpg / .webp  - a picture with a fake "SK SAMPLE" watermark
 *   sample-video.mp4                 - 4 s, 12 fps clip with a moving logo and audio
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'storage', 'test-assets');
fs.mkdirSync(out, { recursive: true });

const W = 1280;
const H = 800;
const bgSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1b3a7a"/><stop offset="0.55" stop-color="#3f7fd0"/><stop offset="1" stop-color="#f3b27a"/>
    </linearGradient>
    <linearGradient id="sea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1c4d8c"/><stop offset="1" stop-color="#0a1f45"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#sky)"/>
  <circle cx="960" cy="280" r="86" fill="#ffe3a8" opacity="0.95"/>
  <path d="M0 520 L220 360 L430 500 L640 330 L880 510 L1080 390 L1280 520 L1280 800 L0 800 Z" fill="#16305f"/>
  <rect y="620" width="${W}" height="180" fill="url(#sea)"/>
  <path d="M120 680 q60 -18 120 0 t120 0 t120 0 t120 0 t120 0 t120 0 t120 0 t120 0" stroke="#7fb4ff" stroke-opacity="0.35" stroke-width="4" fill="none"/>
  <circle cx="260" cy="700" r="46" fill="#0a1838" opacity="0.85"/>
  <rect x="236" y="640" width="48" height="40" rx="8" fill="#e8eefc" opacity="0.9"/>
</svg>`;

// Fake watermark drawn with shapes only (no font files needed).
const watermarkSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="360" height="96">
  <rect x="4" y="4" width="352" height="88" rx="18" fill="#ffffff" fill-opacity="0.88" stroke="#0c1c44" stroke-opacity="0.4" stroke-width="3"/>
  <polygon points="48,26 74,48 48,70 22,48" fill="#0c1c44"/>
  <circle cx="48" cy="48" r="9" fill="#ffffff"/>
  <rect x="92" y="30" width="30" height="36" rx="6" fill="#0c1c44"/>
  <rect x="130" y="30" width="30" height="36" rx="6" fill="#0c1c44" fill-opacity="0.72"/>
  <rect x="168" y="30" width="72" height="15" rx="7.5" fill="#0c1c44"/>
  <rect x="168" y="52" width="48" height="14" rx="7" fill="#0c1c44" fill-opacity="0.72"/>
  <rect x="252" y="30" width="82" height="36" rx="10" fill="#2f7bff"/>
  <circle cx="293" cy="48" r="10" fill="#ffffff"/>
</svg>`;

const base = sharp(Buffer.from(bgSvg)).png();
const baseBuf = await base.toBuffer();
const markBuf = await sharp(Buffer.from(watermarkSvg)).png().toBuffer();

const withMark = await sharp(baseBuf)
  .composite([{ input: markBuf, left: W - 380, top: H - 116 }])
  .png()
  .toBuffer();

fs.writeFileSync(path.join(out, 'sample-image.png'), withMark);
await sharp(withMark).jpeg({ quality: 92 }).toFile(path.join(out, 'sample-image.jpg'));
await sharp(withMark).webp({ quality: 90 }).toFile(path.join(out, 'sample-image.webp'));

// Plain background frame for the video.
const VW = 640;
const VH = 360;
const vbg = await sharp(Buffer.from(bgSvg))
  .resize(VW, VH)
  .png()
  .toBuffer();
fs.writeFileSync(path.join(out, 'sample-video-bg.png'), vbg);

// Logo that moves across the frame.
const logoSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="132" height="56">
  <rect x="2" y="2" width="128" height="52" rx="12" fill="#ffffff" fill-opacity="0.92"/>
  <circle cx="34" cy="28" r="14" fill="#0c1c44"/>
  <circle cx="34" cy="28" r="5" fill="#ffffff"/>
  <rect x="58" y="18" width="56" height="8" rx="4" fill="#0c1c44"/>
  <rect x="58" y="31" width="40" height="8" rx="4" fill="#0c1c44" fill-opacity="0.72"/>
</svg>`;
fs.writeFileSync(path.join(out, 'sample-video-logo.png'), await sharp(Buffer.from(logoSvg)).png().toBuffer());

const videoFile = path.join(out, 'sample-video.mp4');
execFileSync(
  'ffmpeg',
  [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-loop', '1', '-framerate', '12', '-t', '4', '-i', path.join(out, 'sample-video-bg.png'),
    '-f', 'lavfi', '-t', '4', '-i', 'sine=frequency=440:sample_rate=44100',
    '-i', path.join(out, 'sample-video-logo.png'),
    '-filter_complex', "[0:v][2:v]overlay=x='36+t*120':y='24+t*22'[v]",
    '-map', '[v]', '-map', '1:a',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-t', '4', '-movflags', '+faststart',
    videoFile,
  ],
  { stdio: 'inherit' },
);

console.log('Test assets written to', path.relative(root, out));
for (const f of fs.readdirSync(out)) console.log(' -', f);
