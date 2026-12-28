import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from './errors.js';
import * as store from './store.js';
import { isRunning, cancelVideoJob } from './videoPipeline.js';

const router = express.Router();

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
};

// Only this browser's jobs. The visitor cookie is set in index.js.
router.get('/history', (req, res) => {
  const jobs = store.listJobs(req.visitorId).map((job) => store.presentJob(job));
  res.json({ jobs });
});

router.get('/jobs/:id', (req, res) => {
  const job = store.getJob(req.params.id, req.visitorId);
  if (!job) throw new AppError('NOT_FOUND', 'Job not found. It may have been deleted.', 404);
  res.json({ job: store.presentJob(job), running: isRunning(job.id) });
});

router.get('/jobs/:id/file/:name', (req, res, next) => {
  const filePath = store.jobFiles(req.params.id, req.params.name, req.visitorId);
  if (!filePath) throw new AppError('NOT_FOUND', 'File not found.', 404);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new AppError('NOT_FOUND', 'File not found.', 404);
  }
  if (!stat.isFile()) throw new AppError('NOT_FOUND', 'File not found.', 404);
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-store');
  // sendFile handles HTTP Range requests, which video elements need for
  // seeking and smooth playback.
  res.sendFile(filePath, { acceptRanges: true, cacheControl: false, etag: true, lastModified: true }, (err) => {
    if (!err) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    next(err.status === 404 ? new AppError('NOT_FOUND', 'File not found.', 404) : err);
  });
});

router.delete('/jobs/:id', async (req, res) => {
  const job = store.getJob(req.params.id, req.visitorId);
  if (!job) throw new AppError('NOT_FOUND', 'Job not found. It may already be deleted.', 404);
  if (isRunning(job.id)) {
    cancelVideoJob(job.id);
    throw new AppError('BUSY', 'This job is still processing. Cancel it first, then delete it.', 409);
  }
  await store.deleteJob(job.id);
  res.json({ ok: true });
});

export default router;
