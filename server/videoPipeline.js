import fs from 'node:fs/promises';
import path from 'node:path';
import { config, engineName } from './config.js';
import { AppError } from './errors.js';
import * as store from './store.js';
import * as ff from './ffmpeg.js';
import { shiftMask, rawToMaskPng } from './imaging.js';
import { trackMask } from './tracker.js';
import { inpaint } from './inpaint.js';
import { withRetry } from './clipdrop.js';

const running = new Map();

export const isRunning = (id) => running.has(id);

export function cancelVideoJob(id) {
  const state = running.get(id);
  if (!state) return false;
  state.cancelled = true;
  if (state.kill) state.kill();
  return true;
}

/** Grow a mask bounding box a little, so the edge of the old logo cannot survive. */
export function growBox(bbox, W, H, grow = 8) {
  const x = Math.max(1, Math.floor(bbox.x - grow));
  const y = Math.max(1, Math.floor(bbox.y - grow));
  const w = Math.min(Math.ceil(bbox.w + grow * 2), W - x - 1);
  const h = Math.min(Math.ceil(bbox.h + grow * 2), H - y - 1);
  return { x, y, w, h, width: W, height: H };
}

/**
 * The free video path: one ffmpeg delogo pass over the whole clip.
 * No API key, no credits, no per-frame work. Keeps resolution, frame rate and audio.
 */
export async function startFreeVideo(jobId, { bbox, grow = 8 }) {
  const job = store.getJob(jobId);
  if (!job) throw new AppError('NOT_FOUND', 'Job not found.', 404);
  const W = job.video.width;
  const H = job.video.height;
  const box = growBox(bbox, W, H, grow);

  const state = { cancelled: false, kill: null };
  running.set(jobId, state);

  const dir = store.jobDir(jobId);
  const original = path.join(dir, job.files.original);
  const outPath = path.join(dir, 'result.mp4');
  const startedAt = Date.now();

  job.status = 'processing';
  job.error = null;
  job.result = null;
  job.engine = 'delogo';
  job.progress = {
    startedAt: new Date(startedAt).toISOString(),
    stage: 'inpainting',
    percent: 15,
    message: 'Removing the logo in one pass (ffmpeg delogo, free)',
  };
  await store.saveJob(job).catch(() => {});

  try {
    await ff.delogoVideo({
      input: original,
      output: outPath,
      box,
      hasAudio: job.video.hasAudio,
      audioCodec: job.video.audioCodec,
      onChild: (child) => {
        state.kill = () => {
          try {
            child.kill('SIGKILL');
          } catch {
            // already gone
          }
        };
        if (state.cancelled) state.kill();
      },
    });
    if (state.cancelled) throw new AppError('CANCELLED', 'Processing was cancelled.', 409);

    const stat = await fs.stat(outPath);
    job.files = { ...job.files, result: 'result.mp4' };
    job.result = {
      file: 'result.mp4',
      width: W,
      height: H,
      bytes: stat.size,
      duration: job.video.duration,
      fps: job.video.fps,
      frames: job.video.frameCount,
      mode: 'free',
      tracked: false,
      trackScore: null,
      engine: 'delogo',
      credits: 0,
      box,
      hasAudio: job.video.hasAudio,
    };
    job.status = 'done';
    job.progress = null;
    job.error = null;
  } catch (err) {
    const cancelled = state.cancelled || err?.code === 'CANCELLED';
    job.status = cancelled ? 'cancelled' : 'error';
    job.progress = null;
    job.error = cancelled ? null : { code: err?.code || 'ERROR', message: err?.message || 'Video processing failed.' };
    await fs.rm(outPath, { force: true }).catch(() => {});
  } finally {
    job.updatedAt = new Date().toISOString();
    await store.saveJob(job).catch(() => {});
    running.delete(jobId);
  }
}

/**
 * Run the full video pipeline in the background:
 * extract frames -> track the masked logo -> inpaint every frame -> encode MP4 with the original audio.
 */
