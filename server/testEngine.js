import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.js';
import { AppError } from './errors.js';

const execFileP = promisify(execFile);

/**
 * DEVELOPMENT TEST ENGINE (ffmpeg "delogo"). Not AI.
 * Only used when SK_LOCAL_TEST_ENGINE=1 and no Clipdrop key is configured.
 * It lets the full upload -> mask -> output pipeline run without an API key.
 */
export async function localDelogo({ imageBuffer, ext, box, tmpRoot }) {
  const x = Math.max(1, Math.trunc(box.x));
  const y = Math.max(1, Math.trunc(box.y));
  const w = Math.min(Math.trunc(box.w), box.width - x - 1);
  const h = Math.min(Math.trunc(box.h), box.height - y - 1);
  if (w < 4 || h < 4) {
    throw new AppError('MASK_TOO_SMALL', 'The selected area is too small to process. Brush a larger area.', 422);
  }
  const work = await fs.mkdtemp(path.join(tmpRoot, 'delogo-'));
  const inFile = path.join(work, `in.${ext === 'jpg' ? 'jpg' : 'png'}`);
  const outFile = path.join(work, 'out.png');
  try {
    await fs.writeFile(inFile, imageBuffer);
    await execFileP(
      config.ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', inFile, '-vf', `delogo=x=${x}:y=${y}:w=${w}:h=${h}`, '-frames:v', '1', outFile],
      { timeout: 60_000 },
    );
    return await fs.readFile(outFile);
  } catch (err) {
    throw new AppError('TEST_ENGINE', `Local test engine (ffmpeg delogo) failed: ${err?.stderr?.toString?.().trim() || err.message}`, 500);
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
