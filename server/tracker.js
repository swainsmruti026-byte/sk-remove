/**
 * Lightweight logo tracker.
 *
 * The masked logo area of the reference frame becomes a template. Each video
 * frame is searched near the previous position with normalized cross
 * correlation, so a logo that moves across the frame is followed in full
 * resolution. A static logo stays at offset (0, 0).
 */
export function trackMask({ low, lowW, lowH, frameCount, refIndex, bbox }) {
  const framePixels = lowW * lowH;
  const lowCount = Math.floor(low.length / framePixels);
  const zeros = Array.from({ length: frameCount }, () => ({ dx: 0, dy: 0 }));
  if (lowCount === 0 || !bbox) return { offsets: zeros, avgScore: 0, lowCount };

  // Template box in low-res pixels, padded a little for context.
  const sx = lowW / bbox.fullW;
  const sy = lowH / bbox.fullH;
  const tx0 = Math.max(0, Math.floor(bbox.x * sx) - 2);
  const ty0 = Math.max(0, Math.floor(bbox.y * sy) - 2);
  const tx1 = Math.min(lowW, Math.ceil((bbox.x + bbox.w) * sx) + 2);
  const ty1 = Math.min(lowH, Math.ceil((bbox.y + bbox.h) * sy) + 2);
  const tw = tx1 - tx0;
  const th = ty1 - ty0;
  if (tw < 2 || th < 2) return { offsets: zeros, avgScore: 0, lowCount };

  const refFrame = Math.max(0, Math.min(lowCount - 1, Math.round((refIndex / Math.max(1, frameCount - 1)) * (lowCount - 1))));

  // Sample points (subsampled so matching stays fast even for long videos).
  const stride = Math.max(1, Math.round(Math.sqrt((tw * th) / 420)));
  const pts = [];
  let tSum = 0;
  for (let py = 0; py < th; py += stride) {
    for (let px = 0; px < tw; px += stride) {
      const v = low[(refFrame * framePixels) + (ty0 + py) * lowW + (tx0 + px)];
      pts.push({ px, py, v });
      tSum += v;
    }
  }
  const n = pts.length;
  if (n < 6) return { offsets: zeros, avgScore: 0, lowCount };
  const tMean = tSum / n;
  let tVar = 0;
  for (const p of pts) {
    p.c = p.v - tMean;
    tVar += p.c * p.c;
  }
  if (tVar / n < 12) {
    // Template is almost flat (for example a plain background): nothing to track.
    return { offsets: zeros, avgScore: 0, lowCount };
  }

  const R = Math.max(4, Math.round(lowW * 0.07));
  const minScore = 0.45;

  const matchAt = (frame, prevDx, prevDy) => {
    const base = frame * framePixels;
    let best = { dx: prevDx, dy: prevDy, score: -Infinity };
    const minDx = Math.max(-tx0, prevDx - R);
    const maxDx = Math.min(lowW - tx1, prevDx + R);
    const minDy = Math.max(-ty0, prevDy - R);
    const maxDy = Math.min(lowH - ty1, prevDy + R);
    for (let dy = minDy; dy <= maxDy; dy += 1) {
      for (let dx = minDx; dx <= maxDx; dx += 1) {
        let sumI = 0;
        let sumII = 0;
        let cov = 0;
        for (let k = 0; k < n; k += 1) {
          const p = pts[k];
          const iv = low[base + (ty0 + p.py + dy) * lowW + (tx0 + p.px + dx)];
          sumI += iv;
          sumII += iv * iv;
          cov += p.c * iv;
        }
        const varI = sumII - (sumI * sumI) / n;
        if (varI < 1e-6) continue;
        const score = cov / Math.sqrt(varI * tVar);
        if (score > best.score) best = { dx, dy, score };
      }
    }
    return best;
  };

  const lowOffsets = new Array(lowCount).fill(null);
  lowOffsets[refFrame] = { dx: 0, dy: 0, score: 1 };
  let scoreSum = 0;
  let scoreCount = 0;

  const walk = (from, to, step) => {
    let prev = { dx: 0, dy: 0 };
    for (let f = from; f !== to; f += step) {
      const best = matchAt(f, prev.dx, prev.dy);
      const good = best.score >= minScore;
      const chosen = good ? { dx: best.dx, dy: best.dy } : prev;
      lowOffsets[f] = { ...chosen, score: best.score };
      scoreSum += best.score;
      scoreCount += 1;
      prev = chosen;
    }
  };
  walk(refFrame + 1, lowCount, 1);
  walk(refFrame - 1, -1, -1);

  // Map low-res offsets back to every output frame in full resolution.
  const offsets = [];
  for (let i = 0; i < frameCount; i += 1) {
    const fi = lowCount === frameCount ? i : Math.round((i / Math.max(1, frameCount - 1)) * (lowCount - 1));
    const o = lowOffsets[Math.max(0, Math.min(lowCount - 1, fi))] || { dx: 0, dy: 0 };
    offsets.push({ dx: Math.round((o.dx * bbox.fullW) / lowW), dy: Math.round((o.dy * bbox.fullH) / lowH) });
  }

  return { offsets, avgScore: scoreCount ? scoreSum / scoreCount : 0, lowCount };
}
