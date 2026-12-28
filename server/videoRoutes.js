import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config, engineName } from './config.js';
import { AppError } from './errors.js';
import * as store from './store.js';
import * as ff from './ffmpeg.js';
import { diffMask, readMask } from './imaging.js';
import { detectRemoveText, assertEngine } from './inpaint.js';
import { startVideoPipeline, startFreeVideo, cancelVideoJob, isRunning } from './videoPipeline.js';

const router = express.Router();

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, store.tmpDir()),
    filename: (req, file, cb) => cb(null, `up-${store.newId()}${path.extname(file.originalname || '').toLowerCase()}`),
  }),
  limits: { fileSize: config.limits.videoMaxBytes, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').slice(1).toLowerCase();
    if (!config.limits.videoTypes.includes(ext)) {
      cb(new AppError('BAD_TYPE', 'Unsupported video format. Use MP4 or MOV.', 415));
      return;
    }
    cb(null, true);
  },
});

const maskUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 40 * 1024 * 1024, files: 1 },
});

function safeName(name) {
  return String(name || 'video').replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) || 'video';
}

function requireConsent(req) {
  const v = String(req.body?.consent || '').toLowerCase();
  if (v !== 'true' && v !== '1' && v !== 'on') {
    throw new AppError('CONSENT', 'Confirm that you own this content or have permission to edit it.', 400);
  }
}

function getVideoJob(req) {
  const job = store.getJob(req.params.id, req.visitorId);
  if (!job || job.type !== 'video') throw new AppError('NOT_FOUND', 'Video job not found. Upload the video again.', 404);
  return job;
}

router.post('/video/upload', upload.single('file'), async (req, res) => {
  const file = req.file;
  if (!file) throw new AppError('NO_FILE', 'Choose a video file to upload.', 400);
  try {
    requireConsent(req);
    const lim = config.limits;
    const ext = path.extname(file.originalname || '').slice(1).toLowerCase();
    if (!lim.videoTypes.includes(ext)) throw new AppError('BAD_TYPE', 'Unsupported video format. Use MP4 or MOV.', 415);
    if (file.size > lim.videoMaxBytes) {
      throw new AppError('TOO_LARGE', `Video is too large. The limit is ${Math.round(lim.videoMaxBytes / 1048576)} MB.`, 413);
    }

    const info = await ff.probe(file.path);
    if (!(info.duration > 0)) throw new AppError('BAD_VIDEO', 'Could not read the duration of this video.', 422);
    if (info.duration > lim.videoMaxDurationSec + 0.05) {
      throw new AppError(
        'TOO_LONG',
        `This video is ${info.duration.toFixed(1)} seconds long. The limit is ${lim.videoMaxDurationSec} seconds. Trim it and upload again.`,
        422,
      );
    }
    if (info.frameCount > lim.videoMaxFrames) {
      throw new AppError(
        'TOO_MANY_FRAMES',
        `This video has about ${info.frameCount} frames at ${info.fps.toFixed(1)} fps. The limit is ${lim.videoMaxFrames} frames. Trim it or lower the frame rate and upload again.`,
        422,
      );
    }
    if ((info.width * info.height) / 1e6 > lim.videoMaxMegapixels) {
      throw new AppError('TOO_LARGE', `Video resolution is too high. The limit is ${lim.videoMaxMegapixels} megapixels per frame (for example 1920 x 1080 is 2.1, 3840 x 2160 is 8.3).`, 422);
    }

    const refTime = Number(Math.min(0.8, Math.max(0, info.duration * 0.25)).toFixed(3));
    const job = await store.createJob('video', {
      owner: req.visitorId,
      name: safeName(file.originalname),
      engine: engineName(),
      files: { original: `original.${ext}` },
      video: {
        width: info.width,
        height: info.height,
        fps: Number(info.fps.toFixed(3)),
        fpsRaw: info.fpsRaw,
        duration: Number(info.duration.toFixed(3)),
        frameCount: info.frameCount,
        hasAudio: info.hasAudio,
        audioCodec: info.audioCodec,
        refTime,
        size: file.size,
        format: ext,
      },
    });
    const dir = store.jobDir(job.id);
    try {
      await fs.rename(file.path, path.join(dir, `original.${ext}`));
      await ff.extractFrame(path.join(dir, `original.${ext}`), refTime, path.join(dir, 'reference.png'));
      await ff.extractThumb(path.join(dir, `original.${ext}`), refTime, path.join(dir, 'thumb.jpg'));
      const refMeta = await sharp(path.join(dir, 'reference.png'), { limitInputPixels: 40_000_000 }).metadata();
      // The decoded frame size is the true working size (rotation is already applied).
      await store.updateJob(job.id, {
        files: { original: `original.${ext}`, reference: 'reference.png', thumb: 'thumb.jpg' },
        video: { ...job.video, width: refMeta.width, height: refMeta.height },
      });
    } catch (err) {
      await store.deleteJob(job.id);
      throw err;
    }
    res.status(201).json({ job: store.presentJob(store.getJob(job.id)) });
  } finally {
    await fs.rm(file.path, { force: true }).catch(() => {});
  }
});