export async function startVideoPipeline(jobId, { maskRaw, bbox, mode, track }) {
  const job = store.getJob(jobId);
  if (!job) throw new AppError('NOT_FOUND', 'Job not found.', 404);
  const eng = engineName();
  if (!eng) throw new AppError('NO_API_KEY', 'Add ORRERIE_API_KEY to your .env file and restart the server, or use the free removal.', 503);

  const state = { cancelled: false };
  running.set(jobId, state);

  const dir = store.jobDir(jobId);
  const original = path.join(dir, job.files.original);
  const work = path.join(dir, 'work');
  const framesDir = path.join(work, 'frames');
  const outDir = path.join(work, 'out');
  const W = job.video.width;
  const H = job.video.height;
  const startedAt = Date.now();

  const setProgress = (patch) => {
    store.updateJob(jobId, { progress: { startedAt: new Date(startedAt).toISOString(), ...patch } }, { save: false });
  };
  const checkCancel = () => {
    if (state.cancelled) throw new AppError('CANCELLED', 'Processing was cancelled.', 409);
  };

  try {
    job.status = 'processing';
    job.error = null;
    job.result = null;
    job.engine = eng;
    await fs.mkdir(framesDir, { recursive: true });
    await fs.mkdir(outDir, { recursive: true });

    // The AI path sends one request per frame, so it keeps its own tighter caps.
    if (job.video.duration > config.limits.aiVideoMaxDurationSec + 0.05) {
      throw new AppError(
        'TOO_LONG',
        `The AI path sends one request per frame, so it is limited to ${config.limits.aiVideoMaxDurationSec} seconds. Use the free removal (ffmpeg delogo) for longer clips, or trim this one.`,
        422,
      );
    }
    if (job.video.frameCount > config.limits.aiVideoMaxFrames) {
      throw new AppError(
        'TOO_MANY_FRAMES',
        `This clip has about ${job.video.frameCount} frames. The AI path is limited to ${config.limits.aiVideoMaxFrames} frames (one request per frame). Use the free removal (ffmpeg delogo) instead, or trim it.`,
        422,
      );
    }

    // 1. Extract every frame as lossless PNG.
    setProgress({ stage: 'extract', percent: 1, message: 'Reading video frames' });
    await ff.extractPngFrames(original, path.join(framesDir, 'f_%06d.png'));
    checkCancel();
    const frameFiles = (await fs.readdir(framesDir)).filter((f) => f.endsWith('.png')).sort();
    const total = frameFiles.length;
    if (total === 0) throw new AppError('FFMPEG', 'No video frames could be read from this file.', 500);
    if (total > config.limits.videoMaxFrames) {
      throw new AppError(
        'TOO_MANY_FRAMES',
        `This video has ${total} frames, but the limit is ${config.limits.videoMaxFrames} frames (one AI call per frame). Trim it or lower the frame rate and upload again.`,
        422,
      );
    }

    // 2. Track the masked logo across frames.
    let offsets = Array.from({ length: total }, () => ({ dx: 0, dy: 0 }));
    let trackScore = null;
    if (track && bbox) {
      setProgress({ stage: 'tracking', percent: 5, message: 'Tracking the logo across frames', frame: 0, total });
      const lowW = 160;
      const lowH = Math.max(8, Math.round(((H / W) * lowW) / 2) * 2);
      const low = await ff.decodeLowResGray(original, lowW, lowH);
      checkCancel();
      const refIndex = Math.min(total - 1, Math.max(0, Math.round(job.video.refTime * job.video.fps)));
      const tracked = trackMask({
        low,
        lowW,
        lowH,
        frameCount: total,
        refIndex,
        bbox: { ...bbox, fullW: W, fullH: H },
      });
      offsets = tracked.offsets;
      trackScore = Number(tracked.avgScore.toFixed(3));
    }

    // 3. Inpaint every frame.
    let lastKey = null;
    let lastMaskPng = null;
    let avgMs = 0;
    for (let i = 0; i < total; i += 1) {
      checkCancel();
      const frameBuffer = await fs.readFile(path.join(framesDir, `f_${String(i).padStart(6, '0')}.png`));
      const off = offsets[i] || { dx: 0, dy: 0 };
      const box = bbox ? { x: bbox.x + off.dx, y: bbox.y + off.dy, w: bbox.w, h: bbox.h, width: W, height: H } : null;
      const t0 = Date.now();
      let out;
      if (eng === 'clipdrop' || eng === 'orrerie') {
        const key = `${off.dx},${off.dy}`;
        if (key !== lastKey || !lastMaskPng) {
          const shifted = shiftMask(maskRaw, W, H, off.dx, off.dy);
          lastMaskPng = await rawToMaskPng(shifted, W, H);
          lastKey = key;
        }
        out = await withRetry(
          () =>
            inpaint({
              imageBuffer: frameBuffer,
              mime: 'image/png',
              ext: 'png',
              maskPng: lastMaskPng,
              box,
              mode,
            }),
          { attempts: 4, isCancelled: () => state.cancelled },
        );
      } else {
        out = await inpaint({ imageBuffer: frameBuffer, mime: 'image/png', ext: 'png', box, mode });
      }
      await fs.writeFile(path.join(outDir, `o_${String(i).padStart(6, '0')}.png`), out.buffer);

      const done = i + 1;
      avgMs = avgMs === 0 ? Date.now() - t0 : avgMs * 0.8 + (Date.now() - t0) * 0.2;
      const remaining = Math.round(((total - done) * avgMs) / 1000);
      setProgress({
        stage: 'inpainting',
        percent: Math.min(95, 8 + (done / total) * 87),
        frame: done,
        total,
        etaSeconds: remaining,
        message: `Removing the logo on frame ${done} of ${total}`,
      });
    }
    checkCancel();

    // 4. Rebuild the video with ffmpeg, keeping the original audio.
    setProgress({ stage: 'encode', percent: 96, frame: total, total, etaSeconds: null, message: 'Encoding the HD video' });
    const outPath = path.join(dir, 'result.mp4');
    await ff.encodeVideo({
      pattern: path.join(outDir, 'o_%06d.png'),
      fpsRaw: job.video.fpsRaw,
      originalFile: original,
      hasAudio: job.video.hasAudio,
      audioCodec: job.video.audioCodec,
      outPath,
    });
    const stat = await fs.stat(outPath);

    job.files = { ...job.files, result: 'result.mp4' };
    job.result = {
      file: 'result.mp4',
      width: W,
      height: H,
      bytes: stat.size,
      duration: job.video.duration,
      fps: job.video.fps,
      frames: total,
      mode,
      tracked: Boolean(track && bbox),
      trackScore,
      engine: eng,
      hasAudio: job.video.hasAudio,
    };
    job.status = 'done';
    job.progress = null;
    job.error = null;
  } catch (err) {
    const cancelled = state.cancelled || err?.code === 'CANCELLED';
    job.status = cancelled ? 'cancelled' : 'error';
    job.progress = null;
    job.error = cancelled ? null : { code: err?.code || 'ERROR', message: err?.message || 'Video processing failed.' };
  } finally {
    job.updatedAt = new Date().toISOString();
    await store.saveJob(job).catch(() => {});
    running.delete(jobId);
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
