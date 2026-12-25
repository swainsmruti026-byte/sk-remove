import sharp from 'sharp';

const LIMIT_INPUT_PIXELS = 20_000_000;

export async function imageInfo(buffer) {
  try {
    return await sharp(buffer, { limitInputPixels: LIMIT_INPUT_PIXELS }).metadata();
  } catch {
    return null;
  }
}

/** Raw RGB pixels (no alpha), 3 channels. */
async function rawRgb(buffer) {
  return sharp(buffer, { limitInputPixels: LIMIT_INPUT_PIXELS })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
}

function channelsFor(rawInfo) {
  // toColourspace('srgb') + removeAlpha should give 3 channels; guard anyway.
  return rawInfo.channels === 1 ? 1 : rawInfo.channels === 4 ? 4 : 3;
}

/**
 * Compare the original with the "text removed" result to find where the AI
 * changed pixels. Returns a pure black/white PNG mask (255 = remove), the
 * merged regions, and coverage.
 */
export async function diffMask(originalBuffer, cleanedBuffer) {
  const [a, b] = await Promise.all([rawRgb(originalBuffer), rawRgb(cleanedBuffer)]);
  const { width: W, height: H } = a.info;
  if (b.info.width !== W || b.info.height !== H) {
    return { maskPng: null, boxes: [], changedPercent: 0, useful: false, width: W, height: H };
  }
  const ca = channelsFor(a.info);
  const cb = channelsFor(b.info);
  const A = a.data;
  const B = b.data;

  // Per-pixel "changed" bitmap.
  const changed = new Uint8Array(W * H);
  let changedCount = 0;
  for (let i = 0, p = 0; i < W * H; i += 1, p += 1) {
    const ia = i * ca;
    const ib = i * cb;
    const dr = Math.abs(A[ia] - B[ib]);
    const dg = Math.abs(A[ia + 1] - B[ib + 1]);
    const db = Math.abs(A[ia + 2] - B[ib + 2]);
    const d = Math.max(dr, dg, db);
    if (d > 28) {
      changed[p] = 1;
      changedCount += 1;
    }
  }
  const total = W * H;
  const changedPercent = (changedCount / total) * 100;

  // Block grid so small speckles do not become huge boxes.
  const Bs = Math.max(4, Math.min(24, Math.round(Math.min(W, H) / 100)));
  const gw = Math.ceil(W / Bs);
  const gh = Math.ceil(H / Bs);
  const cell = new Uint8Array(gw * gh);
  for (let y = 0; y < H; y += 1) {
    const cy = Math.floor(y / Bs);
    for (let x = 0; x < W; x += 1) {
      if (!changed[y * W + x]) continue;
      cell[cy * gw + Math.floor(x / Bs)] += 1;
    }
  }
  const minCellPixels = Math.max(2, Math.floor(Bs * Bs * 0.08));
  const active = new Uint8Array(gw * gh);
  for (let i = 0; i < cell.length; i += 1) {
    if (cell[i] >= minCellPixels) active[i] = 1;
  }
  // Dilate by one cell so the halo of the watermark is covered too.
  const dilated = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      if (!active[y * gw + x]) continue;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const nx = x + ox;
          const ny = y + oy;
          if (nx >= 0 && ny >= 0 && nx < gw && ny < gh) dilated[ny * gw + nx] = 1;
        }
      }
    }
  }

  // Connected regions (4-neighbour flood fill on the block grid).
  const seen = new Uint8Array(gw * gh);
  const regions = [];
  for (let sy = 0; sy < gh; sy += 1) {
    for (let sx = 0; sx < gw; sx += 1) {
      const start = sy * gw + sx;
      if (!dilated[start] || seen[start]) continue;
      let minX = sx;
      let maxX = sx;
      let minY = sy;
      let maxY = sy;
      let cells = 0;
      const stack = [start];
      seen[start] = 1;
      while (stack.length) {
        const idx = stack.pop();
        const cx = idx % gw;
        const cy = (idx - cx) / gw;
        cells += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        const neighbours = [
          [cx + 1, cy],
          [cx - 1, cy],
          [cx, cy + 1],
          [cx, cy - 1],
        ];
        for (const [nx, ny] of neighbours) {
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const nidx = ny * gw + nx;
          if (dilated[nidx] && !seen[nidx]) {
            seen[nidx] = 1;
            stack.push(nidx);
          }
        }
      }
      const x = Math.max(0, minX * Bs);
      const y = Math.max(0, minY * Bs);
      const x2 = Math.min(W, (maxX + 1) * Bs);
      const y2 = Math.min(H, (maxY + 1) * Bs);
      regions.push({ x, y, w: x2 - x, h: y2 - y, cells });
    }
  }
  regions.sort((r1, r2) => r2.cells - r1.cells || r2.w * r2.h - r1.w * r1.h);
  const boxes = regions.slice(0, 16).map(({ x, y, w, h }) => ({ x, y, w, h }));

  const useful = changedPercent >= 0.02 && boxes.length > 0;
  if (!useful) {
    return { maskPng: null, boxes: [], changedPercent: Number(changedPercent.toFixed(3)), useful: false, width: W, height: H };
  }

  // Build the full-resolution mask image (RGB, pure 0 / 255).
  const mask = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y += 1) {
    const gy = Math.min(gh - 1, Math.floor(y / Bs));
    for (let x = 0; x < W; x += 1) {
      const gx = Math.min(gw - 1, Math.floor(x / Bs));
      if (!dilated[gy * gw + gx]) continue;
      const o = (y * W + x) * 3;
      mask[o] = 255;
      mask[o + 1] = 255;
      mask[o + 2] = 255;
    }
  }
  const maskPng = await sharp(mask, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
  return { maskPng, boxes, changedPercent: Number(changedPercent.toFixed(3)), useful: true, width: W, height: H };
}

