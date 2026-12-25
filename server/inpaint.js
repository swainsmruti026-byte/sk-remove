import { engineName } from './config.js';
import { AppError } from './errors.js';
import { clipdropCleanup, clipdropRemoveText } from './clipdrop.js';
import { localDelogo } from './testEngine.js';
import * as store from './store.js';

export function assertEngine() {
  const eng = engineName();
  if (!eng) {
    throw new AppError(
      'NO_API_KEY',
      'Real AI processing is not connected yet. Add CLIPDROP_API_KEY to your .env file and restart the server.',
      503,
    );
  }
  return eng;
}

/** Remove the masked area from one image (Clipdrop Cleanup, or the local test engine). */
export async function inpaint({ imageBuffer, mime, ext, maskBuffer, maskPng, box, mode }) {
  const eng = assertEngine();
  if (eng === 'clipdrop') {
    const result = await clipdropCleanup({
      image: { buffer: imageBuffer, mime, filename: ext === 'jpg' || ext === 'jpeg' ? 'image.jpg' : 'image.png' },
      mask: maskPng || maskBuffer,
      mode,
    });
    return { buffer: result.buffer, engine: eng, credits: result.creditsConsumed };
  }
  const buffer = await localDelogo({ imageBuffer, ext, box, tmpRoot: store.tmpDir() });
  return { buffer, engine: eng, credits: null };
}

/** Automatic text/watermark detection with Clipdrop Remove Text. */
export async function detectRemoveText({ imageBuffer, mime, ext }) {
  const eng = assertEngine();
  if (eng !== 'clipdrop') {
    throw new AppError(
      'NO_DETECT_TEST',
      'Automatic detection needs the Clipdrop API key. In local test mode, draw a box or brush mask instead.',
      422,
    );
  }
  const result = await clipdropRemoveText({
    image: { buffer: imageBuffer, mime, filename: ext === 'jpg' || ext === 'jpeg' ? 'image.jpg' : 'image.png' },
  });
  return { buffer: result.buffer, engine: eng, credits: result.creditsConsumed };
}
