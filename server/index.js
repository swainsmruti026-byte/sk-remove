import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { config, publicStatus, engineName } from './config.js';
import { AppError, errorBody } from './errors.js';
import * as store from './store.js';
import { ffmpegAvailable } from './ffmpeg.js';
import imageRoutes from './imageRoutes.js';
import videoRoutes from './videoRoutes.js';
import jobRoutes from './jobRoutes.js';
import { visitorCookie } from './visitor.js';

const app = express();
app.disable('x-powered-by');
// Render terminates TLS in front of the app, so req.secure must read x-forwarded-proto.
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// Per-browser job scoping: a random id in an httpOnly cookie, created on the first
// request. Every job route filters by it, so visitors never see each other's files.
app.use(visitorCookie);

// Optional shared-password gate. Set APP_PASSWORD in the environment to require a
// password for the whole app (page, static files and every API route). When the
// variable is empty or missing the app behaves exactly as before.
const appPassword = (config.appPassword || '').trim();

function passwordMatches(candidate) {
  const a = Buffer.from(String(candidate), 'utf8');
  const b = Buffer.from(appPassword, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

if (appPassword) {
  app.use((req, res, next) => {
    // /api/status stays open: it is the host health check and carries no key.
    if (req.path === '/api/status') return next();
    const header = req.headers.authorization || '';
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      const given = separator >= 0 ? decoded.slice(separator + 1) : '';
      if (passwordMatches(given)) return next();
    }
    res.setHeader('WWW-Authenticate', 'Basic realm="SK Remove", charset="UTF-8"');
    res.status(401).type('text/plain').send('Password required.');
  });
}

let ffmpegOk = false;

app.get('/api/status', (req, res) => {
  res.json({ ...publicStatus(), ffmpeg: ffmpegOk, version: '1.0.0' });
});

app.use('/api', express.json({ limit: '1mb' }));
app.use('/api', imageRoutes);
app.use('/api', videoRoutes);
app.use('/api', jobRoutes);

app.use('/api', (req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API route not found.' } });
});

// Static frontend.
const indexHtml = path.join(config.publicDir, 'index.html');
app.use(
  express.static(config.publicDir, {
    index: 'index.html',
    maxAge: 0,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }),
);
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (!fs.existsSync(indexHtml)) return next();
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(indexHtml);
});

// Error handler.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const isVideo = req.path.startsWith('/video');
      const mb = isVideo
        ? Math.round(config.limits.videoMaxBytes / 1048576)
        : Math.round(config.limits.imageMaxBytes / 1048576);
      res.status(413).json({
        error: { code: 'TOO_LARGE', message: `The file is too large. The limit is ${mb} MB.` },
      });
      return;
    }
    res.status(400).json({ error: { code: 'UPLOAD', message: `Upload failed: ${err.message}` } });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status || 400).json(errorBody(err));
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'TOO_LARGE', message: 'The request is too large.' } });
    return;
  }
  console.error('[SK Remove] Unhandled error:', err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected server error. Try again.' } });
});

async function main() {
  await store.initStore();
  ffmpegOk = await ffmpegAvailable();
  app.listen(config.port, '0.0.0.0', () => {
    const eng = engineName();
    console.log(`SK Remove is running at http://localhost:${config.port}`);
    if (appPassword) console.log('Password gate: ON (APP_PASSWORD is set).');
    else console.log('Password gate: OFF. Anyone with the URL can use the app.');
    if (eng === 'clipdrop') console.log('AI engine: Clipdrop (Cleanup + Remove Text). Key loaded from the server environment.');
    else if (eng === 'orrerie') console.log('AI engine: Orrerie (image.inpaint LaMa + image.remove_text). Key loaded from the server environment.');
    else if (eng === 'local-test') console.log('AI engine: NOT CONNECTED. Local test engine is ON (ffmpeg delogo, not AI).');
    else console.log('AI engine: NOT CONNECTED. Add ORRERIE_API_KEY to .env and restart to enable AI removal.');
    if (!ffmpegOk) console.log('WARNING: ffmpeg/ffprobe were not found. Video processing needs ffmpeg in PATH.');
  });
}

main().catch((err) => {
  console.error('Failed to start SK Remove:', err);
  process.exit(1);
});