/** Validate a mask PNG: same size as expected, pure black/white only. Returns raw 1-channel data + bounding box. */
export async function readMask(maskBuffer, expectW, expectH) {
  let meta;
  try {
    meta = await sharp(maskBuffer, { limitInputPixels: LIMIT_INPUT_PIXELS }).metadata();
  } catch {
    throw Object.assign(new Error('The mask is not a valid PNG image.'), { code: 'BAD_MASK' });
  }
  if (meta.format !== 'png') throw Object.assign(new Error('The mask must be a PNG image.'), { code: 'BAD_MASK' });
  if (meta.width !== expectW || meta.height !== expectH) {
    throw Object.assign(new Error(`The mask size (${meta.width}x${meta.height}) must match the image size (${expectW}x${expectH}).`), {
      code: 'BAD_MASK',
    });
  }
  const { data, info } = await sharp(maskBuffer, { limitInputPixels: LIMIT_INPUT_PIXELS })
    .flatten({ background: '#000000' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const ch = info.channels;
  const raw = Buffer.alloc(W * H);
  let count = 0;
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const p = (y * W + x) * ch;
      const white = data[p] >= 128;
      if (white) {
        raw[y * W + x] = 255;
        count += 1;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  const bbox = count ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null;
  return { raw, width: W, height: H, count, ratio: count / (W * H), bbox };
}

/** Shift a 1-channel mask by (dx, dy) pixels; parts that leave the frame are dropped. */
export function shiftMask(raw, W, H, dx, dy) {
  if (dx === 0 && dy === 0) return raw;
  const out = Buffer.alloc(W * H);
  const xStart = Math.max(0, dx);
  const xEnd = Math.min(W, W + dx);
  const srcX = xStart - dx;
  const len = xEnd - xStart;
  if (len <= 0) return out;
  for (let y = 0; y < H; y += 1) {
    const sy = y - dy;
    if (sy < 0 || sy >= H) continue;
    raw.copy(out, y * W + xStart, sy * W + srcX, sy * W + srcX + len);
  }
  return out;
}

/** 1-channel raw (0/255) -> RGB PNG mask. */
export async function rawToMaskPng(raw, W, H) {
  const rgb = Buffer.alloc(W * H * 3);
  for (let i = 0, o = 0; i < W * H; i += 1, o += 3) {
    const v = raw[i];
    rgb[o] = v;
    rgb[o + 1] = v;
    rgb[o + 2] = v;
  }
  return sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
}

/** Make a small preview image (for history cards). */
export async function makeThumb(buffer, width = 480) {
  return sharp(buffer, { limitInputPixels: LIMIT_INPUT_PIXELS })
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .flatten({ background: '#0a1024' })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}
