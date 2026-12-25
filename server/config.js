import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
export const rootDir = path.resolve(here, '..');

// Load .env from the project root (quiet: no banner if the file is missing).
dotenv.config({ path: path.join(rootDir, '.env'), quiet: true });

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const config = {
  rootDir,
  publicDir: path.join(rootDir, 'public'),
  port: num(process.env.PORT, 3000),
  storageDir: process.env.STORAGE_DIR ? path.resolve(process.env.STORAGE_DIR) : path.join(rootDir, 'storage'),
  clipdropKey: (process.env.CLIPDROP_API_KEY || '').trim(),
  // Orrerie (LaMa inpainting) - the free, no-card provider.
  orrerieKey: (process.env.ORRERIE_API_KEY || '').trim(),
  orrerieBase: (process.env.ORRERIE_API_BASE || 'https://api.orrerie.ai/v1').replace(/\/+$/, ''),
  // Optional shared password for the whole app. Empty means no gate.
  appPassword: (process.env.APP_PASSWORD || '').trim(),
  clipdropBase: (process.env.CLIPDROP_API_BASE || 'https://clipdrop-api.co').replace(/\/+$/, ''),
  ffmpegPath: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobePath: process.env.FFPROBE_PATH || 'ffprobe',
  // Development-only local test engine (ffmpeg delogo). Not AI. Never used when a key is set.
  localTestEngine: process.env.SK_LOCAL_TEST_ENGINE === '1',
  limits: {
    imageMaxBytes: 25 * 1024 * 1024,
    imageMaxMegapixels: 16,
    imageMinSide: 32,
    imageTypes: ['jpg', 'jpeg', 'png', 'webp'],
    videoMaxBytes: num(process.env.MAX_VIDEO_MB, 150) * 1024 * 1024,
    // Upload limits apply to both engines. The free delogo path does one pass and
    // never decodes frames, so it can take longer clips than the per-frame AI path.
    videoMaxDurationSec: num(process.env.MAX_VIDEO_DURATION_SEC, 120),
    videoMaxFrames: num(process.env.MAX_VIDEO_FRAMES, 3600),
    // The AI path sends one request per frame, so it keeps its own, tighter caps.
    aiVideoMaxDurationSec: num(process.env.MAX_AI_VIDEO_DURATION_SEC, 30),
    aiVideoMaxFrames: num(process.env.MAX_AI_VIDEO_FRAMES, 900),
    videoMaxMegapixels: 16,
    videoTypes: ['mp4', 'mov'],
  },
  historyLimit: 60,
};

export function engineName() {
  if (config.clipdropKey) return 'clipdrop';
  if (config.orrerieKey) return 'orrerie';
  if (config.localTestEngine) return 'local-test';
  return null;
}

/** Credits one removal call costs on the active provider. */
export function creditsPerCall() {
  const eng = engineName();
  if (eng === 'orrerie') return 5;
  if (eng === 'clipdrop') return 1;
  return null;
}

export function publicStatus() {
  const eng = engineName();
  return {
    engine: eng,
    aiReady: eng === 'clipdrop' || eng === 'orrerie',
    testEngine: eng === 'local-test',
    keyConfigured: eng === 'clipdrop' || eng === 'orrerie',
    creditsPerCall: creditsPerCall(),
    freeMonthlyCalls: eng === 'orrerie' ? 200 : null,
    limits: {
      imageMaxMB: Math.round(config.limits.imageMaxBytes / (1024 * 1024)),
      imageMaxMegapixels: config.limits.imageMaxMegapixels,
      imageTypes: ['JPG', 'PNG', 'WEBP'],
      videoMaxMB: Math.round(config.limits.videoMaxBytes / (1024 * 1024)),
      videoMaxDurationSec: config.limits.videoMaxDurationSec,
      videoMaxFrames: config.limits.videoMaxFrames,
      aiVideoMaxDurationSec: config.limits.aiVideoMaxDurationSec,
      aiVideoMaxFrames: config.limits.aiVideoMaxFrames,
      videoMaxMegapixels: config.limits.videoMaxMegapixels,
      videoTypes: ['MP4', 'MOV'],
    },
  };
}
