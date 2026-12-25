import { config } from './config.js';
import { AppError } from './errors.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function friendlyError(status, payload) {
  const upstream = payload?.error || payload?.message || payload?.detail || '';
  const detail = typeof upstream === 'string' ? upstream : JSON.stringify(upstream);
  switch (status) {
    case 400:
    case 422:
      return new AppError('BAD_INPUT', `The AI service rejected the input${detail ? `: ${detail}` : '.'}`, 422);
    case 401:
    case 403:
      return new AppError(
        'INVALID_KEY',
        'Clipdrop rejected the API key. Check CLIPDROP_API_KEY in your .env file and restart the server.',
        502,
      );
    case 402:
      return new AppError(
        'NO_CREDITS',
        'Your Clipdrop account is out of credits. Add credits in the Clipdrop dashboard, or use a smaller selection.',
        402,
      );
    case 413:
      return new AppError('TOO_LARGE', 'The image is too large for the AI service.', 413);
    case 429: {
      const err = new AppError('RATE_LIMITED', 'The AI service is rate limited. Wait a moment and try again.', 429);
      err.retryAfterMs = 5000;
      return err;
    }
    default:
      if (status >= 500) {
        return new AppError('UPSTREAM', 'The AI service is busy or unavailable. Try again in a moment.', 502);
      }
      return new AppError('UPSTREAM', `The AI service returned an error${detail ? `: ${detail}` : '.'}`, 502);
  }
}

async function postImage(pathname, form, { timeoutMs = 120_000 } = {}) {
  if (!config.clipdropKey) {
    throw new AppError(
      'NO_API_KEY',
      'Real AI processing is not connected yet. Add CLIPDROP_API_KEY to your .env file and restart the server.',
      503,
    );
  }

  let res;
  try {
    res = await fetch(`${config.clipdropBase}${pathname}`, {
      method: 'POST',
      headers: { 'x-api-key': config.clipdropKey, Accept: 'image/png, image/jpeg, application/json' },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new AppError(
      'UPSTREAM_TIMEOUT',
      timedOut
        ? 'The AI service took too long to answer. Try again.'
        : 'Could not reach the AI service. Check the server network connection.',
      504,
    );
  }

  const type = res.headers.get('content-type') || '';
  if (!res.ok) {
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      // Body was not JSON.
    }
    throw friendlyError(res.status, payload);
  }
  if (!type.startsWith('image/')) {
    throw new AppError('UPSTREAM', 'The AI service returned an unexpected response.', 502);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 200) {
    throw new AppError('UPSTREAM', 'The AI service returned an empty image.', 502);
  }
  return {
    buffer,
    contentType: type,
    creditsConsumed: res.headers.get('x-credits-consumed'),
    creditsRemaining: res.headers.get('x-remaining-credits'),
  };
}

/** Clipdrop Cleanup: removes the white area of `mask` from `image`. */
export function clipdropCleanup({ image, mask, mode = 'fast' }) {
  const form = new FormData();
  form.append('image_file', new Blob([image.buffer], { type: image.mime }), image.filename);
  form.append('mask_file', new Blob([mask], { type: 'image/png' }), 'mask.png');
  form.append('mode', mode === 'quality' ? 'quality' : 'fast');
  return postImage('/cleanup/v1', form);
}

/** Clipdrop Remove Text: automatic text/watermark removal. */
export function clipdropRemoveText({ image }) {
  const form = new FormData();
  form.append('image_file', new Blob([image.buffer], { type: image.mime }), image.filename);
  return postImage('/remove-text/v1', form, { timeoutMs: 120_000 });
}

/** Retry helper for transient upstream failures (rate limits, 5xx, timeouts). */
export async function withRetry(fn, { attempts = 3, isCancelled = () => false } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (isCancelled()) throw new AppError('CANCELLED', 'Processing was cancelled.', 409);
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      const retryable =
        err instanceof AppError && ['RATE_LIMITED', 'UPSTREAM', 'UPSTREAM_TIMEOUT'].includes(err.code);
      if (!retryable || attempt === attempts - 1) throw err;
      const waitMs = err.retryAfterMs || [2500, 6000, 12000][attempt] || 6000;
      const step = 500;
      for (let waited = 0; waited < waitMs; waited += step) {
        if (isCancelled()) throw new AppError('CANCELLED', 'Processing was cancelled.', 409);
        await sleep(step);
      }
    }
  }
  throw lastErr;
}
