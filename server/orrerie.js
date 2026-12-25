import sharp from 'sharp';
import { config } from './config.js';
import { AppError } from './errors.js';

// Orrerie REST API: https://docs.orrerie.ai/api
// Tools are executed as JSON: POST /tools/{id}/execute with { arguments: {...} }.
// image.inpaint runs LaMa (big-lama ONNX) on their servers: the mask is the same
// size as the image and white (255) means "erase this". It returns the cleaned
// image at the input resolution.
const TOOL_INPAINT = 'image.inpaint';
const TOOL_REMOVE_TEXT = 'image.remove_text';

// The API refuses a base64 field longer than 14,000,000 characters.
const MAX_BASE64 = 13_800_000;

const noKey = () =>
  new AppError(
    'NO_API_KEY',
    'Real AI processing is not connected yet. Add ORRERIE_API_KEY to your .env file and restart the server.',
    503,
  );

function detailOf(payload) {
  const err = payload?.error;
  if (!err) return '';
  if (typeof err === 'string') return err;
  return [err.code, err.message].filter(Boolean).join(': ');
}

function friendlyError(status, payload) {
  const detail = detailOf(payload);
  const code = payload?.error?.code || '';
  switch (status) {
    case 400:
      return new AppError('BAD_INPUT', `The AI service rejected the input${detail ? `: ${detail}` : '.'}`, 422);
    case 401:
      return new AppError(
        'INVALID_KEY',
        'Orrerie rejected the API key. Check ORRERIE_API_KEY in your .env file and restart the server.',
        502,
      );
    case 403:
      return new AppError(
        'INVALID_KEY',
        `Orrerie refused this key${detail ? `: ${detail}` : '.'} A key needs the tools.execute scope.`,
        502,
      );
    case 402:
      return new AppError(
        'NO_CREDITS',
        code === 'free_ai_cap'
          ? 'The free Orrerie plan allows 1,000 AI credits a month (about 200 removals, 5 credits each). The monthly limit is used up, or the daily one is. Wait for the reset or upgrade the plan.'
          : 'Your Orrerie account is out of credits for this month. Wait for the monthly reset, or use a smaller selection.',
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

/** Encode a buffer as base64, re-compressing once if it would exceed the API limit. */
async function encodeImage(buffer, mime, filename) {
  const fits = (buf) => Math.ceil((buf.length * 4) / 3) < MAX_BASE64;
  let out = buffer;
  let outMime = mime;
  let outName = filename;
  if (!fits(out)) {
    out = await sharp(buffer, { limitInputPixels: 40_000_000 }).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer();
    outMime = 'image/jpeg';
    outName = 'image.jpg';
  }
  if (!fits(out)) {
    out = await sharp(buffer, { limitInputPixels: 40_000_000 }).jpeg({ quality: 80 }).toBuffer();
  }
  if (!fits(out)) {
    throw new AppError(
      'TOO_LARGE',
      'This image is too large for the AI service. Resize it below about 10 MB and try again.',
      413,
    );
  }
  return { base64: out.toString('base64'), mime: outMime, filename: outName };
}

async function execute(tool, args, { timeoutMs = 125_000 } = {}) {
  if (!config.orrerieKey) throw noKey();

  let res;
  try {
    res = await fetch(`${config.orrerieBase}/tools/${tool}/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.orrerieKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ arguments: args }),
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

  let payload = null;
  try {
    payload = await res.json();
  } catch {
    // Body was not JSON.
  }

  if (!res.ok) throw friendlyError(res.status, payload);

  // A failed execution can also arrive as HTTP 200 with status "failed".
  if (!payload || payload.status !== 'succeeded' || !payload.data) {
    const code = payload?.error?.code || '';
    if (code === 'credits_exhausted' || code === 'free_ai_cap') throw friendlyError(402, payload);
    if (code === 'rate_limited') throw friendlyError(429, payload);
    throw new AppError(
      'UPSTREAM',
      `The AI service did not return a result${code ? ` (${code})` : ''}. Try again.`,
      502,
    );
  }

  return { data: payload.data, credits: payload.credits ?? null, method: payload.data.method || null };
}

function decodeResult(data) {
  if (!data?.image_base64) {
    throw new AppError('UPSTREAM', 'The AI service returned an empty image.', 502);
  }
  const buffer = Buffer.from(data.image_base64, 'base64');
  if (buffer.length < 200) {
    throw new AppError('UPSTREAM', 'The AI service returned an empty image.', 502);
  }
  return { buffer, contentType: data.mime || 'image/png' };
}

/** Remove the white area of `mask` from `image` with LaMa inpainting. */
export async function orrerieInpaint({ image, mask }) {
  if (!mask) {
    throw new AppError('BAD_INPUT', 'No mask was passed to the inpainting call.', 500);
  }
  const imageArg = await encodeImage(image.buffer, image.mime, image.filename);
  const maskArg = await encodeImage(mask, 'image/png', 'mask.png');
  const { data, credits, method } = await execute(TOOL_INPAINT, {
    image: imageArg,
    mask: maskArg,
    grow: 4,
    format: 'png',
  });
  const out = decodeResult(data);
  return { ...out, creditsConsumed: credits, method };
}

/** Automatic text/watermark detection: PaddleOCR boxes inpainted on their side. */
export async function orrerieRemoveText({ image }) {
  const imageArg = await encodeImage(image.buffer, image.mime, image.filename);
  const { data, credits, method } = await execute(TOOL_REMOVE_TEXT, {
    image: imageArg,
    format: 'png',
  });
  const out = decodeResult(data);
  return { ...out, creditsConsumed: credits, method, removed: data.removed || [] };
}
