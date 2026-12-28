import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config, engineName } from './config.js';
import { AppError } from './errors.js';
import * as store from './store.js';
import { imageInfo, diffMask, readMask, makeThumb } from './imaging.js';
import { detectRemoveText, inpaint, assertEngine } from './inpaint.js';

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.limits.imageMaxBytes, files: 1 },
});

const maskUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 40 * 1024 * 1024, files: 1 },
});

const EXT_BY_FORMAT = { jpeg: 'jpg', png: 'png', webp: 'webp' };

function safeName(name) {
  return String(name || 'image')
    .replace(/[\\/]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 120) || 'image';
}

function requireConsent(req) {
  const v = String(req.body?.consent || '').toLowerCase();
  if (v !== 'true' && v !== '1' && v !== 'on') {
    throw new AppError('CONSENT', 'Confirm that you own this content or have permission to edit it.', 400);
  }
}

function getImageJob(req) {
  const job = store.getJob(req.params.id, req.visitorId);
  if (!job || job.type !== 'image') throw new AppError('NOT_FOUND', 'Image job not found. Upload the image again.', 404);
  return job;
}

router.post('/image/upload', upload.single('file'), async (req, res) => {
  requireConsent(req);
  const file = req.file;
  if (!file) throw new AppError('NO_FILE', 'Choose an image file to upload.', 400);

  const lim = config.limits;
  if (file.size > lim.imageMaxBytes) {
    throw new AppError('TOO_LARGE', `Image is too large. The limit is ${Math.round(lim.imageMaxBytes / 1048576)} MB.`, 413);
  }
  const rawExt = path.extname(file.originalname || '').slice(1).toLowerCase();
  if (!lim.imageTypes.includes(rawExt)) {
    throw new AppError('BAD_TYPE', 'Unsupported image format. Use JPG, PNG or WEBP.', 415);
  }
  const meta = await imageInfo(file.buffer);
  if (!meta || !['jpeg', 'png', 'webp'].includes(meta.format)) {
    throw new AppError('BAD_TYPE', 'This file is not a valid JPG, PNG or WEBP image.', 415);
  }
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (Math.min(width, height) < lim.imageMinSide) {
    throw new AppError('TOO_SMALL', `Image is too small. The shortest side must be at least ${lim.imageMinSide} pixels.`, 422);
  }
  const megapixels = (width * height) / 1e6;
  if (megapixels > lim.imageMaxMegapixels) {
    throw new AppError(
      'TOO_LARGE',
      `Image is ${megapixels.toFixed(1)} megapixels. The AI service accepts up to ${lim.imageMaxMegapixels} megapixels (for example 4000 x 4000). Resize it and try again.`,
      422,
    );
  }

  // Clipdrop Cleanup/Remove Text take JPG or PNG. Convert WEBP (and PNG with alpha) to PNG.
  let sourceBuffer = file.buffer;
  let sourceExt = EXT_BY_FORMAT[meta.format];
  let sourceMime = meta.format === 'jpeg' ? 'image/jpeg' : 'image/png';
  if (meta.format === 'webp' || (meta.format === 'png' && meta.hasAlpha)) {
    sourceBuffer = await sharp(file.buffer, { limitInputPixels: 20_000_000 })
      .flatten({ background: '#ffffff' })
      .png({ compressionLevel: 6 })
      .toBuffer();
    sourceExt = 'png';
    sourceMime = 'image/png';
  }

  const origExt = EXT_BY_FORMAT[meta.format];
  const job = await store.createJob('image', {
    owner: req.visitorId,
    name: safeName(file.originalname),
    engine: engineName(),
    files: { original: `original.${origExt}`, source: `source.${sourceExt}` },
    image: {
      width,
      height,
      megapixels: Number(megapixels.toFixed(2)),
      format: meta.format,
      size: file.size,
      sourceExt,
      sourceMime,
    },
  });
  const dir = store.jobDir(job.id);
  try {
    await fs.writeFile(path.join(dir, `original.${origExt}`), file.buffer);
    await fs.writeFile(path.join(dir, `source.${sourceExt}`), sourceBuffer);
  } catch (err) {
    await store.deleteJob(job.id);
    throw err;
  }
  res.status(201).json({ job: store.presentJob(job) });
});

router.post('/image/:id/detect', async (req, res) => {
  const job = getImageJob(req);
  assertEngine();
  const dir = store.jobDir(job.id);
  const source = await fs.readFile(path.join(dir, job.files.source));
  const result = await detectRemoveText({
    imageBuffer: source,
    mime: job.image.sourceMime,
    ext: job.image.sourceExt,
  });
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
      ? `Found ${diff.boxes.length} watermark area${diff.boxes.length === 1 ? '' : 's'} (${diff.changedPercent}% of the image).`
      : 'The detector did not find clear text or a watermark. Brush over the logo instead.',
  };
  await store.updateJob(job.id, { files, detection });
  res.json({ detection, job: store.presentJob(job) });
});

router.post('/image/:id/process', maskUpload.single('mask'), async (req, res) => {
  const job = getImageJob(req);
  if (!req.file?.buffer?.length) throw new AppError('NO_MASK', 'The removal area is empty. Brush or box over the logo first.', 400);
  const dir = store.jobDir(job.id);
  const { width: W, height: H } = job.image;

  let mask;
  try {
    mask = await readMask(req.file.buffer, W, H);
  } catch (err) {
    throw new AppError(err.code || 'BAD_MASK', err.message || 'The mask is not valid.', 422);
  }
  if (!mask.bbox || mask.ratio < 0.00002) {
    throw new AppError('EMPTY_MASK', 'The removal area is empty. Brush or box over the logo first.', 422);
  }
  assertEngine();
  const mode = req.body?.mode === 'quality' ? 'quality' : 'fast';

  await store.updateJob(job.id, { status: 'processing', error: null, engine: engineName() });
  try {
    const source = await fs.readFile(path.join(dir, job.files.source));
    const result = await inpaint({
      imageBuffer: source,
      mime: job.image.sourceMime,
      ext: job.image.sourceExt,
      maskBuffer: req.file.buffer,
      box: { x: mask.bbox.x, y: mask.bbox.y, w: mask.bbox.w, h: mask.bbox.h, width: W, height: H },
      mode,
    });
    await fs.writeFile(path.join(dir, 'result.png'), result.buffer);
    // High quality JPG copy for the second download option.
    const jpg = await sharp(result.buffer, { limitInputPixels: 20_000_000 })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 95, mozjpeg: true, chromaSubsampling: '4:4:4' })
      .toBuffer();
    await fs.writeFile(path.join(dir, 'result.jpg'), jpg);
    const thumb = await makeThumb(result.buffer, 480);
    await fs.writeFile(path.join(dir, 'thumb.jpg'), thumb);

    const files = { ...job.files, result: 'result.png', resultJpg: 'result.jpg', thumb: 'thumb.jpg' };
    const done = await store.updateJob(job.id, {
      status: 'done',
      files,
      result: {
        file: 'result.png',
        width: W,
        height: H,
        bytes: result.buffer.length,
        mode,
        engine: result.engine,
        credits: result.credits ?? null,
        maskPercent: Number(((mask.ratio || 0) * 100).toFixed(2)),
      },
    });
    res.json({ job: store.presentJob(done) });
  } catch (err) {
    await store.updateJob(job.id, {
      status: 'error',
      error: { code: err.code || 'ERROR', message: err.message || 'Processing failed.' },
    });
    throw err;
  }
});

export default router;