router.post('/video/:id/detect', async (req, res) => {
  const job = getVideoJob(req);
  if (job.status === 'processing') throw new AppError('BUSY', 'This video is already processing.', 409);
  assertEngine();
  const dir = store.jobDir(job.id);
  const source = await fs.readFile(path.join(dir, 'reference.png'));
  const result = await detectRemoveText({ imageBuffer: source, mime: 'image/png', ext: 'png' });
  const diff = await diffMask(source, result.buffer);

  const files = { ...job.files, detected: 'detected.png' };
  delete files.detectMask;
  await fs.writeFile(path.join(dir, 'detected.png'), result.buffer);
  if (diff.useful && diff.maskPng) {
    await fs.writeFile(path.join(dir, 'detect-mask.png'), diff.maskPng);
    files.detectMask = 'detect-mask.png';
  } else {
    await fs.rm(path.join(dir, 'detect-mask.png'), { force: true }).catch(() => {});
  }
  const detection = {
    useful: diff.useful,
    changedPercent: diff.changedPercent,
    boxes: diff.boxes,
    engine: result.engine,
    credits: result.credits ?? null,
    at: new Date().toISOString(),
    message: diff.useful
      ? `Found ${diff.boxes.length} logo area${diff.boxes.length === 1 ? '' : 's'} on the reference frame.`
      : 'The detector did not find clear text or a watermark on the reference frame. Brush or box over the logo instead.',
  };
  await store.updateJob(job.id, { files, detection });
  res.json({ detection, job: store.presentJob(store.getJob(job.id)) });
});

router.post('/video/:id/process', maskUpload.single('mask'), async (req, res) => {
  const job = getVideoJob(req);
  if (isRunning(job.id)) throw new AppError('BUSY', 'This video is already processing.', 409);
  if (!req.file?.buffer?.length) throw new AppError('NO_MASK', 'The removal area is empty. Brush or box over the logo first.', 400);
  const dir = store.jobDir(job.id);
  const { width: W, height: H } = job.video;

  let mask;
  try {
    mask = await readMask(req.file.buffer, W, H);
  } catch (err) {
    throw new AppError(err.code || 'BAD_MASK', err.message || 'The mask is not valid.', 422);
  }
  if (!mask.bbox || mask.ratio < 0.00002) {
    throw new AppError('EMPTY_MASK', 'The removal area is empty. Brush or box over the logo first.', 422);
  }
  // Two engines: the free ffmpeg delogo pass (no key, no credits) and the AI
  // path (one request per frame). The client picks one; nothing is switched silently.
  const free = String(req.body?.engine || 'ai').toLowerCase() === 'free';
  if (!free) {
    try {
      assertEngine();
    } catch (err) {
      await store.updateJob(job.id, {
        status: 'error',
        error: { code: err.code || 'ERROR', message: err.message },
      });
      throw err;
    }
  }
  await fs.writeFile(path.join(dir, 'final-mask.png'), req.file.buffer);
  await store.updateJob(job.id, {
    status: 'processing',
    error: null,
    result: null,
    engine: free ? 'delogo' : engineName(),
  });
  const mode = req.body?.mode === 'quality' ? 'quality' : 'fast';
  const track = !['false', '0'].includes(String(req.body?.track ?? 'true').toLowerCase());
  const grow = Math.min(40, Math.max(0, Number(req.body?.grow ?? 8) || 0));

  // Start in the background and answer at once; the browser polls /status.
  const run = free
    ? startFreeVideo(job.id, { bbox: mask.bbox, grow })
    : startVideoPipeline(job.id, { maskRaw: mask.raw, bbox: mask.bbox, mode, track });
  run.catch(async (err) => {
    await store.updateJob(job.id, {
      status: 'error',
      progress: null,
      error: { code: err.code || 'ERROR', message: err.message || 'Video processing failed.' },
    });
  });
  res.status(202).json({ job: store.presentJob(store.getJob(job.id)) });
});

router.get('/video/:id/status', async (req, res) => {
  const job = getVideoJob(req);
  res.json({ job: store.presentJob(job), running: isRunning(job.id) });
});

router.post('/video/:id/cancel', async (req, res) => {
  const job = getVideoJob(req);
  const stopped = cancelVideoJob(job.id);
  res.json({ cancelling: stopped, job: store.presentJob(store.getJob(job.id)) });
});

export default router;
